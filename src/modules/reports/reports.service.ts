import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between } from 'typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Logger } from 'pino';
import { AppLogger } from '../logger/logger.service';
import {
  ReportSubscription,
  ReportFrequency,
} from './entities/report-subscription.entity';
import { CreateReportSubscriptionDto } from './dto/create-report-subscription.dto';
import { UpdateReportSubscriptionDto } from './dto/update-report-subscription.dto';
import { Payment, PaymentStatus } from '../payments/payment.entity';
import { Refund } from '../payments/refund.entity';
import { EmailNotificationService } from '../notifications/email-notification.service';
import { sanitizeCsvCell } from '../exports/exports.service';
import { ReportDestination } from './destinations/destination.types';
import { encryptDestination } from './destinations/destination-crypto';
import { ReportDeliveryService } from './report-delivery.service';

export interface ReportSummary {
  periodStart: Date;
  periodEnd: Date;
  frequency: ReportFrequency;
  totalPayments: number;
  completedPayments: number;
  totalVolume: number;
  totalFees: number;
  totalNetAmount: number;
  totalRefunds: number;
  refundCount: number;
  currency: string;
}

@Injectable()
export class ReportsService {
  private readonly logger: Logger;

  constructor(
    @InjectRepository(ReportSubscription)
    private readonly subscriptionRepo: Repository<ReportSubscription>,
    @InjectRepository(Payment)
    private readonly paymentRepo: Repository<Payment>,
    @InjectRepository(Refund)
    private readonly refundRepo: Repository<Refund>,
    private readonly emailNotificationService: EmailNotificationService,
    private readonly deliveryService: ReportDeliveryService,
    appLogger: AppLogger,
  ) {
    this.logger = appLogger.child({ module: ReportsService.name });
  }

  // ─── CRUD ────────────────────────────────────────────────────────────────

  async create(
    merchantId: string,
    dto: CreateReportSubscriptionDto,
  ): Promise<ReportSubscription> {
    const subscription = this.subscriptionRepo.create({
      merchantId,
      frequency: dto.frequency,
      destination: dto.destination ?? ReportDestination.EMAIL,
      reportType: dto.reportType ?? 'payments',
      destinationConfigEncrypted: this.encryptConfig(
        dto.destination ?? ReportDestination.EMAIL,
        dto,
      ),
      recipients: dto.recipients ?? [],
      timezone: dto.timezone ?? 'UTC',
      includeCsv: dto.includeCsv ?? false,
      isActive: true,
      lastSentAt: null,
    });
    return this.subscriptionRepo.save(subscription);
  }

  async findAllForMerchant(merchantId: string): Promise<ReportSubscription[]> {
    return this.subscriptionRepo.find({
      where: { merchantId },
      order: { createdAt: 'DESC' },
    });
  }

  async findOne(id: string, merchantId: string): Promise<ReportSubscription> {
    const sub = await this.subscriptionRepo.findOne({ where: { id } });
    if (!sub) throw new NotFoundException('Report subscription not found');
    if (sub.merchantId !== merchantId) throw new ForbiddenException();
    return sub;
  }

  async update(
    id: string,
    merchantId: string,
    dto: UpdateReportSubscriptionDto,
  ): Promise<ReportSubscription> {
    const sub = await this.findOne(id, merchantId);
    const { sftp, s3, ...changes } = dto;
    const destination = dto.destination ?? sub.destination;
    const encrypted = this.encryptConfig(destination, { sftp, s3 });
    const destinationChanged = destination !== sub.destination;
    if (encrypted === null && destinationChanged && destination !== ReportDestination.EMAIL) {
      throw new BadRequestException(`${destination} settings are required`);
    }
    Object.assign(
      sub,
      Object.fromEntries(
        Object.entries(changes).filter(([, value]) => value != null),
      ),
    );
    if (destination === ReportDestination.EMAIL && sub.recipients.length === 0) {
      throw new BadRequestException('Email reports need at least one recipient');
    }
    if (encrypted !== null || destinationChanged) {
      sub.destinationConfigEncrypted = encrypted;
      sub.lastDeliveryStatus = null;
      sub.lastDeliveryError = null;
    }
    return this.subscriptionRepo.save(sub);
  }

  async remove(id: string, merchantId: string): Promise<void> {
    const sub = await this.findOne(id, merchantId);
    await this.subscriptionRepo.remove(sub);
  }

  // ─── Unsubscribe (public, token-less — matches existing unsubscribe UX) ──

  async unsubscribeByEmail(subscriptionId: string, email: string): Promise<void> {
    const sub = await this.subscriptionRepo.findOne({
      where: { id: subscriptionId },
    });
    if (!sub) return; // silently succeed
    sub.recipients = sub.recipients.filter((r) => r !== email);
    if (
      sub.recipients.length === 0 &&
      sub.destination === ReportDestination.EMAIL
    ) {
      sub.isActive = false;
    }
    await this.subscriptionRepo.save(sub);
  }

  // ─── Summary builder ─────────────────────────────────────────────────────

  async buildSummary(
    merchantId: string,
    frequency: ReportFrequency,
    periodStart: Date,
    periodEnd: Date,
  ): Promise<ReportSummary> {
    const payments = await this.paymentRepo.find({
      where: {
        merchantId,
        createdAt: Between(periodStart, periodEnd),
      },
    });

    const completed = payments.filter(
      (p) =>
        p.status === PaymentStatus.COMPLETED ||
        p.status === PaymentStatus.PARTIALLY_COMPLETED,
    );

    const totalVolume = completed.reduce(
      (s, p) => s + Number(p.amount ?? 0),
      0,
    );
    const totalFees = completed.reduce(
      (s, p) => s + Number(p.feeAmount ?? 0),
      0,
    );
    const totalNetAmount = completed.reduce(
      (s, p) => s + Number(p.netAmount ?? 0),
      0,
    );

    const refunds = await this.refundRepo.find({
      where: {
        payment: { merchantId },
        createdAt: Between(periodStart, periodEnd),
      },
      relations: ['payment'],
    });

    const totalRefunds = refunds.reduce(
      (s, r) => s + Number(r.amount ?? 0),
      0,
    );

    // Derive dominant currency (first completed payment's currency, or USD)
    const currency = completed[0]?.currency ?? payments[0]?.currency ?? 'USD';

    return {
      periodStart,
      periodEnd,
      frequency,
      totalPayments: payments.length,
      completedPayments: completed.length,
      totalVolume: +totalVolume.toFixed(2),
      totalFees: +totalFees.toFixed(2),
      totalNetAmount: +totalNetAmount.toFixed(2),
      totalRefunds: +totalRefunds.toFixed(2),
      refundCount: refunds.length,
      currency,
    };
  }

  // ─── CSV builder ─────────────────────────────────────────────────────────

  buildCsv(merchantId: string, payments: Payment[]): string {
    const header =
      'ID,Amount,Currency,Status,ExternalRef,Description,FeeAmount,NetAmount,RefundedAmount,CreatedAt\n';
    const rows = payments.map((p) =>
      [
        p.id,
        p.amount,
        p.currency,
        p.status,
        p.externalReference,
        p.description,
        p.feeAmount,
        p.netAmount,
        p.refundedAmount,
        p.createdAt instanceof Date ? p.createdAt.toISOString() : p.createdAt,
      ]
        .map(sanitizeCsvCell)
        .join(','),
    );
    return header + rows.join('\n');
  }

  // ─── Period helpers ───────────────────────────────────────────────────────

  /**
   * Returns the [start, end) window that just completed for the given frequency
   * relative to `now` in the subscription's timezone.
   */
  getPeriodBounds(
    frequency: ReportFrequency,
    timezone: string,
    now: Date = new Date(),
  ): { start: Date; end: Date } {
    const today = this.localDate(now, timezone);
    const start = new Date(today);
    if (frequency === ReportFrequency.DAILY) {
      start.setUTCDate(start.getUTCDate() - 1);
    } else if (frequency === ReportFrequency.WEEKLY) {
      start.setUTCDate(start.getUTCDate() - 7);
    } else {
      start.setUTCMonth(start.getUTCMonth() - 1);
      // The previous month can be shorter: 31 March maps to its last day, not 3 March.
      if (start.getUTCDate() !== today.getUTCDate()) start.setUTCDate(0);
    }
    return {
      start: this.localMidnight(start, timezone),
      end: this.localMidnight(today, timezone),
    };
  }

  /**
   * Returns true if a subscription is due to be sent at `now`.
   * A subscription is due when:
   *  - it's active
   *  - it has never been sent, or the last report ended on or before the start
   *    of the period that just completed
   */
  isDue(sub: ReportSubscription, now: Date = new Date()): boolean {
    if (!sub.isActive) return false;
    const { start } = this.getPeriodBounds(sub.frequency, sub.timezone, now);
    if (sub.lastSentAt === null) return true;
    return this.lastReportEnd(sub.lastSentAt, sub.timezone) <= start;
  }

  // ─── Cron ─────────────────────────────────────────────────────────────────

  /** Runs every hour; dispatches due reports */
  @Cron(CronExpression.EVERY_HOUR)
  async dispatchDueReports(): Promise<void> {
    const active = await this.subscriptionRepo.find({
      where: { isActive: true },
    });

    const now = new Date();
    const due = active.filter((s) => this.isDue(s, now));

    this.logger.info(
      { total: active.length, due: due.length },
      'Checking report subscriptions',
    );

    for (const sub of due) {
      try {
        await this.dispatchReport(sub, now);
      } catch (err: any) {
        this.logger.error(
          { subscriptionId: sub.id, error: err?.message },
          'Failed to dispatch report',
        );
      }
    }
  }

  async dispatchReport(sub: ReportSubscription, now: Date = new Date()): Promise<void> {
    const period = this.getPeriodBounds(sub.frequency, sub.timezone, now);
    const { end } = period;
    let { start } = period;
    if (sub.lastSentAt) {
      // Months differ in length and runs can be late. Close a gap shorter than one
      // period so no day is left out of every report.
      const previousEnd = this.lastReportEnd(sub.lastSentAt, sub.timezone);
      const length = end.getTime() - start.getTime();
      if (previousEnd < start && start.getTime() - previousEnd.getTime() < length) {
        start = previousEnd;
      }
    }

    if (sub.destination === ReportDestination.SFTP || sub.destination === ReportDestination.S3) {
      // Before enqueueing, so it cannot overwrite the worker's result.
      await this.subscriptionRepo.update(
        { id: sub.id },
        { lastDeliveryStatus: 'pending', lastDeliveryError: null },
      );
      await this.deliveryService.enqueue(sub, start, end);
      await this.subscriptionRepo.update({ id: sub.id }, { lastSentAt: now });
      this.logger.info(
        { subscriptionId: sub.id, destination: sub.destination },
        'Report queued for upload',
      );
      return;
    }

    const summary = await this.buildSummary(sub.merchantId, sub.frequency, start, end);

    let csvAttachment: string | undefined;
    if (sub.includeCsv) {
      const payments = await this.paymentRepo.find({
        where: {
          merchantId: sub.merchantId,
          createdAt: Between(start, end),
        },
      });
      csvAttachment = this.buildCsv(sub.merchantId, payments);
    }

    for (const recipient of sub.recipients) {
      await this.emailNotificationService.sendMerchantReport(
        recipient,
        summary,
        sub.id,
        csvAttachment,
      );
    }

    sub.lastSentAt = now;
    await this.subscriptionRepo.save(sub);

    this.logger.info(
      { subscriptionId: sub.id, recipients: sub.recipients.length },
      'Report dispatched',
    );
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  private encryptConfig(
    destination: ReportDestination,
    { sftp, s3 }: Pick<CreateReportSubscriptionDto, 'sftp' | 's3'>,
  ): string | null {
    if (
      (sftp && destination !== ReportDestination.SFTP) ||
      (s3 && destination !== ReportDestination.S3)
    ) {
      throw new BadRequestException(
        `Settings do not match the ${destination} destination`,
      );
    }
    if (sftp) {
      return encryptDestination({
        ...sftp,
        port: sftp.port ?? 22,
        directory: sftp.directory || '.',
      });
    }
    if (s3) return encryptDestination({ ...s3, prefix: s3.prefix ?? '' });
    return null;
  }

  private lastReportEnd(lastSentAt: Date, timezone: string): Date {
    return this.localMidnight(this.localDate(lastSentAt, timezone), timezone);
  }

  /** The calendar date of `instant` in `timezone`, as a UTC midnight. */
  private localDate(instant: Date, timezone: string): Date {
    const local = new Date(
      instant.getTime() + this.zoneOffsetMs(instant, timezone),
    );
    local.setUTCHours(0, 0, 0, 0);
    return local;
  }

  /** The instant at which calendar date `date` begins in `timezone`. */
  private localMidnight(date: Date, timezone: string): Date {
    // The second pass corrects for a DST change between the guess and midnight.
    const guess = new Date(
      date.getTime() - this.zoneOffsetMs(date, timezone),
    );
    return new Date(date.getTime() - this.zoneOffsetMs(guess, timezone));
  }

  private zoneOffsetMs(instant: Date, timezone: string): number {
    try {
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', {
          timeZone: timezone,
          hourCycle: 'h23',
          year: 'numeric',
          month: 'numeric',
          day: 'numeric',
          hour: 'numeric',
          minute: 'numeric',
          second: 'numeric',
        })
          .formatToParts(instant)
          .map(({ type, value }) => [type, Number(value)]),
      );
      const wallClock = Date.UTC(
        parts.year,
        parts.month - 1,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second,
      );
      return wallClock - Math.floor(instant.getTime() / 1000) * 1000;
    } catch {
      return 0; // Invalid timezones fall back to UTC.
    }
  }
}
