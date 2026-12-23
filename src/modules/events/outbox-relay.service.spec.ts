import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { getQueueToken } from '@nestjs/bullmq';
import { DataSource } from 'typeorm';
import { OutboxRelayService } from './outbox-relay.service';
import { OutboxEntry } from './entities/outbox-entry.entity';
import { EventsService } from './events.service';
import { AppLogger } from '../logger/logger.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeOutboxRow(overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    id: 'entry-1',
    merchantId: 'merchant-1',
    eventType: 'payment.completed',
    payload: { amount: '100' },
    sent: false,
    sentAt: null,
    createdAt: new Date(),
    ...overrides,
  } as OutboxEntry;
}

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockQueryRunnerQuery = jest.fn();
const mockCommit = jest.fn().mockResolvedValue(undefined);
const mockRollback = jest.fn().mockResolvedValue(undefined);
const mockRelease = jest.fn().mockResolvedValue(undefined);

const mockQueryRunner = {
  connect: jest.fn().mockResolvedValue(undefined),
  startTransaction: jest.fn().mockResolvedValue(undefined),
  query: mockQueryRunnerQuery,
  commitTransaction: mockCommit,
  rollbackTransaction: mockRollback,
  release: mockRelease,
};

const mockDataSource = {
  createQueryRunner: jest.fn().mockReturnValue(mockQueryRunner),
};

const mockWebhooksQueue = {
  add: jest.fn().mockResolvedValue(undefined),
};

const mockEventsService = {
  cleanOldOutboxEntries: jest.fn().mockResolvedValue(5),
};

const mockLogger = {
  child: jest.fn().mockReturnThis(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('OutboxRelayService', () => {
  let service: OutboxRelayService;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OutboxRelayService,
        { provide: getRepositoryToken(OutboxEntry), useValue: {} },
        { provide: getQueueToken('webhooks'), useValue: mockWebhooksQueue },
        { provide: DataSource, useValue: mockDataSource },
        { provide: EventsService, useValue: mockEventsService },
        { provide: AppLogger, useValue: mockLogger },
      ],
    }).compile();

    service = module.get<OutboxRelayService>(OutboxRelayService);
  });

  describe('processOutboxBatch', () => {
    it('commits and marks rows sent when enqueueing succeeds', async () => {
      const rows = [makeOutboxRow(), makeOutboxRow({ id: 'entry-2' })];
      mockQueryRunnerQuery
        .mockResolvedValueOnce(rows)   // SELECT FOR UPDATE SKIP LOCKED
        .mockResolvedValueOnce([]);    // UPDATE sent=true

      await service.processOutboxBatch();

      expect(mockWebhooksQueue.add).toHaveBeenCalledTimes(2);
      expect(mockWebhooksQueue.add).toHaveBeenCalledWith(
        'dispatch_event',
        expect.objectContaining({ merchantId: 'merchant-1', event: 'payment.completed' }),
      );
      expect(mockQueryRunnerQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE outbox_entries'),
        expect.arrayContaining([['entry-1', 'entry-2']]),
      );
      expect(mockCommit).toHaveBeenCalled();
      expect(mockRelease).toHaveBeenCalled();
    });

    it('rolls back and logs when the transaction throws', async () => {
      mockQueryRunnerQuery.mockRejectedValueOnce(new Error('DB error'));

      await service.processOutboxBatch();

      expect(mockRollback).toHaveBeenCalled();
      expect(mockCommit).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalled();
    });

    it('does nothing when there are no unsent rows', async () => {
      mockQueryRunnerQuery.mockResolvedValueOnce([]);

      await service.processOutboxBatch();

      expect(mockWebhooksQueue.add).not.toHaveBeenCalled();
      expect(mockRollback).toHaveBeenCalled();
      expect(mockCommit).not.toHaveBeenCalled();
    });

    it('continues processing other rows when one enqueue fails', async () => {
      const rows = [makeOutboxRow(), makeOutboxRow({ id: 'entry-2' })];
      mockQueryRunnerQuery
        .mockResolvedValueOnce(rows)
        .mockResolvedValueOnce([]);

      mockWebhooksQueue.add
        .mockRejectedValueOnce(new Error('Queue unavailable'))
        .mockResolvedValueOnce(undefined);

      await service.processOutboxBatch();

      // Only the successful row should be marked sent.
      expect(mockQueryRunnerQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE outbox_entries'),
        [['entry-2']],
      );
      expect(mockCommit).toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ outboxEntryId: 'entry-1' }),
        expect.any(String),
      );
    });
  });

  describe('pruneOldEntries', () => {
    it('calls eventsService.cleanOldOutboxEntries and logs the count', async () => {
      await service.pruneOldEntries();

      expect(mockEventsService.cleanOldOutboxEntries).toHaveBeenCalled();
      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.objectContaining({ deleted: 5 }),
        expect.any(String),
      );
    });

    it('logs an error when cleanOldOutboxEntries throws', async () => {
      mockEventsService.cleanOldOutboxEntries.mockRejectedValueOnce(new Error('prune failed'));

      await service.pruneOldEntries();

      expect(mockLogger.error).toHaveBeenCalled();
    });
  });

  describe('relay', () => {
    it('skips a run when a previous one is still running', async () => {
      // Simulate a long-running batch by patching processOutboxBatch.
      let resolveBatch!: () => void;
      const longBatch = new Promise<void>((resolve) => { resolveBatch = resolve; });
      jest.spyOn(service, 'processOutboxBatch').mockReturnValueOnce(longBatch as any);

      // Start first run (doesn't await, simulating async).
      const first = service.relay();

      // Second run while first is in progress should be a no-op.
      await service.relay();

      // The batch should only have been started once.
      resolveBatch();
      await first;
      expect(service.processOutboxBatch).toHaveBeenCalledTimes(1);
    });
  });
});
