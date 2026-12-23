import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ExportsController } from './exports.controller';
import { DatabaseExportsSource, ExportsService } from './exports.service';
import { ReplicaService } from '../database/replica.service';
import { DatabaseModule } from '../database/database.module';

/**
 * Registers the asynchronous export pipeline:
 * - `POST /v1/exports` enqueues a job on the BullMQ `exports` queue.
 * - The service streams merchant-scoped rows in batches and writes the file
 *   through its configured storage adapter.
 * - `GET /v1/exports/:id` reports status and `GET /v1/exports/:id/download`
 *   serves the file via a signed, expiring, owner-only URL.
 *
 * The existing synchronous `GET /v1/payments/export` endpoint is untouched
 * and remains available for small ranges.
 *
 * When DATABASE_REPLICA_URL is set, export queries are routed to the read
 * replica via ReplicaService to relieve the primary.
 */
@Module({
  imports: [DatabaseModule],
  controllers: [ExportsController],
  providers: [
    {
      provide: ExportsService,
      inject: [DataSource, ConfigService, ReplicaService],
      useFactory: (
        dataSource: DataSource,
        configService: ConfigService,
        replicaService: ReplicaService,
      ) => {
        // Use a replica-aware source when a replica is configured.
        const source = new DatabaseExportsSource(dataSource, replicaService);
        return new ExportsService({
          source,
          connection: {
            host: configService.get('REDIS_HOST', 'localhost'),
            port: Number(configService.get('REDIS_PORT', '6379')),
          },
          retentionDays: Number(configService.get('EXPORT_RETENTION_DAYS', '7')),
          batchSize: Number(configService.get('EXPORT_BATCH_SIZE', '1000')),
          signingSecret: configService.get(
            'EXPORT_SIGNING_SECRET',
            'exports-dev-secret',
          ),
        });
      },
    },
  ],
  exports: [ExportsService],
})
export class ExportsModule {}
