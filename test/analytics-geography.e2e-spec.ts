import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { GeographyAnalyticsController } from '../src/modules/analytics/geography-analytics.controller';
import { GeographyAnalyticsService } from '../src/modules/analytics/geography-analytics.service';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';

interface FakePayment {
  merchantId: string;
  payerCountry: string | null;
  currency: string;
  amount: number;
  status: string;
  createdAt: Date;
}

const MERCHANT = 'merchant-a';

const payments: FakePayment[] = [
  {
    merchantId: MERCHANT,
    payerCountry: 'NG',
    currency: 'USDC',
    amount: 100,
    status: 'COMPLETED',
    createdAt: new Date('2026-11-05T10:00:00Z'),
  },
  {
    merchantId: MERCHANT,
    payerCountry: 'NG',
    currency: 'USDC',
    amount: 50,
    status: 'PARTIALLY_REFUNDED',
    createdAt: new Date('2026-11-06T10:00:00Z'),
  },
  {
    merchantId: MERCHANT,
    payerCountry: 'BR',
    currency: 'USDC',
    amount: 250,
    status: 'COMPLETED',
    createdAt: new Date('2026-11-07T10:00:00Z'),
  },
  // Created before geo capture existed (or lookup failed): reported as unknown.
  {
    merchantId: MERCHANT,
    payerCountry: null,
    currency: 'USDC',
    amount: 25,
    status: 'COMPLETED',
    createdAt: new Date('2026-11-08T10:00:00Z'),
  },
  {
    merchantId: MERCHANT,
    payerCountry: 'NG',
    currency: 'XLM',
    amount: 40,
    status: 'COMPLETED',
    createdAt: new Date('2026-11-09T10:00:00Z'),
  },
  // Not captured: excluded.
  {
    merchantId: MERCHANT,
    payerCountry: 'KE',
    currency: 'USDC',
    amount: 999,
    status: 'FAILED',
    createdAt: new Date('2026-11-09T10:00:00Z'),
  },
  // Outside the range: excluded.
  {
    merchantId: MERCHANT,
    payerCountry: 'GH',
    currency: 'USDC',
    amount: 70,
    status: 'COMPLETED',
    createdAt: new Date('2026-12-15T10:00:00Z'),
  },
  // Another merchant: excluded.
  {
    merchantId: 'merchant-b',
    payerCountry: 'US',
    currency: 'USDC',
    amount: 5000,
    status: 'COMPLETED',
    createdAt: new Date('2026-11-05T10:00:00Z'),
  },
];

/** Evaluates the geography query's filters and grouping over the fake rows. */
const fakeDataSource = {
  query: jest.fn(async (sql: string, params: unknown[]) => {
    const [merchantId, statuses, from, to, currency] = params as [
      string,
      string[],
      Date,
      Date,
      string | undefined,
    ];
    const filterByCurrency = sql.includes('p."currency" = $5');
    const groups = new Map<
      string,
      { country: string; currency: string; count: number; volume: number }
    >();
    for (const p of payments) {
      if (p.merchantId !== merchantId || !statuses.includes(p.status)) continue;
      if (p.createdAt < from || p.createdAt >= to) continue;
      if (filterByCurrency && p.currency !== currency) continue;
      const country = p.payerCountry || 'unknown';
      const key = `${country}|${p.currency}`;
      const group = groups.get(key) ?? {
        country,
        currency: p.currency,
        count: 0,
        volume: 0,
      };
      group.count += 1;
      group.volume += p.amount;
      groups.set(key, group);
    }
    return [...groups.values()].map((g) => ({
      ...g,
      volume: g.volume.toFixed(2),
    }));
  }),
};

describe('Geography analytics (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [GeographyAnalyticsController],
      providers: [
        GeographyAnalyticsService,
        { provide: DataSource, useValue: fakeDataSource },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: any) => {
          const req = context.switchToHttp().getRequest();
          if (req.headers.authorization !== 'Bearer merchant-a')
            throw new UnauthorizedException();
          req.user = { id: MERCHANT, roles: ['USER'] };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  const get = (query: Record<string, string>) =>
    request(app.getHttpServer())
      .get('/v1/analytics/geography')
      .query(query)
      .set('Authorization', 'Bearer merchant-a');

  it('groups captured volume and count by payer country, with unknown countries labelled', async () => {
    const res = await get({
      from: '2026-11-01T00:00:00Z',
      to: '2026-12-01T00:00:00Z',
    }).expect(200);

    expect(res.body).toEqual({
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-12-01T00:00:00.000Z',
      currency: null,
      countries: [
        {
          country: 'BR',
          currency: 'USDC',
          count: 1,
          volume: '250.00',
          volumeShare: 0.5882,
        },
        {
          country: 'NG',
          currency: 'USDC',
          count: 2,
          volume: '150.00',
          volumeShare: 0.3529,
        },
        {
          country: 'unknown',
          currency: 'USDC',
          count: 1,
          volume: '25.00',
          volumeShare: 0.0588,
        },
        {
          country: 'NG',
          currency: 'XLM',
          count: 1,
          volume: '40.00',
          volumeShare: 1,
        },
      ],
      totals: [
        { currency: 'USDC', count: 4, volume: '425.00' },
        { currency: 'XLM', count: 1, volume: '40.00' },
      ],
    });
  });

  it('filters by currency (case-insensitive) and date range', async () => {
    const res = await get({
      from: '2026-11-06T00:00:00Z',
      to: '2026-11-08T00:00:00Z',
      currency: 'usdc',
    }).expect(200);
    expect(res.body.currency).toBe('USDC');
    expect(res.body.countries).toEqual([
      {
        country: 'BR',
        currency: 'USDC',
        count: 1,
        volume: '250.00',
        volumeShare: 0.8333,
      },
      {
        country: 'NG',
        currency: 'USDC',
        count: 1,
        volume: '50.00',
        volumeShare: 0.1667,
      },
    ]);
  });

  it('validates the query', async () => {
    await get({ from: 'yesterday' }).expect(400);
    await get({
      from: '2026-12-01T00:00:00Z',
      to: '2026-11-01T00:00:00Z',
    }).expect(400);
    await get({ currency: 'US DC' }).expect(400);
    await get({ country: 'NG' }).expect(400);
  });

  it('requires authentication', async () => {
    await request(app.getHttpServer())
      .get('/v1/analytics/geography')
      .expect(401);
  });
});
