import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OutboxEntry } from './entities/outbox-entry.entity';
import { AppLogger } from '../logger/logger.service';
import { Logger } from 'pino';
import { EventsService } from './events.service';

const RELAY_BATCH_SIZE = 100;

@Injectable()
export class OutboxRelayService {
  private readonly logger: Logger;
  private relayRunning = false;

  constructor(
    @InjectRepository(OutboxEntry)
    private readonly outboxRepo: Repository<OutboxEntry>,
    @InjectQueue('webhooks') private readonly webhooksQueue: Queue,
    private readonly dataSource: DataSource,
    private readonly eventsService: EventsService,
    appLogger: AppLogger,
  ) {
    this.logger = appLogger.child({ module: OutboxRelayService.name });
  }

  /**
   * Poll every 5 seconds for unsent outbox entries and dispatch them to the
   * BullMQ 'webhooks' queue. Uses SELECT … FOR UPDATE SKIP LOCKED so multiple
   * instances never process the same row concurrently.
   */
  @Cron('*/5 * * * * *')
  async relay(): Promise<void> {
    // Prevent overlap if a previous run is still in progress.
    if (this.relayRunning) return;
    this.relayRunning = true;

    try {
      await this.processOutboxBatch();
    } finally {
      this.relayRunning = false;
    }
  }

  /**
   * Daily job to prune sent outbox entries outside the retention window.
   */
  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async pruneOldEntries(): Promise<void> {
    try {
      const deleted = await this.eventsService.cleanOldOutboxEntries();
      if (deleted > 0) {
        this.logger.info({ deleted }, 'Pruned old outbox entries');
      }
    } catch (err) {
      this.logger.error({ err }, 'Failed to prune old outbox entries');
    }
  }

  async processOutboxBatch(): Promise<void> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // SELECT ... FOR UPDATE SKIP LOCKED — TypeORM doesn't expose SKIP LOCKED
      // natively so we use a raw query.
      const rows: OutboxEntry[] = await queryRunner.query(
        `SELECT * FROM outbox_entries
         WHERE sent = false
         ORDER BY "createdAt" ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [RELAY_BATCH_SIZE],
      );

      if (rows.length === 0) {
        await queryRunner.rollbackTransaction();
        return;
      }

      const dispatched: string[] = [];
      const failed: string[] = [];

      for (const row of rows) {
        try {
          // Enqueue a deliver job for every active webhook endpoint. The
          // webhooks processor already handles endpoint lookup and signing, so
          // we publish a lightweight job that mirrors the shape used by
          // WebhooksService.dispatchEventToMerchant.
          await this.webhooksQueue.add('dispatch_event', {
            merchantId: row.merchantId,
            event: row.eventType,
            data: row.payload,
            outboxEntryId: row.id,
          });
          dispatched.push(row.id);
        } catch (err) {
          this.logger.error(
            { err, outboxEntryId: row.id },
            'Failed to enqueue outbox entry',
          );
          failed.push(row.id);
        }
      }

      if (dispatched.length > 0) {
        await queryRunner.query(
          `UPDATE outbox_entries
           SET sent = true, "sentAt" = now()
           WHERE id = ANY($1::uuid[])`,
          [dispatched],
        );
      }

      await queryRunner.commitTransaction();

      this.logger.info(
        { dispatched: dispatched.length, failed: failed.length },
        'Outbox relay batch complete',
      );
    } catch (err) {
      await queryRunner.rollbackTransaction();
      this.logger.error({ err }, 'Outbox relay transaction failed');
    } finally {
      await queryRunner.release();
    }
  }
}
