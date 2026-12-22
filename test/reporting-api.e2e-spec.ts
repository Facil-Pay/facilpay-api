import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { SparseFieldsInterceptor } from '../src/common/interceptors/sparse-fields.interceptor';
import { ApiKeyAuthGuard } from '../src/modules/api-keys/api-key-auth.guard';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../src/modules/auth/guards/permissions.guard';
import { GraphqlAuthGuard } from '../src/modules/graphql/graphql-auth.guard';
import { GraphqlController } from '../src/modules/graphql/graphql.controller';
import { GraphqlDataService } from '../src/modules/graphql/graphql-data.service';
import { GraphqlService } from '../src/modules/graphql/graphql.service';
import { EmailNotificationService } from '../src/modules/notifications/email-notification.service';
import { PayoutReconciliationService } from '../src/modules/payouts/payout-reconciliation.service';
import { PayoutsController } from '../src/modules/payouts/payouts.controller';
import { PayoutsService } from '../src/modules/payouts/payouts.service';
import { WebhooksController } from '../src/modules/webhooks/webhooks.controller';
import { WebhooksService } from '../src/modules/webhooks/webhooks.service';

describe('Sparse fields, reconciliation, thin webhooks and GraphQL (e2e)', () => {
  let app: INestApplication;
  const payouts = { findAll: jest.fn() };
  const reconciliation = { getReport: jest.fn() };
  const webhooks = {
    create: jest.fn(async (dto: object) => ({ id: 'w1', ...dto })),
  };
  const data = { createLoaders: () => ({}), findPage: jest.fn() };
  const authenticate = {
    canActivate: (context: any) => {
      const req = context.switchToHttp().getRequest();
      if (req.headers['x-api-key']) {
        req.apiKey = { scopes: [req.headers['x-api-key']] };
      } else if (!req.headers.authorization) throw new UnauthorizedException();
      req.user = { id: 'm1' };
      return true;
    },
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PayoutsController, WebhooksController, GraphqlController],
      providers: [
        { provide: APP_INTERCEPTOR, useClass: SparseFieldsInterceptor },
        { provide: PayoutsService, useValue: payouts },
        { provide: PayoutReconciliationService, useValue: reconciliation },
        { provide: WebhooksService, useValue: webhooks },
        { provide: EmailNotificationService, useValue: {} },
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: GraphqlDataService, useValue: data },
        GraphqlService,
        GraphqlAuthGuard,
        { provide: JwtAuthGuard, useValue: authenticate },
        { provide: ApiKeyAuthGuard, useValue: authenticate },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(authenticate)
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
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
    payouts.findAll.mockResolvedValue({
      data: [{ id: 'p1', amount: '5', status: 'PENDING', memo: 'x' }],
      total: 1,
      page: 1,
      limit: 5,
    });
    reconciliation.getReport.mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      limit: 20,
    });
    data.findPage.mockResolvedValue({ data: [], total: 3, page: 1, limit: 20 });
  });
  afterAll(() => app?.close());
  const get = (path: string) =>
    request(app.getHttpServer()).get(path).set('authorization', 'Bearer x');

  it('trims paginated items and still validates the other parameters', async () => {
    const { body } = await get('/v1/payouts?limit=5&fields=id,amount').expect(
      200,
    );
    expect(body).toEqual({
      data: [{ id: 'p1', amount: '5' }],
      total: 1,
      page: 1,
      limit: 5,
    });
    expect(payouts.findAll).toHaveBeenCalledWith(
      'm1',
      expect.objectContaining({ limit: 5 }),
    );
    await get('/v1/payouts?fields=id&bogus=1').expect(400);
  });

  it('returns 400 with the allowed list for unknown fields', async () => {
    const { body } = await get('/v1/payouts?fields=id,secret').expect(400);
    expect(body).toMatchObject({ unknownFields: ['secret'] });
    expect(body.allowedFields).toContain('transactionHash');
  });

  it('serves the reconciliation report ahead of the :id route', async () => {
    await get(
      '/v1/payouts/reconciliation?from=2026-01-01&to=2026-02-01',
    ).expect(200);
    expect(reconciliation.getReport).toHaveBeenCalledWith(
      'm1',
      expect.objectContaining({ from: '2026-01-01' }),
    );
    await get('/v1/payouts/reconciliation?from=nope&to=2026-02-01').expect(400);
    await request(app.getHttpServer())
      .get('/v1/payouts/reconciliation')
      .expect(401);
  });

  it('accepts payloadStyle thin and rejects unknown styles', async () => {
    const send = (payloadStyle: string) =>
      request(app.getHttpServer())
        .post('/v1/webhooks')
        .set('authorization', 'Bearer x')
        .send({
          url: 'https://merchant.example.com/hook',
          events: ['payment.completed'],
          payloadStyle,
        });
    expect((await send('thin').expect(201)).body.payloadStyle).toBe('thin');
    await send('tiny').expect(400);
  });

  it('runs GraphQL queries with JWT or a scoped API key', async () => {
    const send = (
      headers: Record<string, string>,
      query = '{ payments { total } }',
    ) =>
      request(app.getHttpServer())
        .post('/v1/graphql')
        .set(headers)
        .send({ query });
    expect(
      (await send({ authorization: 'Bearer x' }).expect(200)).body,
    ).toEqual({ data: { payments: { total: 3 } } });
    expect(
      (await send({ 'x-api-key': 'payments:read' }).expect(200)).body.errors,
    ).toBeUndefined();
    expect(
      (await send({ 'x-api-key': 'payouts:read' }).expect(200)).body.errors[0]
        .extensions.code,
    ).toBe('FORBIDDEN');
    await send({}).expect(401);
    await send({ authorization: 'Bearer x' }, '{ nope }').expect(400);
  });
});
