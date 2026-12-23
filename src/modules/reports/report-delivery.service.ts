import { InjectQueue } from '@nestjs/bullmq';
import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { Logger } from 'pino';
import { DataSource, Repository } from 'typeorm';
import {
  buildCsv,
  DatabaseExportsSource,
  EXPORT_COLUMNS,
} from '../exports/exports.service';
import { AppLogger } from '../logger/logger.service';
import { EmailNotificationService } from '../notifications/email-notification.service';
import { UsersService } from '../users/users.service';
import { decryptDestination } from './destinations/destination-crypto';
import {
  DestinationConfig,
  ReportDestination,
  ReportUploader,
} from './destinations/destination.types';
import { S3Uploader } from './destinations/s3.uploader';
import { SftpUploader } from './destinations/sftp.uploader';
import { ConnectionTestResultDto } from './dto/connection-test-result.dto';
import { ReportSubscription } from './entities/report-subscription.entity';

export const REPORT_DELIVERY_QUEUE = 'report-deliveries';
export const REPORT_DELIVERY_ATTEMPTS = 6;
const FIRST_RETRY_DELAY_MS = 60_000;
const EXPORT_BATCH_SIZE = 1000;

export interface ReportDeliveryJob {
  subscriptionId: string;
  periodStart: string;
  periodEnd: string;
}

/** e.g. `payments-daily_2026-01-01_2026-01-01.csv`; both dates are inclusive. */
export function reportFileName(
  sub: Pick<ReportSubscription, 'reportType' | 'frequency' | 'timezone'>,
  start: Date,
  end: Date,
): string {
  const lastInstant = new Date(end.getTime() - 1);
  return `${sub.reportType}-${sub.frequency.toLowerCase()}_${dateIn(start, sub.timezone)}_${dateIn(lastInstant, sub.timezone)}.csv`;
}

function dateIn(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

@Injectable()
export class ReportDeliveryService {
  private readonly logger: Logger;
  private readonly source: DatabaseExportsSource;

  constructor(
    @InjectRepository(ReportSubscription)
    private readonly subscriptions: Repository<ReportSubscription>,
    @InjectQueue(REPORT_DELIVERY_QUEUE) private readonly queue: Queue,
    private readonly sftp: SftpUploader,
    private readonly s3: S3Uploader,
    private readonly emails: EmailNotificationService,
    private readonly users: UsersService,
    dataSource: DataSource,
    appLogger: AppLogger,
  ) {
    this.source = new DatabaseExportsSource(dataSource);
    this.logger = appLogger.child({ module: ReportDeliveryService.name });
  }

  async enqueue(
    sub: ReportSubscription,
    start: Date,
    end: Date,
  ): Promise<void> {
    const data: ReportDeliveryJob = {
      subscriptionId: sub.id,
      periodStart: start.toISOString(),
      periodEnd: end.toISOString(),
    };
    await this.queue.add('deliver', data, {
      // Replicas running the same cron enqueue the same period only once.
      jobId: `${sub.id}-${start.getTime()}-${end.getTime()}`,
      attempts: REPORT_DELIVERY_ATTEMPTS,
      backoff: { type: 'exponential', delay: FIRST_RETRY_DELAY_MS },
      removeOnComplete: { age: 86_400 },
      removeOnFail: { age: 7 * 86_400 },
    });
  }

  /** Builds and uploads one report. Throws when the upload fails. */
  async deliver(job: ReportDeliveryJob): Promise<void> {
    const sub = await this.loadWithConfig(job.subscriptionId);
    // The subscription may have been deleted, paused or moved to email while queued.
    if (!sub?.isActive || !sub.destinationConfigEncrypted) return;

    const start = new Date(job.periodStart);
    const end = new Date(job.periodEnd);
    const rows: Record<string, unknown>[] = [];
    for await (const batch of this.source.streamRows(
      sub.reportType,
      {
        merchantId: sub.merchantId,
        from: start.toISOString(),
        to: end.toISOString(),
      },
      EXPORT_BATCH_SIZE,
    )) {
      rows.push(...batch);
    }
    const csv = Buffer.from(buildCsv(EXPORT_COLUMNS[sub.reportType], rows));
    const fileName = reportFileName(sub, start, end);

    await this.uploaderFor(sub).upload(
      decryptDestination(sub.destinationConfigEncrypted),
      fileName,
      csv,
    );
    await this.subscriptions.update(
      { id: sub.id },
      { lastDeliveryStatus: 'delivered', lastDeliveryError: null },
    );
    this.logger.info(
      { subscriptionId: sub.id, fileName, rows: rows.length },
      'Report uploaded',
    );
  }

  async recordFailure(
    job: ReportDeliveryJob,
    error: unknown,
    attempts: number,
    final: boolean,
  ): Promise<void> {
    const message = errorMessage(error);
    await this.subscriptions.update(
      { id: job.subscriptionId },
      {
        lastDeliveryStatus: final ? 'failed' : 'retrying',
        lastDeliveryError: message,
      },
    );
    this.logger.warn(
      { subscriptionId: job.subscriptionId, attempts, final, error: message },
      'Report upload failed',
    );
    if (final) await this.alertMerchant(job, message, attempts);
  }

  async testConnection(
    subscription: ReportSubscription,
  ): Promise<ConnectionTestResultDto> {
    const sub = await this.loadWithConfig(subscription.id);
    if (!sub?.destinationConfigEncrypted) {
      throw new BadRequestException(
        'Only sftp and s3 destinations have a connection to test',
      );
    }
    const config = decryptDestination(sub.destinationConfigEncrypted);
    try {
      await this.uploaderFor(sub).test(config);
      return { success: true };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  }

  private async alertMerchant(
    job: ReportDeliveryJob,
    error: string,
    attempts: number,
  ): Promise<void> {
    const sub = await this.subscriptions.findOneBy({ id: job.subscriptionId });
    if (!sub) return;
    const merchant = await this.users.findOne(sub.merchantId);
    const recipients = new Set(
      [merchant?.email, ...sub.recipients].filter(
        (email): email is string => !!email,
      ),
    );
    for (const to of recipients) {
      await this.emails.sendReportDeliveryFailed(to, {
        destination: sub.destination.toUpperCase(),
        fileName: reportFileName(
          sub,
          new Date(job.periodStart),
          new Date(job.periodEnd),
        ),
        attempts,
        error,
        subscriptionId: sub.id,
      });
    }
  }

  private loadWithConfig(id: string): Promise<ReportSubscription | null> {
    return this.subscriptions
      .createQueryBuilder('sub')
      .addSelect('sub.destinationConfigEncrypted')
      .where('sub.id = :id', { id })
      .getOne();
  }

  private uploaderFor(
    sub: ReportSubscription,
  ): ReportUploader<DestinationConfig> {
    return (
      sub.destination === ReportDestination.SFTP ? this.sftp : this.s3
    ) as ReportUploader<DestinationConfig>;
  }
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}
