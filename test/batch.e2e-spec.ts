import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  INestApplication,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
  UseInterceptors,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { ApiKeyAuthGuard } from '../src/modules/api-keys/api-key-auth.guard';
import { ApiKeysService } from '../src/modules/api-keys/api-keys.service';
import { RequireScope } from '../src/modules/api-keys/decorators/require-scope.decorator';
import {
  encryptSigningSecret,
  signRequest,
} from '../src/modules/api-keys/request-signing';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
import { BatchAuthGuard } from '../src/modules/batch/batch-auth.guard';
import { BatchController } from '../src/modules/batch/batch.controller';
import { BatchService } from '../src/modules/batch/batch.service';
import { AppLogger } from '../src/modules/logger/logger.service';
import { IdempotencyKey } from '../src/modules/payments/idempotency.entity';
import { IdempotencyInterceptor } from '../src/modules/payments/idempotency.interceptor';
import { IdempotencyService } from '../src/modules/payments/idempotency.service';
import { MerchantThrottlerGuard } from '../src/modules/throttler/merchant-throttler.guard';
import { UsersService } from '../src/modules/users/users.service';

let created = 0;

@Controller('v1/probe')
@UseGuards(ApiKeyAuthGuard)
class ProbeController {
  @Get()
  @RequireScope('probe:read')
  read(@Req() req: any) {
    return {
      user: req.user.id,
      query: req.query,
      ip: req.socket.remoteAddress,
    };
  }

  @Post()
  @RequireScope('probe:read')
  @UseInterceptors(IdempotencyInterceptor)
  create(@Body() body: unknown) {
    created += 1;
    return { number: created, body };
  }

  @Get('admin')
  @RequireScope('probe:admin')
  admin() {
    return {};
  }

  @Get('fail')
  @RequireScope('probe:read')
  fail() {
    throw new ForbiddenException('no');
  }
}

describe('POST /v1/batch (e2e)', () => {
  let app: INestApplication;
  const previousKey = process.env.API_KEY_SIGNING_ENCRYPTION_KEY;
  const signingSecret = 'signing-secret';
  const stored = new Map<string, any>();
  const batch = (requests: unknown, key = 'key') =>
    request(app.getHttpServer())
      .post('/v1/batch')
      .set('X-API-Key', key)
      .send({ requests } as object);

  beforeEach(async () => {
    created = 0;
    stored.clear();
    process.env.API_KEY_SIGNING_ENCRYPTION_KEY = 'e2e';
    const module = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot([
          { name: 'default', ttl: 60_000, limit: 25 },
          { name: 'auth', ttl: 60_000, limit: 15 },
        ]),
      ],
      controllers: [BatchController, ProbeController],
      providers: [
        BatchService,
        BatchAuthGuard,
        ApiKeyAuthGuard,
        IdempotencyService,
        MerchantThrottlerGuard,
        { provide: APP_GUARD, useExisting: MerchantThrottlerGuard },
        {
          provide: JwtAuthGuard,
          useValue: {
            canActivate: () => {
              throw new UnauthorizedException();
            },
          },
        },
        {
          provide: ConfigService,
          useValue: { get: (_: string, fallback: unknown) => fallback },
        },
        {
          provide: UsersService,
          useValue: { assertMerchantActive: jest.fn(), findOne: jest.fn() },
        },
        { provide: AppLogger, useValue: { warn: jest.fn() } },
        {
          provide: ApiKeysService,
          useValue: {
            recordUsage: jest.fn().mockResolvedValue(undefined),
            validateKey: (key: string) => {
              if (!['key', 'signed'].includes(key))
                throw new UnauthorizedException();
              return Promise.resolve({
                id: key,
                userId: 'merchant',
                scopes: ['probe:read'],
                requireSignedRequests: key === 'signed',
                signingSecretEncrypted: encryptSigningSecret(signingSecret),
              });
            },
          },
        },
        {
          provide: getRepositoryToken(IdempotencyKey),
          useValue: {
            findOne: ({ where }: any) =>
              Promise.resolve(stored.get(where.key) ?? null),
            create: (value: any) => value,
            insert: (value: any) =>
              Promise.resolve(stored.set(value.key, value)),
            update: ({ key }: any, change: any) =>
              Promise.resolve(Object.assign(stored.get(key), change)),
            delete: ({ key }: any) => Promise.resolve(stored.delete(key)),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication({ rawBody: true });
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
  afterEach(() => app.close());
  afterAll(() => {
    if (previousKey === undefined)
      delete process.env.API_KEY_SIGNING_ENCRYPTION_KEY;
    else process.env.API_KEY_SIGNING_ENCRYPTION_KEY = previousKey;
  });

  it('runs each sub-request through its own guards and returns its own status', async () => {
    const body = { amount: '5', nested: { list: [1, '2', { a: null }] } };
    const { body: result } = await batch([
      { id: 'a', method: 'GET', path: '/v1/probe?page=2' },
      { method: 'POST', path: '/v1/probe', body },
      { method: 'GET', path: '/v1/probe/admin' },
      { method: 'GET', path: '/v1/probe/fail' },
      { method: 'GET', path: '/v1/missing' },
    ]).expect(200);
    expect(result.responses.map((r: any) => r.status)).toEqual([
      200, 201, 403, 403, 404,
    ]);
    expect(result.responses[0]).toMatchObject({
      id: 'a',
      body: { user: 'merchant', query: { page: '2' } },
    });
    expect(result.responses[0].body.ip).toContain('127.0.0.1');
    expect(result.responses[1].body.body).toEqual(body);
  });

  it('requires valid credentials', async () => {
    await batch([{ method: 'GET', path: '/v1/probe' }], 'wrong').expect(401);
    await request(app.getHttpServer())
      .post('/v1/batch')
      .send({ requests: [] })
      .expect(401);
  });

  it('rejects nested batches before running anything', async () => {
    await batch([
      { method: 'POST', path: '/v1/probe', body: {} },
      { method: 'POST', path: '/v1/batch', body: {} },
    ]).expect(400);
    expect(created).toBe(0);
  });

  it('limits a batch to 1-20 sub-requests', async () => {
    await batch([]).expect(400);
    await batch(Array(21).fill({ method: 'GET', path: '/v1/probe' })).expect(
      400,
    );
  });

  it('counts a batch of N as N requests', async () => {
    const reads = (count: number) =>
      Array(count).fill({ method: 'GET', path: '/v1/probe' });
    const first = await batch(reads(10)).expect(200);
    expect(first.headers['x-ratelimit-remaining']).toBe('15');
    // Sub-requests also use up the target route's own limit, exactly like direct calls.
    expect(first.body.responses[9].headers['x-ratelimit-remaining']).toBe('15');
    await batch(reads(16)).expect(429);
  });

  it('applies idempotency keys per sub-request', async () => {
    const create = (idempotencyKey: string, body = { a: 1 }) => ({
      method: 'POST',
      path: '/v1/probe',
      body,
      idempotencyKey,
    });
    const first = await batch([create('k1'), create('k2')]).expect(200);
    const retry = await batch([
      create('k1'),
      create('k2', { a: 2 }),
      create('k3'),
    ]).expect(200);
    expect(first.body.responses.map((r: any) => r.body.number)).toEqual([1, 2]);
    expect(retry.body.responses[0].body.number).toBe(1);
    expect(retry.body.responses[1].status).toBe(422);
    expect(retry.body.responses[2].body.number).toBe(3);
    await batch([create('same'), create('same')]).expect(422);
  });

  it('accepts one signature for the whole batch, and only for a batch', async () => {
    const send = (path: string, body: string, signature?: string) => {
      const timestamp = Math.floor(Date.now() / 1000).toString();
      return request(app.getHttpServer())
        .post(path)
        .set('X-API-Key', 'signed')
        .set('Content-Type', 'application/json')
        .set('X-FacilPay-Timestamp', timestamp)
        .set(
          'X-FacilPay-Signature',
          signature ??
            signRequest(
              signingSecret,
              'POST',
              path,
              timestamp,
              Buffer.from(body),
            ),
        )
        .send(body);
    };
    const body = JSON.stringify({
      requests: [{ method: 'POST', path: '/v1/probe', body: { a: 1 } }],
    });
    const signed = await send('/v1/batch', body).expect(200);
    expect(signed.body.responses[0].status).toBe(201);
    await send('/v1/batch', body, 'a'.repeat(64)).expect(401);
    await send('/v1/probe', '{}', 'a'.repeat(64)).expect(401);
  });
});
