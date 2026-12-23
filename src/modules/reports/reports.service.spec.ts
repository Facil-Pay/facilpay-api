import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ReportsService, ReportSummary } from './reports.service';
import {
  ReportSubscription,
  ReportFrequency,
} from './entities/report-subscription.entity';
import { Payment, PaymentStatus } from '../payments/payment.entity';
import { Refund } from '../payments/refund.entity';
import { EmailNotificationService } from '../notifications/email-notification.service';
import { AppLogger } from '../logger/logger.service';
import { ReportDeliveryService } from './report-delivery.service';
import { decryptDestination } from './destinations/destination-crypto';
import { ReportDestination } from './destinations/destination.types';

const mockRepo = () => ({
  create: jest.fn(),
  save: jest.fn(),
  find: jest.fn(),
  findOne: jest.fn(),
  remove: jest.fn(),
  update: jest.fn(),
});

const mockDeliveryService = { enqueue: jest.fn() };
const mockEmailService = { sendMerchantReport: jest.fn() };
const mockLogger = {
  child: () => ({ info: jest.fn(), error: jest.fn(), debug: jest.fn() }),
};

describe('ReportsService', () => {
  let service: ReportsService;
  let subscriptionRepo: ReturnType<typeof mockRepo>;
  let paymentRepo: ReturnType<typeof mockRepo>;
  let refundRepo: ReturnType<typeof mockRepo>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReportsService,
        { provide: getRepositoryToken(ReportSubscription), useFactory: mockRepo },
        { provide: getRepositoryToken(Payment), useFactory: mockRepo },
        { provide: getRepositoryToken(Refund), useFactory: mockRepo },
        { provide: EmailNotificationService, useValue: mockEmailService },
        { provide: ReportDeliveryService, useValue: mockDeliveryService },
        { provide: AppLogger, useValue: mockLogger },
      ],
    }).compile();

    service = module.get(ReportsService);
    subscriptionRepo = module.get(getRepositoryToken(ReportSubscription));
    paymentRepo = module.get(getRepositoryToken(Payment));
    refundRepo = module.get(getRepositoryToken(Refund));
  });

  // ─── getPeriodBounds ──────────────────────────────────────────────────────

  describe('getPeriodBounds', () => {
    const now = new Date('2026-09-26T14:30:00.000Z'); // Saturday 14:30 UTC

    it('DAILY returns yesterday window', () => {
      const { start, end } = service.getPeriodBounds(
        ReportFrequency.DAILY,
        'UTC',
        now,
      );
      expect(end.toISOString()).toBe('2026-09-26T00:00:00.000Z');
      expect(start.toISOString()).toBe('2026-09-25T00:00:00.000Z');
    });

    it('WEEKLY returns last 7 days', () => {
      const { start, end } = service.getPeriodBounds(
        ReportFrequency.WEEKLY,
        'UTC',
        now,
      );
      expect(end.toISOString()).toBe('2026-09-26T00:00:00.000Z');
      expect(start.toISOString()).toBe('2026-09-19T00:00:00.000Z');
    });

    it('MONTHLY returns last calendar month window', () => {
      const { start, end } = service.getPeriodBounds(
        ReportFrequency.MONTHLY,
        'UTC',
        now,
      );
      expect(end.toISOString()).toBe('2026-09-26T00:00:00.000Z');
      expect(start.getUTCMonth()).toBe(7); // August
    });

    it('respects timezone offset for period boundary', () => {
      // "America/New_York" is UTC-4 in September (EDT)
      // 14:30 UTC = 10:30 local → still Sep 26 locally → midnight local = Sep 26 04:00 UTC
      const { end } = service.getPeriodBounds(
        ReportFrequency.DAILY,
        'America/New_York',
        now,
      );
      // Local midnight on Sep 26 in EDT (UTC-4) = 04:00 UTC
      expect(end.toISOString()).toBe('2026-09-26T04:00:00.000Z');
    });
  });

  // ─── isDue ────────────────────────────────────────────────────────────────

  describe('isDue', () => {
    const now = new Date('2026-09-26T14:00:00.000Z');

    it('returns true when lastSentAt is null (never sent)', () => {
      const sub = { isActive: true, lastSentAt: null, frequency: ReportFrequency.DAILY, timezone: 'UTC' } as ReportSubscription;
      expect(service.isDue(sub, now)).toBe(true);
    });

    it('returns false when lastSentAt is within current period', () => {
      // Current DAILY period start = 2026-09-26T00:00:00Z
      const sub = {
        isActive: true,
        lastSentAt: new Date('2026-09-26T01:00:00.000Z'),
        frequency: ReportFrequency.DAILY,
        timezone: 'UTC',
      } as ReportSubscription;
      expect(service.isDue(sub, now)).toBe(false);
    });

    it('returns true when lastSentAt predates current period', () => {
      const sub = {
        isActive: true,
        lastSentAt: new Date('2026-09-24T12:00:00.000Z'),
        frequency: ReportFrequency.DAILY,
        timezone: 'UTC',
      } as ReportSubscription;
      expect(service.isDue(sub, now)).toBe(true);
    });

    it('is due the day after the last daily report, leaving no gap', () => {
      const sub = {
        isActive: true,
        lastSentAt: new Date('2026-09-25T01:00:00.000Z'),
        frequency: ReportFrequency.DAILY,
        timezone: 'UTC',
      } as ReportSubscription;
      expect(service.isDue(sub, now)).toBe(true);
    });

    it('returns false for inactive subscription', () => {
      const sub = {
        isActive: false,
        lastSentAt: null,
        frequency: ReportFrequency.DAILY,
        timezone: 'UTC',
      } as ReportSubscription;
      expect(service.isDue(sub, now)).toBe(false);
    });
  });

  // ─── buildSummary totals ──────────────────────────────────────────────────

  describe('buildSummary', () => {
    it('aggregates completed payment totals correctly', async () => {
      const payments: Partial<Payment>[] = [
        { status: PaymentStatus.COMPLETED, amount: 100, feeAmount: 3, netAmount: 97, currency: 'USD' },
        { status: PaymentStatus.COMPLETED, amount: 200, feeAmount: 6, netAmount: 194, currency: 'USD' },
        { status: PaymentStatus.PENDING, amount: 50, feeAmount: 0, netAmount: 50, currency: 'USD' },
      ] as unknown as Payment[];
      const refunds: Partial<Refund>[] = [
        { amount: 20 },
        { amount: 10 },
      ] as unknown as Refund[];

      paymentRepo.find.mockResolvedValue(payments);
      refundRepo.find.mockResolvedValue(refunds);

      const start = new Date('2026-09-25T00:00:00.000Z');
      const end = new Date('2026-09-26T00:00:00.000Z');
      const summary: ReportSummary = await service.buildSummary(
        'merchant-1',
        ReportFrequency.DAILY,
        start,
        end,
      );

      expect(summary.totalPayments).toBe(3);
      expect(summary.completedPayments).toBe(2);
      expect(summary.totalVolume).toBe(300);
      expect(summary.totalFees).toBe(9);
      expect(summary.totalNetAmount).toBe(291);
      expect(summary.totalRefunds).toBe(30);
      expect(summary.refundCount).toBe(2);
      expect(summary.currency).toBe('USD');
    });

    it('handles empty payment set gracefully', async () => {
      paymentRepo.find.mockResolvedValue([]);
      refundRepo.find.mockResolvedValue([]);

      const summary = await service.buildSummary(
        'merchant-2',
        ReportFrequency.WEEKLY,
        new Date(),
        new Date(),
      );

      expect(summary.totalPayments).toBe(0);
      expect(summary.totalVolume).toBe(0);
      expect(summary.currency).toBe('USD'); // fallback
    });
  });

  // ─── buildCsv ─────────────────────────────────────────────────────────────

  describe('buildCsv', () => {
    it('produces correct header and rows', () => {
      const payment = {
        id: 'pay-1',
        amount: 100,
        currency: 'USD',
        status: PaymentStatus.COMPLETED,
        externalReference: null,
        description: 'Test',
        feeAmount: 3,
        netAmount: 97,
        refundedAmount: 0,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      } as unknown as Payment;

      const csv = service.buildCsv('merchant-1', [payment]);
      const lines = csv.split('\n');

      expect(lines[0]).toBe(
        'ID,Amount,Currency,Status,ExternalRef,Description,FeeAmount,NetAmount,RefundedAmount,CreatedAt',
      );
      expect(lines[1]).toContain('pay-1');
      expect(lines[1]).toContain('100');
      expect(lines[1]).toContain('USD');
    });
  });

  describe('destinations', () => {
    const sftp = {
      host: 'sftp.merchant.example',
      username: 'facilpay',
      password: 'secret-password',
      hostKeyFingerprint: `SHA256:${'A'.repeat(43)}`,
    };
    const emailSub = () =>
      ({
        id: 'sub-1',
        merchantId: 'merchant-1',
        destination: ReportDestination.EMAIL,
        recipients: ['a@example.com'],
        frequency: ReportFrequency.DAILY,
        timezone: 'UTC',
        isActive: true,
        lastSentAt: null,
      }) as unknown as ReportSubscription;

    beforeEach(() => {
      process.env.REPORT_DESTINATION_ENCRYPTION_KEY = 'test-key';
      jest.clearAllMocks();
      subscriptionRepo.create.mockImplementation((value: unknown) => value);
      subscriptionRepo.save.mockImplementation((value: unknown) =>
        Promise.resolve(value),
      );
    });
    afterEach(() => delete process.env.REPORT_DESTINATION_ENCRYPTION_KEY);

    it('stores sftp credentials encrypted', async () => {
      const saved = await service.create('merchant-1', {
        frequency: ReportFrequency.DAILY,
        destination: ReportDestination.SFTP,
        sftp,
      });
      expect(JSON.stringify(saved)).not.toContain('secret-password');
      expect(decryptDestination(saved.destinationConfigEncrypted!)).toEqual({
        ...sftp,
        port: 22,
        directory: '.',
      });
      expect(saved.recipients).toEqual([]);
    });

    it('rejects settings that do not match the destination', async () => {
      await expect(
        service.create('merchant-1', {
          frequency: ReportFrequency.DAILY,
          destination: ReportDestination.S3,
          sftp,
        }),
      ).rejects.toThrow('Settings do not match');
    });

    it('requires settings to switch destination, and drops them on return to email', async () => {
      subscriptionRepo.findOne.mockResolvedValue(emailSub());
      await expect(
        service.update('sub-1', 'merchant-1', {
          destination: ReportDestination.SFTP,
        }),
      ).rejects.toThrow('sftp settings are required');

      subscriptionRepo.findOne.mockResolvedValue({
        ...emailSub(),
        destination: ReportDestination.SFTP,
      });
      const updated = await service.update('sub-1', 'merchant-1', {
        destination: ReportDestination.EMAIL,
      });
      expect(updated.destinationConfigEncrypted).toBeNull();
    });

    it('keeps stored credentials when unrelated settings change', async () => {
      subscriptionRepo.findOne.mockResolvedValue({
        ...emailSub(),
        destination: ReportDestination.SFTP,
      });
      const updated = await service.update('sub-1', 'merchant-1', {
        timezone: 'Europe/Paris',
      });
      expect(updated).not.toHaveProperty('destinationConfigEncrypted');
      expect(updated.timezone).toBe('Europe/Paris');
    });

    it('queues uploads instead of emailing', async () => {
      const now = new Date('2026-09-26T14:00:00.000Z');
      const sub = { ...emailSub(), destination: ReportDestination.S3 };
      await service.dispatchReport(sub, now);
      expect(mockDeliveryService.enqueue).toHaveBeenCalledWith(
        sub,
        new Date('2026-09-25T00:00:00.000Z'),
        new Date('2026-09-26T00:00:00.000Z'),
      );
      expect(mockEmailService.sendMerchantReport).not.toHaveBeenCalled();
    });

    it('extends a monthly report over the day a shorter month would drop', async () => {
      const sub = {
        ...emailSub(),
        destination: ReportDestination.S3,
        frequency: ReportFrequency.MONTHLY,
        lastSentAt: new Date('2026-03-31T01:00:00.000Z'),
      };
      const now = new Date('2026-05-01T01:00:00.000Z');
      expect(service.isDue(sub, now)).toBe(true);
      await service.dispatchReport(sub, now);
      expect(mockDeliveryService.enqueue).toHaveBeenCalledWith(
        sub,
        new Date('2026-03-31T00:00:00.000Z'),
        new Date('2026-05-01T00:00:00.000Z'),
      );
    });
  });
});
