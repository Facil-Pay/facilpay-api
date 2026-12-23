import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ReplicaService } from './replica.service';
import { AppLogger } from '../logger/logger.service';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockRunnerQuery = jest.fn();
const mockRunnerRelease = jest.fn().mockResolvedValue(undefined);

const mockQueryRunner = {
  query: mockRunnerQuery,
  release: mockRunnerRelease,
};

const mockDataSource = {
  createQueryRunner: jest.fn().mockReturnValue(mockQueryRunner),
};

const mockLogger = {
  child: jest.fn().mockReturnThis(),
  warn: jest.fn(),
  info: jest.fn(),
  error: jest.fn(),
};

function makeConfigService(values: Record<string, any> = {}) {
  return {
    get: jest.fn().mockImplementation((key: string, defaultValue?: any) => {
      return key in values ? values[key] : defaultValue;
    }),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ReplicaService', () => {
  let service: ReplicaService;

  async function create(configValues: Record<string, any> = {}): Promise<ReplicaService> {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReplicaService,
        { provide: DataSource, useValue: mockDataSource },
        { provide: ConfigService, useValue: makeConfigService(configValues) },
        { provide: AppLogger, useValue: mockLogger },
      ],
    }).compile();
    return module.get<ReplicaService>(ReplicaService);
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockDataSource.createQueryRunner.mockReturnValue(mockQueryRunner);
  });

  describe('hasReplica', () => {
    it('returns false when DATABASE_REPLICA_URL is not set', async () => {
      service = await create();
      expect(service.hasReplica).toBe(false);
    });

    it('returns true when DATABASE_REPLICA_URL is set', async () => {
      service = await create({ DATABASE_REPLICA_URL: 'postgresql://user:pass@replica:5432/facilpay' });
      expect(service.hasReplica).toBe(true);
    });
  });

  describe('getReplicaLagSeconds', () => {
    it('returns null when no replica is configured', async () => {
      service = await create();
      const lag = await service.getReplicaLagSeconds();
      expect(lag).toBeNull();
      expect(mockDataSource.createQueryRunner).not.toHaveBeenCalled();
    });

    it('returns the lag value from pg_last_xact_replay_timestamp', async () => {
      service = await create({ DATABASE_REPLICA_URL: 'postgresql://u:p@r:5432/db' });
      mockRunnerQuery.mockResolvedValueOnce([{ lag: '5.3' }]);

      const lag = await service.getReplicaLagSeconds();

      expect(lag).toBe(5.3);
      expect(mockDataSource.createQueryRunner).toHaveBeenCalledWith('slave');
      expect(mockRunnerRelease).toHaveBeenCalled();
    });

    it('returns null and logs a warning when the query throws', async () => {
      service = await create({ DATABASE_REPLICA_URL: 'postgresql://u:p@r:5432/db' });
      mockRunnerQuery.mockRejectedValueOnce(new Error('connection refused'));

      const lag = await service.getReplicaLagSeconds();

      expect(lag).toBeNull();
      expect(mockLogger.warn).toHaveBeenCalled();
    });
  });

  describe('isReplicaHealthy', () => {
    it('returns false when no replica is configured', async () => {
      service = await create();
      expect(await service.isReplicaHealthy()).toBe(false);
    });

    it('returns true when lag is below the threshold', async () => {
      service = await create({
        DATABASE_REPLICA_URL: 'postgresql://u:p@r:5432/db',
        DATABASE_REPLICA_LAG_THRESHOLD_S: 30,
      });
      mockRunnerQuery.mockResolvedValueOnce([{ lag: '10' }]);
      expect(await service.isReplicaHealthy()).toBe(true);
    });

    it('returns false when lag exceeds the threshold', async () => {
      service = await create({
        DATABASE_REPLICA_URL: 'postgresql://u:p@r:5432/db',
        DATABASE_REPLICA_LAG_THRESHOLD_S: 30,
      });
      mockRunnerQuery.mockResolvedValueOnce([{ lag: '45' }]);
      expect(await service.isReplicaHealthy()).toBe(false);
    });
  });

  describe('createReplicaQueryRunner', () => {
    it('returns a master runner when no replica is configured', async () => {
      service = await create();
      const runner = await service.createReplicaQueryRunner();
      expect(mockDataSource.createQueryRunner).toHaveBeenCalledWith('master');
      expect(runner).toBe(mockQueryRunner);
    });

    it('returns a slave runner when replica is healthy', async () => {
      service = await create({
        DATABASE_REPLICA_URL: 'postgresql://u:p@r:5432/db',
        DATABASE_REPLICA_LAG_THRESHOLD_S: 30,
      });
      // getReplicaLagSeconds will call createQueryRunner('slave') then release,
      // then createReplicaQueryRunner returns createQueryRunner('slave') again.
      mockRunnerQuery.mockResolvedValueOnce([{ lag: '5' }]);

      const runner = await service.createReplicaQueryRunner();

      expect(mockDataSource.createQueryRunner).toHaveBeenLastCalledWith('slave');
      expect(runner).toBe(mockQueryRunner);
    });

    it('falls back to master when replica lag is above threshold', async () => {
      service = await create({
        DATABASE_REPLICA_URL: 'postgresql://u:p@r:5432/db',
        DATABASE_REPLICA_LAG_THRESHOLD_S: 10,
      });
      mockRunnerQuery.mockResolvedValueOnce([{ lag: '50' }]);

      await service.createReplicaQueryRunner();

      expect(mockDataSource.createQueryRunner).toHaveBeenLastCalledWith('master');
      expect(mockLogger.warn).toHaveBeenCalled();
    });
  });
});
