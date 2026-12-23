import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { AppLogger } from '../logger/logger.service';
import { Logger } from 'pino';

/** Lock is only released early when the job throws, so a retry can happen in the same window. */
const RELEASE_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end`;

export const DEFAULT_CRON_LOCK_TTL_MS = 120_000;

export interface LeaderLockOptions {
  /** Lock lifetime. The lock also expires on its own if the holding instance dies. */
  ttlMs?: number;
  /** Time window the lock covers. Defaults to one minute so each tick is run once cluster-wide. */
  windowMs?: number;
  /** Clock override, used by tests. */
  now?: () => number;
}

@Injectable()
export class LeaderLockService implements OnModuleDestroy {
  private static registered: LeaderLockService | undefined;

  private readonly redis: Redis;
  private readonly logger: Logger;
  private readonly defaultTtlMs: number;
  private readonly keyPrefix = 'cron-lock:';

  constructor(
    private readonly configService: ConfigService,
    appLogger: AppLogger,
  ) {
    this.logger = appLogger.child({ module: LeaderLockService.name });
    this.defaultTtlMs = Number(
      this.configService.get<string>(
        'CRON_LOCK_TTL_MS',
        String(DEFAULT_CRON_LOCK_TTL_MS),
      ),
    );
    this.redis = new Redis({
      host: this.configService.get('REDIS_HOST', 'localhost'),
      port: this.configService.get('REDIS_PORT', 6379),
      maxRetriesPerRequest: 1,
    });
    LeaderLockService.registered = this;
  }

  /** The instance registered at startup, used by the @SingletonCron decorator. */
  static current(): LeaderLockService | undefined {
    return LeaderLockService.registered;
  }

  /**
   * Acquires the lock for `name` and returns its token, or null when another instance holds it.
   * Uses SET NX PX so the key expires on its own if the holder dies.
   */
  async acquire(
    name: string,
    ttlMs: number = this.defaultTtlMs,
  ): Promise<string | null> {
    const token = randomUUID();
    const result = await this.redis.set(
      this.keyPrefix + name,
      token,
      'PX',
      ttlMs,
      'NX',
    );
    return result === 'OK' ? token : null;
  }

  /** Releases the lock only if `token` still owns it. Returns true when released. */
  async release(name: string, token: string): Promise<boolean> {
    const deleted = await this.redis.eval(
      RELEASE_SCRIPT,
      1,
      this.keyPrefix + name,
      token,
    );
    return Number(deleted) === 1;
  }

  /**
   * Runs `job` only on the instance that wins the lock for this window.
   * Returns true if this instance ran the job, false if another instance holds the lock
   * or the lock store is unavailable (the job is skipped rather than run twice).
   */
  async runExclusive(
    name: string,
    job: () => Promise<unknown>,
    options: LeaderLockOptions = {},
  ): Promise<boolean> {
    const now = options.now ?? Date.now;
    const windowMs = options.windowMs ?? 60_000;
    const window = Math.floor(now() / windowMs);
    const lockName = `${name}:${window}`;

    let token: string | null;
    try {
      token = await this.acquire(lockName, options.ttlMs ?? this.defaultTtlMs);
    } catch (error) {
      this.logger.error(
        { err: error, lock: lockName },
        'Leader lock unavailable; skipping job',
      );
      return false;
    }
    if (!token) {
      this.logger.debug(
        { lock: lockName },
        'Leader lock held by another instance; skipping',
      );
      return false;
    }

    try {
      await job();
    } catch (error) {
      await this.release(lockName, token).catch(() => false);
      throw error;
    }
    return true;
  }

  onModuleDestroy(): void {
    if (LeaderLockService.registered === this) {
      LeaderLockService.registered = undefined;
    }
    this.redis.disconnect();
  }
}
