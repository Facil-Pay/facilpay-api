import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { InvoicesController } from '../src/modules/invoices/invoices.controller';
import { PublicInvoicesController } from '../src/modules/invoices/public-invoices.controller';
import { InvoicesService } from '../src/modules/invoices/invoices.service';
import { InvoiceStatus } from '../src/modules/invoices/invoice.entity';
import { CustomersController } from '../src/modules/customers/customers.controller';
import { CustomersService } from '../src/modules/customers/customers.service';
import { CustomerPortalService } from '../src/modules/customers/customer-portal.service';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';

describe('Invoice documents and customer erasure HTTP endpoints', () => {
  let app: INestApplication;
  let invoices: InvoicesService;
  let manager: any;
  const invoice: any = { id: 'invoice', merchantId: 'merchant', status: InvoiceStatus.DRAFT, number: 1, poNumber: 'PO-1', customFields: [{ label: 'Project', value: 'Orion' }], customerEmail: 'buyer@example.com', currency: 'USD', total: '100', subtotal: '100', taxRate: '0', taxAmount: '0', dueDate: new Date('2030-01-01'), createdAt: new Date('2026-01-01'), lineItems: [] };
  beforeAll(async () => {
    manager = { findOne: jest.fn(), find: jest.fn().mockResolvedValue([]), create: (_entity, value) => value, save: async value => ({ id: 'attachment', ...value }), query: jest.fn().mockResolvedValue([]), delete: jest.fn(), update: jest.fn() };
    const attachments = { find: jest.fn().mockResolvedValue([{ id: 'attachment', filename: 'contract.pdf', mimeType: 'application/pdf', size: 25 }]) };
    const dataSource: any = { transaction: fn => fn(manager), getRepository: () => attachments };
    invoices = new InvoicesService({ findOne: async () => invoice } as any, {} as any, {} as any, dataSource, {} as any, {} as any, {} as any, {} as any, {} as any);
    const customers = new CustomersService({} as any, {} as any, {} as any, dataSource, { record: jest.fn() } as any);
    const module = await Test.createTestingModule({ controllers: [InvoicesController, PublicInvoicesController, CustomersController], providers: [{ provide: InvoicesService, useValue: invoices }, { provide: CustomersService, useValue: customers }, { provide: CustomerPortalService, useValue: {} }] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate(context) { const req = context.switchToHttp().getRequest(); req.user = { id: 'merchant', scopes: req.headers['x-admin'] ? ['customers:admin'] : ['customers:write'] }; return true; } }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  it('uploads content-verified PDF and exposes attachment metadata on public invoice', async () => {
    manager.findOne.mockResolvedValue(invoice);
    const uploaded = await request(app.getHttpServer()).post('/v1/invoices/invoice/attachments').attach('file', Buffer.from('%PDF-1.7\ncontract\n%%EOF'), 'contract.jpg').expect(201);
    expect(uploaded.body.mimeType).toBe('application/pdf');
    expect(uploaded.body.content).toBeUndefined();
    const view = await request(app.getHttpServer()).get('/v1/public/invoices/token').expect(200);
    expect(view.body.poNumber).toBe('PO-1');
    expect(view.body.customFields).toEqual(invoice.customFields);
    expect(view.body.attachments[0].url).toBe('/v1/public/invoices/token/attachments/attachment');
  });
  it('streams a localised invoice PDF', async () => {
    const locale = jest.spyOn(invoices, 'pdfLocale').mockResolvedValueOnce('fr');
    const response = await request(app.getHttpServer()).get('/v1/invoices/invoice/pdf').expect(200).expect('Content-Type', /application\/pdf/);
    expect(response.body.subarray(0, 4).toString()).toBe('%PDF');
    locale.mockRestore();
  });

  it('rejects invalid upload content and missing files', async () => {
    await request(app.getHttpServer()).post('/v1/invoices/invoice/attachments').attach('file', Buffer.from('invalid'), 'contract.pdf').expect(400);
    await request(app.getHttpServer()).post('/v1/invoices/invoice/attachments').expect(400);
  });
  it('enforces erasure admin permission and returns an erasure timestamp', async () => {
    await request(app.getHttpServer()).post('/v1/customers/customer/erase').expect(403);
    manager.findOne.mockResolvedValue({ id: 'customer', email: 'buyer@example.com' });
    const response = await request(app.getHttpServer()).post('/v1/customers/customer/erase').set('x-admin', '1').expect(200);
    expect(response.body.id).toBe('customer');
    expect(response.body.erasedAt).toBeDefined();
  });
  it('rejects too many custom fields before updating', async () => {
    await request(app.getHttpServer()).patch('/v1/invoices/invoice').send({ customFields: Array.from({ length: 11 }, () => ({ label: 'A', value: 'B' })) }).expect(400);
  });
  it('passes PO number filters to the list service', async () => {
    const spy = jest.spyOn(invoices, 'findAll').mockResolvedValueOnce([invoice]);
    await request(app.getHttpServer()).get('/v1/invoices?poNumber=PO-1').expect(200);
    expect(spy).toHaveBeenCalledWith('merchant', expect.objectContaining({ poNumber: 'PO-1' }));
    spy.mockRestore();
  });
});
