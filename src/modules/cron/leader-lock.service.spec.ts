jest.mock('ioredis', () => {
  const client = {
    set: jest.fn(),
    eval: jest.fn(),
    disconnect: jest.fn(),
  };
  return {
    __esModule: true,
    default: jest.fn(() => client),
    __client: client,
  };
});

import { ConfigService } from '@nestjs/config';
import * as IoRedis from 'ioredis';
import { AppLogger } from '../logger/logger.service';
import {
  DEFAULT_CRON_LOCK_TTL_MS,
  LeaderLockService,
} from './leader-lock.service';

type RedisMock = { set: jest.Mock; eval: jest.Mock; disconnect: jest.Mock };
const redis = (IoRedis as unknown as { __client: RedisMock }).__client;

function createService(config: Record<string, string> = {}) {
  const configService = {
    get: jest.fn((key: string, fallback?: string) => config[key] ?? fallback),
  } as unknown as ConfigService;
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const appLogger = { child: jest.fn(() => logger) } as unknown as AppLogger;
  return { service: new LeaderLockService(configService, appLogger), logger };
}

describe('LeaderLockService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('acquire', () => {
    it('takes the lock with SET NX PX and returns a token', async () => {
      const { service } = createService();
      redis.set.mockResolvedValue('OK');

      const token = await service.acquire('job', 5000);

      expect(token).toEqual(expect.any(String));
      expect(redis.set).toHaveBeenCalledWith(
        'cron-lock:job',
        token,
        'PX',
        5000,
        'NX',
      );
    });

    it('returns null when another instance holds the lock', async () => {
      const { service } = createService();
      redis.set.mockResolvedValue(null);

      await expect(service.acquire('job', 5000)).resolves.toBeNull();
    });

    it('uses the configured TTL when none is passed', async () => {
      const { service } = createService({ CRON_LOCK_TTL_MS: '30000' });
      redis.set.mockResolvedValue('OK');

      await service.acquire('job');

      expect(redis.set).toHaveBeenCalledWith(
        'cron-lock:job',
        expect.any(String),
        'PX',
        30000,
        'NX',
      );
    });

    it('falls back to the default TTL', async () => {
      const { service } = createService();
      redis.set.mockResolvedValue('OK');

      await service.acquire('job');

      expect(redis.set).toHaveBeenCalledWith(
        'cron-lock:job',
        expect.any(String),
        'PX',
        DEFAULT_CRON_LOCK_TTL_MS,
        'NX',
      );
    });
  });

  describe('release', () => {
    it('deletes the key only when the token matches', async () => {
      const { service } = createService();
      redis.eval.mockResolvedValue(1);

      await expect(service.release('job', 'token-1')).resolves.toBe(true);

      expect(redis.eval).toHaveBeenCalledWith(
        expect.stringContaining("redis.call('get', KEYS[1]) == ARGV[1]"),
        1,
        'cron-lock:job',
        'token-1',
      );
    });

    it('reports false when another token now owns the lock', async () => {
      const { service } = createService();
      redis.eval.mockResolvedValue(0);

      await expect(service.release('job', 'stale-token')).resolves.toBe(false);
    });
  });

  describe('runExclusive', () => {
    const fixedNow = () => 1_700_000_000_000;

    it('runs the job when the lock is acquired', async () => {
      const { service } = createService();
      redis.set.mockResolvedValue('OK');
      const job = jest.fn().mockResolvedValue(undefined);

      await expect(
        service.runExclusive('job', job, { now: fixedNow }),
      ).resolves.toBe(true);

      expect(job).toHaveBeenCalledTimes(1);
    });

    it('skips the job when another instance holds the lock', async () => {
      const { service } = createService();
      redis.set.mockResolvedValue(null);
      const job = jest.fn();

      await expect(
        service.runExclusive('job', job, { now: fixedNow }),
      ).resolves.toBe(false);

      expect(job).not.toHaveBeenCalled();
    });

    it('keys the lock to the current window so each tick runs once', async () => {
      const { service } = createService();
      redis.set.mockResolvedValue('OK');

      await service.runExclusive('job', jest.fn(), {
        now: fixedNow,
        windowMs: 60_000,
      });

      const expectedWindow = Math.floor(fixedNow() / 60_000);
      expect(redis.set).toHaveBeenCalledWith(
        `cron-lock:job:${expectedWindow}`,
        expect.any(String),
        'PX',
        DEFAULT_CRON_LOCK_TTL_MS,
        'NX',
      );
    });

    it('releases the lock and rethrows when the job fails', async () => {
      const { service } = createService();
      redis.set.mockResolvedValue('OK');
      redis.eval.mockResolvedValue(1);
      const failure = new Error('boom');

      await expect(
        service.runExclusive('job', jest.fn().mockRejectedValue(failure), {
          now: fixedNow,
        }),
      ).rejects.toBe(failure);

      expect(redis.eval).toHaveBeenCalledTimes(1);
    });

    it('keeps the lock after success so the TTL governs the window', async () => {
      const { service } = createService();
      redis.set.mockResolvedValue('OK');

      await service.runExclusive('job', jest.fn(), { now: fixedNow });

      expect(redis.eval).not.toHaveBeenCalled();
    });

    it('skips the job and does not throw when Redis is unavailable', async () => {
      const { service, logger } = createService();
      redis.set.mockRejectedValue(new Error('connect ECONNREFUSED'));
      const job = jest.fn();

      await expect(
        service.runExclusive('job', job, { now: fixedNow }),
      ).resolves.toBe(false);

      expect(job).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalled();
    });

    it('lets a lock expire after its TTL so a new instance can take over', async () => {
      const { service } = createService();
      let now = 1_700_000_000_000;
      const store = new Map<string, { token: string; expiresAt: number }>();
      redis.set.mockImplementation(
        (key: string, token: string, _px: string, ttl: number) => {
          const current = store.get(key);
          if (current && current.expiresAt > now) return Promise.resolve(null);
          store.set(key, { token, expiresAt: now + ttl });
          return Promise.resolve('OK');
        },
      );

      const job = jest.fn().mockResolvedValue(undefined);
      await service.runExclusive('job', job, {
        now: () => now,
        windowMs: 1,
        ttlMs: 1000,
      });
      // Same window, lock still live: another instance is blocked.
      await expect(
        service.runExclusive('job', job, {
          now: () => now,
          windowMs: 1,
          ttlMs: 1000,
        }),
      ).resolves.toBe(false);

      // After the TTL the lock has expired and a different instance can run.
      now += 1000;
      await expect(
        service.runExclusive('job', job, {
          now: () => now,
          windowMs: 1,
          ttlMs: 1000,
        }),
      ).resolves.toBe(true);
      expect(job).toHaveBeenCalledTimes(2);
    });
  });
});
