import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { InvoicesController } from '../src/modules/invoices/invoices.controller';
import { PublicInvoicesController } from '../src/modules/invoices/public-invoices.controller';
import { InvoicesService } from '../src/modules/invoices/invoices.service';
import { Invoice, InvoiceStatus } from '../src/modules/invoices/invoice.entity';
import { InvoiceLineItem } from '../src/modules/invoices/invoice-line-item.entity';
import { Customer } from '../src/modules/customers/customer.entity';
import { AuditLog } from '../src/modules/audit-logs/audit-log.entity';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../src/modules/auth/guards/permissions.guard';
import { Role } from '../src/modules/auth/entities/role.entity';
import { InvoiceAccessGuard } from '../src/modules/invoices/invoice-access.guard';

// HTTP integration: real controllers, validation, permission guards and invoice service.
// Persistence and external delivery are isolated so no database or worker is required.
describe('Invoice terms HTTP (e2e)', () => {
  let app: INestApplication;
  let service: InvoicesService;
  let invoice: Invoice | null;
  let logs: any[];
  let settings: any;
  let email: jest.Mock;
  let createPayment: jest.Mock;
  let manager: any;
  const owner = '11111111-1111-4111-8111-111111111111';
  const finance = '22222222-2222-4222-8222-222222222222';
  const id = '33333333-3333-4333-8333-333333333333';
  const dto = {
    customerEmail: 'buyer@example.com', currency: 'USD', dueDate: '2099-01-31T00:00:00Z',
    lineItems: [{ description: 'Service', quantity: 1, unitPrice: 100 }],
    earlyPaymentDiscount: { percent: 2, days: 10 }, lateFee: { type: 'fixed', amount: 5, graceDays: 0 },
  };

  beforeEach(async () => {
    invoice = null; logs = []; settings = null;
    email = jest.fn(); createPayment = jest.fn(async () => ({ id: 'payment' }));
    const repository: any = {
      findOne: jest.fn(async ({ where }) => invoice && (!where.id || where.id === invoice.id) && (!where.publicToken || where.publicToken === invoice.publicToken) ? invoice : null),
      find: jest.fn(async () => invoice ? [invoice] : []),
      save: jest.fn(async value => { invoice = value; return value; }),
    };
    manager = {
      findOne: jest.fn(async (entity, options) => entity === Invoice ? repository.findOne(options) : entity === Customer ? { ccEmails: ['ap@example.com'], bccEmails: ['audit@example.com'] } : null),
      find: jest.fn(async () => invoice?.lineItems ?? []),
      create: jest.fn((entity, value) => Object.assign(new entity(), entity === Invoice ? { id, createdAt: new Date(), updatedAt: new Date() } : {}, value)),
      save: jest.fn(async value => {
        if (value instanceof Invoice) invoice = value;
        if (value instanceof AuditLog) logs.push(value);
        if (value instanceof InvoiceLineItem) invoice!.lineItems.push(value);
        return value;
      }),
    };
    const runner: any = { manager, connect: jest.fn(), startTransaction: jest.fn(), commitTransaction: jest.fn(), rollbackTransaction: jest.fn(), release: jest.fn(),
      query: jest.fn(async (sql: string) => sql.includes('nextNumber') ? [{ nextNumber: 1 }] : []),
    };
    const dataSource: any = { createQueryRunner: () => runner, transaction: async fn => fn(manager),
      getRepository: () => ({ findOneBy: async ({ userId }) => userId === finance ? { role: 'ADMIN' } : null }),
    };
    service = new InvoicesService(repository, {} as any, { findOne: async () => settings } as any, dataSource,
      {} as any, { sendInvoiceCreated: email } as any, { createForInvoice: createPayment } as any,
      { get: () => 'https://example.com' } as any, { dispatchEventToMerchant: jest.fn() } as any);
    const module = await Test.createTestingModule({
      controllers: [InvoicesController, PublicInvoicesController],
      providers: [Reflector, InvoiceAccessGuard, PermissionsGuard,
        { provide: InvoicesService, useValue: service }, { provide: DataSource, useValue: dataSource },
        { provide: getRepositoryToken(Role), useValue: { findOne: async ({ where }) => ({ permissions: where.id === 'finance' ? ['invoices:approve'] : [] }) } },
      ],
    }).overrideGuard(JwtAuthGuard).useValue({ canActivate: ctx => {
      const req = ctx.switchToHttp().getRequest();
      const isFinance = req.headers['x-test-actor'] === 'finance';
      req.user = { id: isFinance ? finance : owner, roleId: req.headers['x-test-no-permission'] ? 'viewer' : 'finance' };
      return true;
    } }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    await app.init();
  });

  afterEach(async () => { await app.close(); });

  it('creates, sends and exposes a discounted invoice with customer copy defaults', async () => {
    const created = await request(app.getHttpServer()).post('/v1/invoices').send(dto).expect(201);
    expect(created.body.ccEmails).toEqual(['ap@example.com']);
    expect(created.body.bccEmails).toEqual(['audit@example.com']);
    await request(app.getHttpServer()).get('/v1/public/invoices/' + created.body.publicToken).expect(404);
    await request(app.getHttpServer()).post('/v1/invoices/' + id + '/send').expect(201);
    expect(email).toHaveBeenCalledWith('buyer@example.com', expect.objectContaining({ ccEmails: ['ap@example.com'], bccEmails: ['audit@example.com'], amount: '98.00' }));
    const publicInvoice = await request(app.getHttpServer()).get('/v1/public/invoices/' + invoice!.publicToken).expect(200);
    expect(publicInvoice.body).toMatchObject({ total: '100.00', amountDue: '98.00', discountAmount: '2.00' });
    expect(publicInvoice.body).not.toHaveProperty('bccEmails');
    await request(app.getHttpServer()).post('/v1/public/invoices/' + invoice!.publicToken + '/pay').send({}).expect(201);
    expect(createPayment).toHaveBeenCalled();
    invoice!.sentAt = new Date(Date.now() - 11 * 86400000);
    const expired = await request(app.getHttpServer()).get('/v1/public/invoices/' + invoice!.publicToken).expect(200);
    expect(expired.body.amountDue).toBe('100.00');
  });

  it('validates recipients and nested terms and normalizes duplicates', async () => {
    for (const invalid of [{ ccEmails: ['invalid'] }, { bccEmails: Array(6).fill('ap@example.com') }, { earlyPaymentDiscount: { percent: 100, days: 10 } }, { lateFee: { type: 'unknown', amount: 1, graceDays: 0 } }]) {
      await request(app.getHttpServer()).post('/v1/invoices').send({ ...dto, ...invalid }).expect(400);
    }
    const response = await request(app.getHttpServer()).post('/v1/invoices').send({ ...dto, ccEmails: ['AP@example.com', 'ap@example.com'] }).expect(201);
    expect(response.body.ccEmails).toEqual(['ap@example.com']);
  });

  it('blocks sending until another permitted team member approves and audits both decisions', async () => {
    settings = { invoiceApprovalRequired: true };
    const created = await request(app.getHttpServer()).post('/v1/invoices').send(dto).expect(201);
    expect(created.body.status).toBe('pending_approval');
    await request(app.getHttpServer()).post('/v1/invoices/' + id + '/send').expect(409);
    await request(app.getHttpServer()).post('/v1/invoices/' + id + '/approve').expect(403);
    await request(app.getHttpServer()).post('/v1/invoices/' + id + '/approve').set('x-test-actor', 'finance').set('x-merchant-id', owner).set('x-test-no-permission', 'true').expect(403);
    await request(app.getHttpServer()).post('/v1/invoices/' + id + '/reject').set('x-test-actor', 'finance').set('x-merchant-id', owner).expect(201);
    expect(logs[0].action).toBe('invoice.rejected');
    await request(app.getHttpServer()).post('/v1/invoices/' + id + '/send').expect(409);
    await request(app.getHttpServer()).post('/v1/invoices/' + id + '/submit-approval').expect(201);
    await request(app.getHttpServer()).post('/v1/invoices/' + id + '/approve').set('x-test-actor', 'finance').set('x-merchant-id', owner).expect(201);
    expect(logs[1].action).toBe('invoice.approved');
    await request(app.getHttpServer()).post('/v1/invoices/' + id + '/send').expect(201);
  });

  it('exposes one automatic late fee through the public endpoint', async () => {
    await request(app.getHttpServer()).post('/v1/invoices').send(dto).expect(201);
    await request(app.getHttpServer()).post('/v1/invoices/' + id + '/send').expect(201);
    invoice!.dueDate = new Date(Date.now() - 86400000);
    await service.applyLateFee(id);
    await service.applyLateFee(id);
    const response = await request(app.getHttpServer()).get('/v1/public/invoices/' + invoice!.publicToken).expect(200);
    expect(response.body.total).toBe('105.00');
    expect(response.body.lineItems.filter(item => item.type === 'late_fee')).toHaveLength(1);
  });
});
