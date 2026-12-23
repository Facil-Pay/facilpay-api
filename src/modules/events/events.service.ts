import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThanOrEqual, EntityManager } from 'typeorm';
import { Event } from './entities/event.entity';
import { OutboxEntry } from './entities/outbox-entry.entity';
import { AppLogger } from '../logger/logger.service';
import { Logger } from 'pino';
import { ConfigService } from '@nestjs/config';
import { sanitizeBody } from '../logger/logging.utils';

@Injectable()
export class EventsService {
  private readonly logger: Logger;
  private readonly retentionDays: number;

  constructor(
    @InjectRepository(Event)
    private readonly eventRepo: Repository<Event>,
    @InjectRepository(OutboxEntry)
    private readonly outboxRepo: Repository<OutboxEntry>,
    private readonly configService: ConfigService,
    appLogger: AppLogger,
  ) {
    this.logger = appLogger.child({ module: EventsService.name });
    this.retentionDays = Number(this.configService.get('EVENT_RETENTION_DAYS', 30));
  }

  emit(merchantId: string | null, type: string, payload: Record<string, any>): Event {
    const sanitized = sanitizeBody(payload, 0) as Record<string, any>;
    const event = this.eventRepo.create({ merchantId, type, payload: sanitized });
    this.eventRepo.save(event).catch((err) =>
      this.logger.error({ err }, 'Failed to save event to events table'),
    );
    // Dual-write: also queue an outbox entry for guaranteed webhook delivery.
    const entry = this.outboxRepo.create({ merchantId, eventType: type, payload: sanitized });
    this.outboxRepo.save(entry).catch((err) =>
      this.logger.error({ err }, 'Failed to save outbox entry'),
    );
    return event;
  }

  /**
   * Write both an `events` row and an `outbox_entries` row inside the caller's
   * existing transaction. Use this when webhook delivery must be atomic with the
   * state change (e.g. inside a settlement transaction).
   */
  async emitInTransaction(
    manager: EntityManager,
    merchantId: string | null,
    type: string,
    payload: Record<string, any>,
  ): Promise<OutboxEntry> {
    const sanitized = sanitizeBody(payload, 0) as Record<string, any>;

    // Persist the event log entry within the same transaction.
    const event = manager.create(Event, { merchantId, type, payload: sanitized });
    await manager.save(event);

    // Persist the outbox entry within the same transaction so the relay can
    // dispatch it to BullMQ once the transaction commits.
    const entry = manager.create(OutboxEntry, {
      merchantId,
      eventType: type,
      payload: sanitized,
    });
    return manager.save(entry);
  }

  async findAll(
    merchantId: string,
    options: { type?: string; from?: Date; to?: Date; cursor?: string; limit?: number },
  ): Promise<{ data: Event[]; nextCursor: string | null; hasMore: boolean }> {
    const limit = options.limit || 20;
    const query = this.eventRepo.createQueryBuilder('event')
      .where('event.merchantId = :merchantId', { merchantId });

    if (options.type) {
      query.andWhere('event.type = :type', { type: options.type });
    }
    if (options.from) {
      query.andWhere('event.createdAt >= :from', { from: options.from });
    }
    if (options.to) {
      query.andWhere('event.createdAt <= :to', { to: options.to });
    }

    query.orderBy('event.createdAt', 'DESC').addOrderBy('event.id', 'DESC').take(limit + 1);

    if (options.cursor) {
      const decoded = Buffer.from(options.cursor, 'base64').toString('utf-8');
      const [cursorDate, cursorId] = decoded.split(':');
      query.andWhere(
        '(event.createdAt < :cursorDate OR (event.createdAt = :cursorDate AND event.id < :cursorId))',
        { cursorDate: new Date(cursorDate), cursorId },
      );
    }

    const events = await query.getMany();
    const hasMore = events.length > limit;
    if (hasMore) events.pop();

    const last = events[events.length - 1];
    const nextCursor = last
      ? Buffer.from(`${last.createdAt.toISOString()}:${last.id}`).toString('base64')
      : null;

    return { data: events, nextCursor, hasMore };
  }

  async findOne(id: string, merchantId: string): Promise<Event> {
    const event = await this.eventRepo.findOneBy({ id, merchantId });
    if (!event) {
      throw new NotFoundException(`Event ${id} not found`);
    }
    return event;
  }

  async cleanOldEvents(): Promise<number> {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - this.retentionDays);
    const result = await this.eventRepo.delete({ createdAt: LessThanOrEqual(cutoff) });
    return result.affected || 0;
  }

  /** Prune sent outbox entries older than the retention window. */
  async cleanOldOutboxEntries(): Promise<number> {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - this.retentionDays);
    const result = await this.outboxRepo.delete({
      sent: true,
      createdAt: LessThanOrEqual(cutoff),
    });
    return result.affected || 0;
  }
}