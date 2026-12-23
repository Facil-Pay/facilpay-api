import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bullmq';
import { Event } from './entities/event.entity';
import { OutboxEntry } from './entities/outbox-entry.entity';
import { EventsService } from './events.service';
import { EventsController } from './events.controller';
import { OutboxRelayService } from './outbox-relay.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Event, OutboxEntry]),
    // Register the 'webhooks' queue so OutboxRelayService can inject it.
    // WebhooksModule also registers this queue; BullMQ deduplicates by name.
    BullModule.registerQueue({ name: 'webhooks' }),
  ],
  controllers: [EventsController],
  providers: [EventsService, OutboxRelayService],
  exports: [EventsService],
})
export class EventsModule {
  constructor(private readonly eventsService: EventsService) {
    // Clean old events on startup and schedule daily cleanup.
    this.eventsService.cleanOldEvents().catch(() => {});
  }
}
