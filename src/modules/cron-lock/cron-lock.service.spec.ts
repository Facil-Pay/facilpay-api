import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { CronLockService } from './cron-lock.service';

// ---------------------------------------------------------------------------
// Mock ioredis
// ---------------------------------------------------------------------------

const mockSet = jest.fn();
const mockDel = jest.fn();
const mockQuit = jest.fn().mockResolvedValue('OK');

jest.mock('ioredis', () => {
  return jest.fn().mockImplementation(() => ({
    set: mockSet,
    del: mockDel,
    quit: mockQuit,
  }));
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CronLockService', () => {
  let service: CronLockService;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CronLockService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockImplementation((key: string, defaultValue: any) => {
              if (key === 'REDIS_HOST') return 'localhost';
              if (key === 'REDIS_PORT') return 6379;
              return defaultValue;
            }),
          },
        },
      ],
    }).compile();

    service = module.get<CronLockService>(CronLockService);
    // Trigger onModuleInit so the Redis client is created.
    service.onModuleInit();
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  describe('acquireLock', () => {
    it('returns true when the key does not exist (SET NX succeeds)', async () => {
      mockSet.mockResolvedValueOnce('OK');

      const result = await service.acquireLock('myJob', 55_000);

      expect(result).toBe(true);
      expect(mockSet).toHaveBeenCalledWith('cron:lock:myJob', '1', 'NX', 'PX', 55_000);
    });

    it('returns false when another instance already holds the lock (SET NX returns null)', async () => {
      mockSet.mockResolvedValueOnce(null);

      const result = await service.acquireLock('myJob', 55_000);

      expect(result).toBe(false);
      expect(mockSet).toHaveBeenCalledWith('cron:lock:myJob', '1', 'NX', 'PX', 55_000);
    });

    it('uses the correct key prefix for different job names', async () => {
      mockSet.mockResolvedValue('OK');

      await service.acquireLock('dailySettlement', 55_000);
      await service.acquireLock('weeklyReport', 30_000);

      expect(mockSet).toHaveBeenNthCalledWith(1, 'cron:lock:dailySettlement', '1', 'NX', 'PX', 55_000);
      expect(mockSet).toHaveBeenNthCalledWith(2, 'cron:lock:weeklyReport', '1', 'NX', 'PX', 30_000);
    });
  });

  describe('releaseLock', () => {
    it('deletes the Redis key for the given job name', async () => {
      mockDel.mockResolvedValueOnce(1);

      await service.releaseLock('myJob');

      expect(mockDel).toHaveBeenCalledWith('cron:lock:myJob');
    });

    it('is a no-op when the key has already expired (DEL returns 0)', async () => {
      mockDel.mockResolvedValueOnce(0);

      // Should not throw.
      await expect(service.releaseLock('expiredJob')).resolves.toBeUndefined();
      expect(mockDel).toHaveBeenCalledWith('cron:lock:expiredJob');
    });
  });

  describe('onModuleDestroy', () => {
    it('quits the Redis client gracefully', async () => {
      await service.onModuleDestroy();

      expect(mockQuit).toHaveBeenCalled();
    });
  });
});
