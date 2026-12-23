import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { App } from 'supertest/types';

// Stub the heavy services so this suite exercises only the HTTP layer and the
// real idempotency interceptor/service.
jest.mock('../src/modules/payments/payments.service', () => ({
  PaymentsService: class PaymentsService {},
}));
jest.mock('../src/modules/payments/payment-sse.service', () => ({
  PaymentSseService: class PaymentSseService {},
}));
jest.mock('../src/modules/payments/invoice.service', () => ({
  InvoiceService: class InvoiceService {},
}));
jest.mock('../src/modules/payments/payment-verification.service', () => ({
  PaymentVerificationService: class PaymentVerificationService {},
}));
jest.mock('../src/modules/merchants/merchants.service', () => ({
  MerchantsService: class MerchantsService {},
}));
jest.mock('../src/modules/payment-links/payment-links.service', () => ({
  PaymentLinksService: class PaymentLinksService {},
}));
jest.mock('../src/modules/payments/export/payments-exporter', () => ({}));

import { PaymentsController } from '../src/modules/payments/payments.controller';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { PaymentSseService } from '../src/modules/payments/payment-sse.service';
import { InvoiceService } from '../src/modules/payments/invoice.service';
import { PaymentVerificationService } from '../src/modules/payments/payment-verification.service';
import { MerchantsService } from '../src/modules/merchants/merchants.service';
import { PaymentLinksController } from '../src/modules/payment-links/payment-links.controller';
import { PaymentLinksService } from '../src/modules/payment-links/payment-links.service';
import { IdempotencyService } from '../src/modules/payments/idempotency.service';
import { IdempotencyInterceptor } from '../src/modules/payments/idempotency.interceptor';
import { IdempotencyKey } from '../src/modules/payments/idempotency.entity';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
import { SseJwtGuard } from '../src/modules/auth/guards/sse-jwt.guard';
import { RolesGuard } from '../src/modules/auth/roles.guard';
import { WebhookGuard } from '../src/modules/payments/webhook.guard';
import { CorsConfigService } from '../src/modules/cors/cors-config.service';

/** In-memory stand-in for the idempotency_keys table (primary key on `key`). */
function idempotencyRepository() {
  const rows = new Map<string, IdempotencyKey>();
  return {
    rows,
    create: (value: Partial<IdempotencyKey>) => ({ ...value }) as IdempotencyKey,
    findOne: async ({ where }: { where: { key: string } }) => rows.get(where.key) ?? null,
    insert: async (value: IdempotencyKey) => {
      if (rows.has(value.key)) throw new Error('duplicate key value violates unique constraint');
      rows.set(value.key, { ...value, createdAt: new Date() });
    },
    save: async (value: IdempotencyKey) => rows.set(value.key, value).get(value.key),
    update: async ({ key }: { key: string }, values: Partial<IdempotencyKey>) => {
      const row = rows.get(key);
      if (row) Object.assign(row, values);
    },
    delete: async (where: { key?: string }) => {
      if (where.key) rows.delete(where.key);
      return { affected: 1 };
    },
  };
}

describe('Idempotent-Replayed header (e2e)', () => {
  const merchantId = '00000000-0000-4000-8000-0000000000aa';
  const paymentId = '00000000-0000-4000-8000-0000000000bb';
  let app: INestApplication<App>;
  let repository: ReturnType<typeof idempotencyRepository>;
  let sequence = 0;

  const paymentsService = {
    create: jest.fn(async (dto: { amount: number; currency: string }) => ({
      id: `payment-${++sequence}`,
      amount: dto.amount,
      currency: dto.currency,
      status: 'PENDING',
    })),
    refund: jest.fn(async (id: string, dto: { amount?: number }) => ({
      payment: { id, status: 'PARTIALLY_REFUNDED' },
      refund: { id: `refund-${++sequence}`, paymentId: id, amount: dto.amount },
    })),
  };
  const paymentLinksService = {
    redeemLink: jest.fn(async (tokenOrSlug: string) => ({
      id: `link-${tokenOrSlug}`,
      redemption: ++sequence,
    })),
  };
  const allowGuard = {
    canActivate: (context: any) => {
      context.switchToHttp().getRequest().user = { id: merchantId };
      return true;
    },
  };

  beforeAll(async () => {
    process.env.CORS_ALLOWED_ORIGINS = 'https://dashboard.example.com';
    repository = idempotencyRepository();

    const moduleFixture = await Test.createTestingModule({
      controllers: [PaymentsController, PaymentLinksController],
      providers: [
        IdempotencyService,
        IdempotencyInterceptor,
        { provide: getRepositoryToken(IdempotencyKey), useValue: repository },
        { provide: ConfigService, useValue: { get: (_key: string, fallback?: unknown) => fallback } },
        { provide: PaymentsService, useValue: paymentsService },
        { provide: PaymentSseService, useValue: {} },
        { provide: InvoiceService, useValue: {} },
        { provide: PaymentVerificationService, useValue: {} },
        { provide: MerchantsService, useValue: { enforceGeoRestriction: jest.fn().mockResolvedValue(undefined) } },
        { provide: PaymentLinksService, useValue: paymentLinksService },
      ],
    })
      .overrideGuard(JwtAuthGuard).useValue(allowGuard)
      .overrideGuard(SseJwtGuard).useValue(allowGuard)
      .overrideGuard(RolesGuard).useValue(allowGuard)
      .overrideGuard(WebhookGuard).useValue(allowGuard)
      .compile();

    app = moduleFixture.createNestApplication();
    app.enableCors(new CorsConfigService().getCorsOptions());
    await app.init();
  });

  afterAll(async () => {
    delete process.env.CORS_ALLOWED_ORIGINS;
    await app.close();
  });

  beforeEach(() => {
    repository.rows.clear();
    jest.clearAllMocks();
  });

  describe('POST /v1/payments', () => {
    const body = { amount: 100, currency: 'USD' };

    it('omits the header on first execution and sets it on replay', async () => {
      const first = await request(app.getHttpServer())
        .post('/v1/payments')
        .set('Idempotency-Key', 'pay-key-1')
        .send(body)
        .expect(201);
      expect(first.headers['idempotent-replayed']).toBeUndefined();

      const replay = await request(app.getHttpServer())
        .post('/v1/payments')
        .set('Idempotency-Key', 'pay-key-1')
        .send(body)
        .expect(201);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toEqual(first.body);
      expect(paymentsService.create).toHaveBeenCalledTimes(1);
    });

    it('never sets the header when no Idempotency-Key is sent', async () => {
      for (let i = 0; i < 2; i += 1) {
        const res = await request(app.getHttpServer()).post('/v1/payments').send(body).expect(201);
        expect(res.headers['idempotent-replayed']).toBeUndefined();
      }
      expect(paymentsService.create).toHaveBeenCalledTimes(2);
    });

    it('does not set the header when the key is reused with a different body', async () => {
      await request(app.getHttpServer())
        .post('/v1/payments')
        .set('Idempotency-Key', 'pay-key-2')
        .send(body)
        .expect(201);
      const res = await request(app.getHttpServer())
        .post('/v1/payments')
        .set('Idempotency-Key', 'pay-key-2')
        .send({ ...body, amount: 200 })
        .expect(422);
      expect(res.headers['idempotent-replayed']).toBeUndefined();
    });

    it('exposes the header to browsers through CORS', async () => {
      await request(app.getHttpServer())
        .post('/v1/payments')
        .set('Origin', 'https://dashboard.example.com')
        .set('Idempotency-Key', 'pay-key-3')
        .send(body)
        .expect(201);
      const replay = await request(app.getHttpServer())
        .post('/v1/payments')
        .set('Origin', 'https://dashboard.example.com')
        .set('Idempotency-Key', 'pay-key-3')
        .send(body)
        .expect(201);

      expect(replay.headers['access-control-allow-origin']).toBe('https://dashboard.example.com');
      expect(replay.headers['access-control-expose-headers']).toContain('Idempotent-Replayed');
      expect(replay.headers['idempotent-replayed']).toBe('true');
    });

    it('allows Idempotency-Key in CORS preflight requests', async () => {
      const res = await request(app.getHttpServer())
        .options('/v1/payments')
        .set('Origin', 'https://dashboard.example.com')
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'Idempotency-Key');
      expect(res.headers['access-control-allow-headers']).toContain('Idempotency-Key');
    });
  });

  describe('POST /v1/payments/:id/refund', () => {
    it('omits the header on first execution and sets it on replay without refunding twice', async () => {
      const body = { amount: 25, reasonCode: 'REQUESTED_BY_CUSTOMER' };
      const first = await request(app.getHttpServer())
        .post(`/v1/payments/${paymentId}/refund`)
        .set('Idempotency-Key', 'refund-key-1')
        .send(body)
        .expect(201);
      expect(first.headers['idempotent-replayed']).toBeUndefined();

      const replay = await request(app.getHttpServer())
        .post(`/v1/payments/${paymentId}/refund`)
        .set('Idempotency-Key', 'refund-key-1')
        .send(body)
        .expect(201);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toEqual(first.body);
      expect(paymentsService.refund).toHaveBeenCalledTimes(1);
    });
  });

  describe('POST /v1/payment-links/:tokenOrSlug/redeem', () => {
    it('omits the header on first execution and sets it on replay without redeeming twice', async () => {
      const body = { payerAmount: 12.5 };
      const first = await request(app.getHttpServer())
        .post('/v1/payment-links/spring-sale/redeem')
        .set('Idempotency-Key', 'redeem-key-1')
        .send(body)
        .expect(201);
      expect(first.headers['idempotent-replayed']).toBeUndefined();

      const replay = await request(app.getHttpServer())
        .post('/v1/payment-links/spring-sale/redeem')
        .set('Idempotency-Key', 'redeem-key-1')
        .send(body)
        .expect(201);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toEqual(first.body);
      expect(paymentLinksService.redeemLink).toHaveBeenCalledTimes(1);
    });
  });
});
