import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { RiskReviewsController } from '../src/modules/admin/risk-reviews/risk-reviews.controller';
import { RiskReviewsService } from '../src/modules/admin/risk-reviews/risk-reviews.service';
import { MerchantRiskReview } from '../src/modules/admin/risk-reviews/merchant-risk-review.entity';
import { AuditLogsService } from '../src/modules/audit-logs/audit-logs.service';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';

const SPIKY = '11111111-1111-4111-8111-111111111111';
const REFUNDY = '22222222-2222-4222-8222-222222222222';
const HEALTHY = '33333333-3333-4333-8333-333333333333';

/** Minimal in-memory stand-in for the risk review repository. */
function createReviewStore() {
  const rows: MerchantRiskReview[] = [];
  const matches = (row: any, where: Record<string, any> = {}) =>
    Object.entries(where).every(([key, expected]) => {
      if (expected && typeof expected === 'object' && expected.type === 'in')
        return expected.value.includes(row[key]);
      return row[key] === expected;
    });
  const clone = (row: MerchantRiskReview) =>
    Object.assign(new MerchantRiskReview(), structuredClone(row));

  const repo: any = {
    rows,
    findOne: async ({ where }: any) => {
      const row = rows.find((r) => matches(r, where));
      return row ? clone(row) : null;
    },
    findAndCount: async ({ where, skip = 0, take = 25 }: any) => {
      const found = rows
        .filter((r) => matches(r, where))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      return [found.slice(skip, skip + take).map(clone), found.length];
    },
    create: (value: Partial<MerchantRiskReview>) =>
      Object.assign(new MerchantRiskReview(), value),
    save: async (value: MerchantRiskReview) => {
      const now = new Date();
      const existing = value.id
        ? rows.find((r) => r.id === value.id)
        : undefined;
      if (existing) {
        Object.assign(existing, value, { updatedAt: now });
        return clone(existing);
      }
      if (
        rows.some(
          (r) =>
            r.merchantId === value.merchantId &&
            r.rule === value.rule &&
            r.status !== 'RESOLVED',
        )
      ) {
        throw Object.assign(new Error('duplicate key'), { code: '23505' });
      }
      const created = Object.assign(new MerchantRiskReview(), value, {
        id: randomUUID(),
        createdAt: new Date(now.getTime() + rows.length),
        updatedAt: now,
      });
      rows.push(created);
      return clone(created);
    },
    createQueryBuilder: () => {
      const state: { params: Record<string, any>; set?: Record<string, any> } =
        { params: {} };
      const builder: any = {
        update: () => builder,
        set: (values: Record<string, any>) => {
          state.set = values;
          return builder;
        },
        where: (_sql: string, params?: object) => {
          Object.assign(state.params, params);
          return builder;
        },
        andWhere: (_sql: string, params?: object) => {
          Object.assign(state.params, params);
          return builder;
        },
        execute: async () => {
          const row = rows.find((r) => r.id === state.params.id);
          if (!row) return { affected: 0 };
          row.metrics = state.set!.metrics;
          row.lastTriggeredAt = state.set!.lastTriggeredAt;
          row.triggerCount += 1;
          return { affected: 1 };
        },
        getCount: async () =>
          rows.filter(
            (r) =>
              r.merchantId === state.params.merchantId &&
              r.rule === state.params.rule &&
              r.status === state.params.status &&
              r.resolvedAt !== null &&
              r.resolvedAt > state.params.cooldownStart,
          ).length,
      };
      return builder;
    },
  };
  repo.manager = {
    transaction: async (cb: (manager: unknown) => unknown) =>
      cb({ getRepository: () => repo }),
  };
  return repo;
}

/** Activity per merchant for the three aggregate queries. */
const fakeDataSource = {
  query: jest.fn(async (sql: string, params: unknown[]) => {
    const merchantFilter = sql.includes('"merchantId" = $6')
      ? params[5]
      : sql.includes('"merchantId" = $3')
        ? params[2]
        : undefined;
    const keep = (row: { merchantId: string }) =>
      !merchantFilter || row.merchantId === merchantFilter;
    if (sql.includes('FROM "payments" p') && sql.includes('"windowVolume"')) {
      return [
        {
          merchantId: SPIKY,
          currency: 'USDC',
          capturedCount: 30,
          failedCount: 1,
          windowVolume: '9000',
          baselineVolume: '4000',
        },
        {
          merchantId: REFUNDY,
          currency: 'USDC',
          capturedCount: 40,
          failedCount: 0,
          windowVolume: '400',
          baselineVolume: '1600',
        },
        {
          merchantId: HEALTHY,
          currency: 'USDC',
          capturedCount: 40,
          failedCount: 1,
          windowVolume: '400',
          baselineVolume: '1600',
        },
      ].filter(keep);
    }
    if (sql.includes('FROM "refunds" r'))
      return [
        { merchantId: REFUNDY, count: 8 },
        { merchantId: HEALTHY, count: 1 },
      ].filter(keep);
    if (sql.includes('FROM "disputes" d')) return [];
    throw new Error(`unexpected query: ${sql}`);
  }),
};

describe('Admin risk reviews (e2e)', () => {
  let app: INestApplication;
  const auditLogs: any[] = [];
  const store = createReviewStore();

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [RiskReviewsController],
      providers: [
        RiskReviewsService,
        { provide: getRepositoryToken(MerchantRiskReview), useValue: store },
        { provide: DataSource, useValue: fakeDataSource },
        {
          provide: ConfigService,
          useValue: {
            get: (name: string) =>
              name === 'RISK_REVIEW_REFUND_RATE_THRESHOLD' ? '0.15' : undefined,
          },
        },
        {
          provide: AuditLogsService,
          useValue: {
            record: async (entry: any) => {
              auditLogs.push(entry);
              return entry;
            },
          },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: any) => {
          const req = context.switchToHttp().getRequest();
          if (req.headers.authorization === 'Bearer admin')
            req.user = { id: 'admin-1', roles: ['ADMIN'] };
          else if (req.headers.authorization === 'Bearer merchant')
            req.user = { id: SPIKY, roles: ['USER'] };
          else throw new UnauthorizedException();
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

  const admin = () => ({ Authorization: 'Bearer admin' });

  it('is restricted to platform admins', async () => {
    await request(app.getHttpServer())
      .get('/v1/admin/risk-reviews')
      .expect(401);
    await request(app.getHttpServer())
      .get('/v1/admin/risk-reviews')
      .set('Authorization', 'Bearer merchant')
      .expect(403);
    await request(app.getHttpServer())
      .post(`/v1/admin/risk-reviews/evaluate`)
      .set('Authorization', 'Bearer merchant')
      .expect(403);
  });

  it('exposes the configured thresholds', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/admin/risk-reviews/thresholds')
      .set(admin())
      .expect(200);
    expect(res.body).toMatchObject({
      refundRate: 0.15,
      volumeSpikeMultiplier: 3,
      windowDays: 7,
    });
  });

  it('flags risky merchants into the queue with the metrics that triggered them', async () => {
    const run = await request(app.getHttpServer())
      .post('/v1/admin/risk-reviews/evaluate')
      .set(admin())
      .expect(200);
    expect(run.body).toMatchObject({
      evaluatedMerchants: 3,
      flagsRaised: 2,
      reviewsCreated: 2,
    });
    expect(auditLogs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'admin.risk_review.evaluation_run',
          actorId: 'admin-1',
        }),
      ]),
    );

    // Re-running updates the same reviews instead of duplicating them.
    const rerun = await request(app.getHttpServer())
      .post('/v1/admin/risk-reviews/evaluate')
      .set(admin())
      .expect(200);
    expect(rerun.body).toMatchObject({ reviewsCreated: 0, reviewsUpdated: 2 });

    const queue = await request(app.getHttpServer())
      .get('/v1/admin/risk-reviews')
      .set(admin())
      .expect(200);
    expect(queue.body.total).toBe(2);
    const byRule = Object.fromEntries(
      queue.body.data.map((r: any) => [r.rule, r]),
    );
    expect(byRule.VOLUME_SPIKE).toMatchObject({
      merchantId: SPIKY,
      status: 'OPEN',
      triggerCount: 2,
      metrics: {
        observed: 9,
        threshold: 3,
        currency: 'USDC',
        windowVolume: '9000.00',
        baselineAverageVolume: '1000.00',
      },
    });
    expect(byRule.HIGH_REFUND_RATE).toMatchObject({
      merchantId: REFUNDY,
      metrics: {
        observed: 0.2,
        threshold: 0.15,
        refundedPayments: 8,
        capturedPayments: 40,
      },
    });
    expect(byRule.VOLUME_SPIKE.links.metrics).toBe(
      `/v1/admin/risk-reviews/${byRule.VOLUME_SPIKE.id}/metrics`,
    );

    const filtered = await request(app.getHttpServer())
      .get('/v1/admin/risk-reviews')
      .query({ rule: 'HIGH_REFUND_RATE' })
      .set(admin())
      .expect(200);
    expect(filtered.body.data.map((r: any) => r.merchantId)).toEqual([REFUNDY]);

    await request(app.getHttpServer())
      .get('/v1/admin/risk-reviews')
      .query({ status: 'BOGUS' })
      .set(admin())
      .expect(400);
  });

  it('links each review to its metrics', async () => {
    const queue = await request(app.getHttpServer())
      .get('/v1/admin/risk-reviews')
      .query({ rule: 'VOLUME_SPIKE' })
      .set(admin());
    const review = queue.body.data[0];

    const detail = await request(app.getHttpServer())
      .get(review.links.self)
      .set(admin())
      .expect(200);
    expect(detail.body.id).toBe(review.id);

    const metrics = await request(app.getHttpServer())
      .get(review.links.metrics)
      .set(admin())
      .expect(200);
    expect(metrics.body).toMatchObject({
      reviewId: review.id,
      merchantId: SPIKY,
      rule: 'VOLUME_SPIKE',
      triggered: { observed: 9 },
      current: { observed: 9 },
      currentActivity: {
        capturedPayments: 30,
        volumes: [
          {
            currency: 'USDC',
            windowVolume: '9000.00',
            baselineVolume: '4000.00',
          },
        ],
      },
    });

    await request(app.getHttpServer())
      .get('/v1/admin/risk-reviews/not-a-uuid')
      .set(admin())
      .expect(400);
    await request(app.getHttpServer())
      .get(`/v1/admin/risk-reviews/${randomUUID()}`)
      .set(admin())
      .expect(404);
  });

  it('escalates and resolves reviews, audit-logging each action', async () => {
    const queue = await request(app.getHttpServer())
      .get('/v1/admin/risk-reviews')
      .query({ rule: 'HIGH_REFUND_RATE' })
      .set(admin());
    const review = queue.body.data[0];

    await request(app.getHttpServer())
      .post(review.links.escalate)
      .set(admin())
      .send({})
      .expect(400);
    await request(app.getHttpServer())
      .post(review.links.escalate)
      .set(admin())
      .send({ note: '   ' })
      .expect(400);

    const escalated = await request(app.getHttpServer())
      .post(review.links.escalate)
      .set(admin())
      .send({
        note: 'Refund pattern matches known abuse; sending to compliance',
      })
      .expect(200);
    expect(escalated.body).toMatchObject({
      status: 'ESCALATED',
      escalatedBy: 'admin-1',
    });
    await request(app.getHttpServer())
      .post(review.links.escalate)
      .set(admin())
      .send({ note: 'again' })
      .expect(409);

    // Escalated reviews stay in the active queue.
    const active = await request(app.getHttpServer())
      .get('/v1/admin/risk-reviews')
      .set(admin());
    expect(active.body.data.find((r: any) => r.id === review.id).status).toBe(
      'ESCALATED',
    );

    const resolved = await request(app.getHttpServer())
      .post(review.links.resolve)
      .set(admin())
      .send({ note: 'Merchant offboarded refunds to a new flow' })
      .expect(200);
    expect(resolved.body).toMatchObject({
      status: 'RESOLVED',
      resolvedBy: 'admin-1',
      resolutionNote: 'Merchant offboarded refunds to a new flow',
    });
    await request(app.getHttpServer())
      .post(review.links.resolve)
      .set(admin())
      .send({ note: 'twice' })
      .expect(409);

    const actions = auditLogs.filter(
      (entry) => entry.resourceId === review.id && entry.actorType === 'user',
    );
    expect(actions.map((entry) => entry.action)).toEqual([
      'admin.risk_review.escalated',
      'admin.risk_review.resolved',
    ]);
    expect(actions[1]).toMatchObject({
      actorId: 'admin-1',
      resourceType: 'merchant_risk_review',
      metadata: {
        merchantId: REFUNDY,
        rule: 'HIGH_REFUND_RATE',
        previousStatus: 'ESCALATED',
        status: 'RESOLVED',
      },
    });

    // Resolved reviews leave the queue and are not re-flagged within the window.
    const after = await request(app.getHttpServer())
      .get('/v1/admin/risk-reviews')
      .set(admin());
    expect(after.body.data.map((r: any) => r.id)).not.toContain(review.id);
    const run = await request(app.getHttpServer())
      .post('/v1/admin/risk-reviews/evaluate')
      .query({ merchantId: REFUNDY })
      .set(admin())
      .expect(200);
    expect(run.body).toMatchObject({
      evaluatedMerchants: 1,
      reviewsCreated: 0,
      skippedRecentlyResolved: 1,
    });

    const history = await request(app.getHttpServer())
      .get('/v1/admin/risk-reviews')
      .query({ status: 'RESOLVED' })
      .set(admin());
    expect(history.body.data.map((r: any) => r.id)).toEqual([review.id]);
  });
});
