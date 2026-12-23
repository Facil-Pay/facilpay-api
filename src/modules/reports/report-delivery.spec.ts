import { UnrecoverableError } from 'bullmq';
import { encryptDestination } from './destinations/destination-crypto';
import { HostKeyMismatchError } from './destinations/sftp.uploader';
import { ReportFrequency } from './entities/report-subscription.entity';
import { ReportDeliveryProcessor } from './report-delivery.processor';
import {
  reportFileName,
  ReportDeliveryService,
} from './report-delivery.service';

describe('report delivery', () => {
  const s3Config = {
    bucket: 'b',
    region: 'eu-west-1',
    prefix: '',
    accessKeyId: 'A',
    secretAccessKey: 'S',
  };
  const jobData = {
    subscriptionId: 'sub-1',
    periodStart: '2026-01-01T00:00:00.000Z',
    periodEnd: '2026-01-08T00:00:00.000Z',
  };
  const update = jest.fn();
  const queue = { add: jest.fn() };
  const s3 = { upload: jest.fn(), test: jest.fn() };
  const emails = { sendReportDeliveryFailed: jest.fn() };
  let sub: any;
  let service: ReportDeliveryService;
  let processor: ReportDeliveryProcessor;
  const run = (attemptsMade: number) =>
    processor.process({
      data: jobData,
      attemptsMade,
      opts: { attempts: 6 },
    } as any);

  beforeEach(() => {
    process.env.REPORT_DESTINATION_ENCRYPTION_KEY = 'test-key';
    jest.resetAllMocks();
    sub = {
      id: 'sub-1',
      merchantId: 'm1',
      destination: 's3',
      reportType: 'payments',
      frequency: ReportFrequency.WEEKLY,
      timezone: 'UTC',
      isActive: true,
      recipients: ['cfo@example.com', 'owner@example.com'],
      destinationConfigEncrypted: encryptDestination(s3Config),
    };
    const builder: any = {
      addSelect: () => builder,
      where: () => builder,
      getOne: () => Promise.resolve(sub),
    };
    service = new ReportDeliveryService(
      {
        createQueryBuilder: () => builder,
        update,
        findOneBy: () => Promise.resolve(sub),
      } as any,
      queue as any,
      {} as any,
      s3 as any,
      emails as any,
      { findOne: () => Promise.resolve({ email: 'owner@example.com' }) } as any,
      {
        query: jest
          .fn()
          .mockResolvedValue([{ id: 'p1', amount: '5.00', currency: 'USD' }]),
      } as any,
      { child: () => ({ info: jest.fn(), warn: jest.fn() }) } as any,
    );
    processor = new ReportDeliveryProcessor(service);
  });
  afterEach(() => delete process.env.REPORT_DESTINATION_ENCRYPTION_KEY);

  it('names files by report type and inclusive local date range', () => {
    expect(
      reportFileName(
        sub,
        new Date(jobData.periodStart),
        new Date(jobData.periodEnd),
      ),
    ).toBe('payments-weekly_2026-01-01_2026-01-07.csv');
    expect(
      reportFileName(
        { ...sub, timezone: 'America/New_York', frequency: 'DAILY' },
        new Date('2026-01-01T05:00:00Z'),
        new Date('2026-01-02T05:00:00Z'),
      ),
    ).toBe('payments-daily_2026-01-01_2026-01-01.csv');
  });

  it('retries with exponential backoff and queues a period once', async () => {
    await service.enqueue(
      sub,
      new Date(jobData.periodStart),
      new Date(jobData.periodEnd),
    );
    const options = queue.add.mock.calls[0][2];
    expect(options).toMatchObject({
      attempts: 6,
      backoff: { type: 'exponential' },
    });
    expect(options.jobId).not.toContain(':'); // BullMQ rejects colons
  });

  it('uploads the CSV with decrypted settings', async () => {
    await run(0);
    const [config, name, data] = s3.upload.mock.calls[0];
    expect(config).toEqual(s3Config);
    expect(name).toBe('payments-weekly_2026-01-01_2026-01-07.csv');
    expect(data.toString()).toContain('p1,');
    expect(update).toHaveBeenCalledWith(
      { id: 'sub-1' },
      { lastDeliveryStatus: 'delivered', lastDeliveryError: null },
    );
  });

  it('alerts each contact once, only after the last attempt', async () => {
    s3.upload.mockRejectedValue(new Error('AccessDenied'));
    await expect(run(0)).rejects.toThrow('AccessDenied');
    expect(emails.sendReportDeliveryFailed).not.toHaveBeenCalled();
    await expect(run(5)).rejects.toThrow('AccessDenied');
    expect(
      emails.sendReportDeliveryFailed.mock.calls.map(([to]) => to),
    ).toEqual(['owner@example.com', 'cfo@example.com']);
  });

  it('stops at once and alerts when the pinned host key does not match', async () => {
    s3.upload.mockRejectedValue(new HostKeyMismatchError());
    await expect(run(0)).rejects.toThrow(UnrecoverableError);
    expect(emails.sendReportDeliveryFailed).toHaveBeenCalled();
  });

  it('drops jobs for paused subscriptions', async () => {
    sub.isActive = false;
    await run(0);
    expect(s3.upload).not.toHaveBeenCalled();
  });

  it('reports connection test failures without throwing', async () => {
    s3.test.mockRejectedValue(new Error('NoSuchBucket'));
    await expect(service.testConnection(sub)).resolves.toEqual({
      success: false,
      error: 'NoSuchBucket',
    });
    sub.destinationConfigEncrypted = null;
    await expect(service.testConnection(sub)).rejects.toThrow(
      'Only sftp and s3',
    );
  });
});
