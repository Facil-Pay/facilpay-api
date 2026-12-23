import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
import { AppLogger } from '../src/modules/logger/logger.service';
import { EmailNotificationService } from '../src/modules/notifications/email-notification.service';
import { Payment } from '../src/modules/payments/payment.entity';
import { Refund } from '../src/modules/payments/refund.entity';
import { S3Uploader } from '../src/modules/reports/destinations/s3.uploader';
import { SftpUploader } from '../src/modules/reports/destinations/sftp.uploader';
import { ReportSubscription } from '../src/modules/reports/entities/report-subscription.entity';
import {
  REPORT_DELIVERY_QUEUE,
  ReportDeliveryService,
} from '../src/modules/reports/report-delivery.service';
import { ReportsController } from '../src/modules/reports/reports.controller';
import { ReportsService } from '../src/modules/reports/reports.service';
import { UsersService } from '../src/modules/users/users.service';

describe('Report destinations (e2e)', () => {
  let app: INestApplication;
  const rows = new Map<string, any>();
  const sftp = {
    host: 'sftp.merchant.example',
    username: 'u',
    password: 'top-secret',
    hostKeyFingerprint: `SHA256:${'A'.repeat(43)}`,
  };
  const s3 = {
    bucket: 'finance',
    region: 'eu-west-1',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'top-secret',
  };
  const sftpTest = jest.fn();
  const base = '/v1/reports/subscriptions';
  const post = (body: object, path = base, merchant = 'm1') =>
    request(app.getHttpServer())
      .post(path)
      .set('x-merchant', merchant)
      .send(body);

  beforeAll(async () => {
    process.env.REPORT_DESTINATION_ENCRYPTION_KEY = 'e2e';
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const module = await Test.createTestingModule({
      controllers: [ReportsController],
      providers: [
        ReportsService,
        ReportDeliveryService,
        {
          provide: getRepositoryToken(ReportSubscription),
          useValue: {
            create: (value: object) => ({ id: randomUUID(), ...value }),
            save: (value: any) => {
              rows.set(value.id, value);
              return Promise.resolve(value);
            },
            findOne: ({ where }: any) => {
              const row = rows.get(where.id);
              if (!row) return Promise.resolve(null);
              const { destinationConfigEncrypted: _hidden, ...visible } = row;
              return Promise.resolve(visible);
            },
            createQueryBuilder: () => {
              let id = '';
              const builder: any = {
                addSelect: () => builder,
                where: (_: string, p: any) => {
                  id = p.id;
                  return builder;
                },
                getOne: () => Promise.resolve(rows.get(id)),
              };
              return builder;
            },
          },
        },
        { provide: getRepositoryToken(Payment), useValue: {} },
        { provide: getRepositoryToken(Refund), useValue: {} },
        {
          provide: getQueueToken(REPORT_DELIVERY_QUEUE),
          useValue: { add: jest.fn() },
        },
        { provide: SftpUploader, useValue: { test: sftpTest } },
        { provide: S3Uploader, useValue: {} },
        { provide: EmailNotificationService, useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: DataSource, useValue: {} },
        { provide: AppLogger, useValue: { child: () => logger } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: any) => {
          const req = context.switchToHttp().getRequest();
          req.user = { id: req.headers['x-merchant'] };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });
  afterAll(async () => {
    await app.close();
    delete process.env.REPORT_DESTINATION_ENCRYPTION_KEY;
  });

  it('never returns credentials and tests the stored connection', async () => {
    const created = await post({
      frequency: 'DAILY',
      destination: 'sftp',
      sftp,
    }).expect(201);
    expect(created.body).toMatchObject({
      destination: 'sftp',
      reportType: 'payments',
      recipients: [],
    });
    expect(created.body).not.toHaveProperty('destinationConfigEncrypted');
    expect(JSON.stringify([created.body, ...rows.values()])).not.toContain(
      'top-secret',
    );

    const path = `${base}/${created.body.id}/test-connection`;
    await post({}, path).expect(200, { success: true });
    expect(sftpTest).toHaveBeenCalledWith({
      ...sftp,
      port: 22,
      directory: '.',
    });
    sftpTest.mockRejectedValueOnce(
      new Error('All configured authentication methods failed'),
    );
    await post({}, path).expect(200, {
      success: false,
      error: 'All configured authentication methods failed',
    });
    await post({}, path, 'm2').expect(403);
  });

  it('accepts s3 and switches back to email with a recipient', async () => {
    const created = await post({
      frequency: 'WEEKLY',
      destination: 's3',
      reportType: 'ledger',
      s3,
    }).expect(201);
    const patch = (body: object) =>
      request(app.getHttpServer())
        .patch(`${base}/${created.body.id}`)
        .set('x-merchant', 'm1')
        .send(body);
    await patch({ timezone: 'Europe/Paris' }).expect(200);
    await patch({ destination: 'sftp' }).expect(400);
    await patch({ destination: 'email' }).expect(400);
    await patch({ destination: 'email', recipients: ['a@example.com'] }).expect(
      200,
    );
    await post({}, `${base}/${created.body.id}/test-connection`).expect(400);
  });

  it('keeps email subscriptions working unchanged', async () => {
    const created = await post({
      frequency: 'DAILY',
      recipients: ['a@example.com'],
    }).expect(201);
    expect(created.body.destination).toBe('email');
    await post({ frequency: 'DAILY' }).expect(400);
  });

  it.each([
    ['missing settings', { destination: 'sftp' }],
    [
      'unpinned host key',
      { destination: 'sftp', sftp: { ...sftp, hostKeyFingerprint: undefined } },
    ],
    [
      'no credential',
      { destination: 'sftp', sftp: { ...sftp, password: undefined } },
    ],
    [
      'an IP address host',
      { destination: 'sftp', sftp: { ...sftp, host: '10.0.0.1' } },
    ],
    [
      'a region that is not AWS',
      { destination: 's3', s3: { ...s3, region: 'evil.example/' } },
    ],
    ['settings for another destination', { destination: 's3', s3, sftp }],
  ])('rejects %s', async (_name, body) => {
    await post({ frequency: 'DAILY', ...body }).expect(400);
  });
});
