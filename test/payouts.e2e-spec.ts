/**
 * E2E tests for the payouts module (/v1/payouts).
 *
 * The real PayoutsController, PayoutsService, PermissionsGuard, CSV parser and
 * validation run over HTTP. Postgres, the BullMQ queue, Horizon and webhook
 * delivery are replaced by in-memory fakes, so no external service is called.
 *
 * Covers:
 *  - Creating a payout to a third-party address and listing it
 *  - Cancelling a pending payout releases the reserved balance
 *  - Bulk CSV upload with valid and invalid rows
 *  - Payouts above the available balance or daily limit are rejected
 *  - Another merchant cannot read or cancel the payout
 */
import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { getQueueToken } from '@nestjs/bullmq';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../src/modules/auth/guards/permissions.guard';
import { Role } from '../src/modules/auth/entities/role.entity';
import { AuthService } from '../src/modules/auth/auth.service';
import { StellarService } from '../src/modules/stellar/stellar.service';
import { WebhooksService } from '../src/modules/webhooks/webhooks.service';
import { EventsService } from '../src/modules/events/events.service';
import { AuditLogsService } from '../src/modules/audit-logs/audit-logs.service';
import { UsersService } from '../src/modules/users/users.service';
import { PayoutsController } from '../src/modules/payouts/payouts.controller';
import { PAYOUTS_QUEUE, PayoutsService } from '../src/modules/payouts/payouts.service';
import { Payout, PayoutStatus } from '../src/modules/payouts/entities/payout.entity';
import { MerchantPayoutLimit } from '../src/modules/payouts/entities/merchant-payout-limit.entity';
import { fromUnits, toUnits } from '../src/modules/payouts/payout-amount.util';

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */

const MERCHANT_A = 'merchant-a';
const MERCHANT_B = 'merchant-b';
const DAILY_LIMIT = '1000';
const DESTINATION = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const OTHER_DESTINATION = `G${'A'.repeat(55)}`;

/** In-memory stand-in for the tables PayoutsService reads and writes. */
class PayoutsStore {
  payouts: Payout[] = [];
  limits: MerchantPayoutLimit[] = [];
  /** Credited payment totals keyed by `${merchantId}:${currency}`. */
  credits = new Map<string, string>();

  reset() {
    this.payouts = [];
    this.limits = [];
    this.credits.clear();
  }

  credit(merchantId: string, currency: string, amount: string) {
    this.credits.set(`${merchantId}:${currency}`, amount);
  }

  private table(entity: unknown): any[] {
    if (entity === Payout) return this.payouts;
    if (entity === MerchantPayoutLimit) return this.limits;
    throw new Error(`Unexpected entity ${String(entity)}`);
  }

  private matches(row: any, where: any): boolean {
    return Object.entries(where ?? {}).every(([key, value]) => row[key] === value);
  }

  private persist(row: any): any {
    row.id ??= randomUUID();
    row.createdAt ??= new Date();
    row.updatedAt = new Date();
    if (!this.payouts.includes(row)) this.payouts.push(row);
    return row;
  }

  /** EntityManager used inside dataSource.transaction(). */
  readonly manager = {
    query: async (sql: string, params: any[] = []) => {
      if (sql.includes('pg_advisory_xact_lock')) return [];
      const [merchantId, currency] = params;
      if (sql.includes('FROM "payments"')) {
        return [{ total: this.credits.get(`${merchantId}:${currency}`) ?? '0' }];
      }
      if (sql.includes('FROM "settlements"')) return [{ total: '0' }];
      if (sql.includes('FROM "payouts"')) {
        const statuses: PayoutStatus[] = params[2];
        const since: Date | undefined = params[3];
        const total = this.payouts
          .filter(
            (p) =>
              p.merchantId === merchantId &&
              p.currency === currency &&
              statuses.includes(p.status) &&
              (!since || p.createdAt >= since),
          )
          .reduce((sum, p) => sum + toUnits(p.amount), 0n);
        return [{ total: fromUnits(total) }];
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
    findOne: async (entity: unknown, { where }: any) =>
      this.table(entity).find((row) => this.matches(row, where)) ?? null,
    create: (entity: any, data: any) => Object.assign(new entity(), data),
    save: async (value: any) =>
      Array.isArray(value) ? value.map((row) => this.persist(row)) : this.persist(value),
  };

  /** Repository<Payout> used outside transactions. */
  readonly payoutRepo = {
    findAndCount: async ({ where, skip = 0, take = 20 }: any) => {
      const rows = this.payouts
        .filter((row) => this.matches(row, where))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return [rows.slice(skip, skip + take), rows.length];
    },
    findOne: async ({ where }: any) =>
      this.payouts.find((row) => this.matches(row, where)) ?? null,
    findOneByOrFail: async (where: any) => {
      const row = this.payouts.find((p) => this.matches(p, where));
      if (!row) throw new Error('not found');
      return row;
    },
    update: async (where: any, value: any) => {
      const found = this.payouts.filter((row) => this.matches(row, where));
      found.forEach((row) => Object.assign(row, value));
      return { affected: found.length };
    },
    save: async (value: any) => this.persist(value),
  };

  readonly limitRepo = {
    delete: async (where: any) => {
      this.limits = this.limits.filter((row) => !this.matches(row, where));
    },
    upsert: async (value: any) => {
      this.limits = this.limits.filter(
        (row) => !(row.merchantId === value.merchantId && row.currency === value.currency),
      );
      this.limits.push(Object.assign(new MerchantPayoutLimit(), value));
    },
  };
}

describe('Payouts (e2e)', () => {
  let app: INestApplication<App>;
  const store = new PayoutsStore();
  const queue = {
    add: jest.fn().mockResolvedValue(undefined),
    addBulk: jest.fn().mockResolvedValue(undefined),
    getJob: jest.fn().mockResolvedValue(null),
  };
  const stellarService = {
    validatePayoutRecipient: jest.fn().mockResolvedValue(undefined),
    sendPayout: jest.fn(),
  };
  const webhooksService = {
    dispatchEventToMerchant: jest.fn().mockResolvedValue(undefined),
  };
  const eventsService = { emit: jest.fn() };

  const stepUp = (merchantId: string) => `step-up:${merchantId}`;
  const http = () => request(app.getHttpServer());
  const asMerchant = (merchantId: string) => `Bearer ${merchantId}`;

  function createPayout(merchantId: string, body: Record<string, unknown>) {
    return http()
      .post('/v1/payouts')
      .set('Authorization', asMerchant(merchantId))
      .set('X-Step-Up-Token', stepUp(merchantId))
      .send({ destination: DESTINATION, currency: 'USDC', ...body });
  }

  async function balance(merchantId: string, currency = 'USDC') {
    const res = await http()
      .get('/v1/payouts/balance')
      .query({ currency })
      .set('Authorization', asMerchant(merchantId))
      .expect(200);
    return res.body;
  }

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      controllers: [PayoutsController],
      providers: [
        PayoutsService,
        PermissionsGuard,
        { provide: getRepositoryToken(Payout), useValue: store.payoutRepo },
        { provide: getRepositoryToken(MerchantPayoutLimit), useValue: store.limitRepo },
        {
          provide: getRepositoryToken(Role),
          useValue: {
            findOne: async () => ({ id: 'role-payouts', permissions: ['payouts:create'] }),
          },
        },
        { provide: getQueueToken(PAYOUTS_QUEUE), useValue: queue },
        {
          provide: DataSource,
          useValue: {
            manager: store.manager,
            transaction: async (callback: (manager: any) => Promise<unknown>) =>
              callback(store.manager),
          },
        },
        {
          provide: AuthService,
          useValue: {
            validateStepUpToken: (token: string, userId: string) => {
              if (token !== stepUp(userId)) {
                throw new UnauthorizedException('A valid step-up token is required');
              }
            },
          },
        },
        { provide: StellarService, useValue: stellarService },
        { provide: WebhooksService, useValue: webhooksService },
        { provide: EventsService, useValue: eventsService },
        { provide: AuditLogsService, useValue: { record: jest.fn().mockResolvedValue(undefined) } },
        { provide: UsersService, useValue: { assertMerchantActive: jest.fn().mockResolvedValue(undefined) } },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string, fallback?: unknown) =>
              key === 'PAYOUT_DAILY_LIMIT' ? DAILY_LIMIT : fallback,
          },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: any) => {
          const req = context.switchToHttp().getRequest();
          const id = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
          if (!id) throw new UnauthorizedException();
          req.user = { id, roleId: 'role-payouts' };
          return true;
        },
      })
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    store.reset();
    jest.clearAllMocks();
    store.credit(MERCHANT_A, 'USDC', '500');
    store.credit(MERCHANT_B, 'USDC', '500');
  });

  describe('create and list', () => {
    it('creates a payout to a third-party address and lists it', async () => {
      const created = await createPayout(MERCHANT_A, {
        amount: '125.50',
        memo: 'INV-2026-0042',
        reference: 'supplier-invoice-0042',
      }).expect(201);

      expect(created.body).toMatchObject({
        merchantId: MERCHANT_A,
        destination: DESTINATION,
        amount: '125.5000000',
        currency: 'USDC',
        memo: 'INV-2026-0042',
        reference: 'supplier-invoice-0042',
        status: PayoutStatus.PENDING,
      });
      expect(stellarService.validatePayoutRecipient).toHaveBeenCalledWith(
        DESTINATION,
        'USDC',
        'INV-2026-0042',
      );
      expect(queue.add).toHaveBeenCalledWith(
        'process',
        { payoutId: created.body.id },
        expect.objectContaining({ jobId: created.body.id, attempts: 1 }),
      );
      expect(webhooksService.dispatchEventToMerchant).toHaveBeenCalledWith(
        MERCHANT_A,
        'payout.created',
        expect.objectContaining({ payoutId: created.body.id, status: PayoutStatus.PENDING }),
      );
      // Nothing is sent on-chain until the queue worker picks the job up.
      expect(stellarService.sendPayout).not.toHaveBeenCalled();

      const list = await http()
        .get('/v1/payouts')
        .set('Authorization', asMerchant(MERCHANT_A))
        .expect(200);
      expect(list.body).toMatchObject({ total: 1, page: 1, limit: 20 });
      expect(list.body.data.map((p: Payout) => p.id)).toEqual([created.body.id]);

      const one = await http()
        .get(`/v1/payouts/${created.body.id}`)
        .set('Authorization', asMerchant(MERCHANT_A))
        .expect(200);
      expect(one.body.reference).toBe('supplier-invoice-0042');

      expect(await balance(MERCHANT_A)).toMatchObject({
        available: '374.5000000',
        paidOut: '125.5000000',
      });
    });

    it('requires a valid step-up token', async () => {
      await http()
        .post('/v1/payouts')
        .set('Authorization', asMerchant(MERCHANT_A))
        .send({ destination: DESTINATION, amount: '10', currency: 'USDC', reference: 'no-token' })
        .expect(401);
      expect(store.payouts).toHaveLength(0);
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('rejects a reused reference with 409', async () => {
      await createPayout(MERCHANT_A, { amount: '10', reference: 'dup' }).expect(201);
      await createPayout(MERCHANT_A, { amount: '10', reference: 'dup' }).expect(409);
      expect(store.payouts).toHaveLength(1);
    });
  });

  describe('cancel', () => {
    it('cancels a pending payout and releases its balance', async () => {
      const created = await createPayout(MERCHANT_A, {
        amount: '200',
        reference: 'to-cancel',
      }).expect(201);
      expect((await balance(MERCHANT_A)).available).toBe('300.0000000');

      const cancelled = await http()
        .post(`/v1/payouts/${created.body.id}/cancel`)
        .set('Authorization', asMerchant(MERCHANT_A))
        .expect(200);
      expect(cancelled.body.status).toBe(PayoutStatus.CANCELLED);
      expect(queue.getJob).toHaveBeenCalledWith(created.body.id);
      expect(webhooksService.dispatchEventToMerchant).toHaveBeenCalledWith(
        MERCHANT_A,
        'payout.cancelled',
        expect.objectContaining({ payoutId: created.body.id, status: PayoutStatus.CANCELLED }),
      );

      expect(await balance(MERCHANT_A)).toMatchObject({
        available: '500.0000000',
        paidOut: '0.0000000',
      });

      // The released amount can be paid out again.
      await createPayout(MERCHANT_A, { amount: '500', reference: 'after-cancel' }).expect(201);
    });

    it('refuses to cancel a payout that was already submitted', async () => {
      const created = await createPayout(MERCHANT_A, {
        amount: '50',
        reference: 'submitted',
      }).expect(201);
      store.payouts[0].status = PayoutStatus.SUBMITTED;

      await http()
        .post(`/v1/payouts/${created.body.id}/cancel`)
        .set('Authorization', asMerchant(MERCHANT_A))
        .expect(409);
      expect(store.payouts[0].status).toBe(PayoutStatus.SUBMITTED);
      expect((await balance(MERCHANT_A)).available).toBe('450.0000000');
    });
  });

  describe('bulk CSV upload', () => {
    const header = 'destination,amount,currency,reference,memo\n';

    function upload(merchantId: string, csv: string) {
      return http()
        .post('/v1/payouts/bulk')
        .set('Authorization', asMerchant(merchantId))
        .set('X-Step-Up-Token', stepUp(merchantId))
        .attach('file', Buffer.from(csv, 'utf8'), 'payouts.csv');
    }

    it('creates one payout per valid row in a single batch', async () => {
      const csv =
        header +
        `${DESTINATION},100,USDC,bulk-1,first\n` +
        `${OTHER_DESTINATION},50.25,usdc,bulk-2,"memo, with comma"\n`;

      const res = await upload(MERCHANT_A, csv).expect(201);

      expect(res.body.batchId).toEqual(expect.any(String));
      expect(res.body.rows).toEqual([
        { row: 2, payoutId: expect.any(String), reference: 'bulk-1', status: PayoutStatus.PENDING },
        { row: 3, payoutId: expect.any(String), reference: 'bulk-2', status: PayoutStatus.PENDING },
      ]);
      expect(store.payouts).toHaveLength(2);
      expect(store.payouts.every((p) => p.batchId === res.body.batchId)).toBe(true);
      expect(store.payouts[1]).toMatchObject({ currency: 'USDC', memo: 'memo, with comma' });
      expect(queue.addBulk).toHaveBeenCalledWith(
        res.body.rows.map((row: { payoutId: string }) =>
          expect.objectContaining({
            data: { payoutId: row.payoutId },
            opts: expect.objectContaining({ jobId: row.payoutId, attempts: 1 }),
          }),
        ),
      );
      expect((await balance(MERCHANT_A)).available).toBe('349.7500000');
    });

    it('rejects the whole file when any row is invalid', async () => {
      const csv =
        header +
        `${DESTINATION},100,USDC,bulk-ok,\n` +
        `not-a-stellar-address,10,USDC,bulk-bad,\n`;

      const res = await upload(MERCHANT_A, csv).expect(400);
      expect(res.body.message).toBe('Invalid CSV row 3');
      expect(store.payouts).toHaveLength(0);
      expect(queue.addBulk).not.toHaveBeenCalled();
    });

    it('rejects a row with a negative amount', async () => {
      const csv = header + `${DESTINATION},-5,USDC,bulk-neg,\n`;
      await upload(MERCHANT_A, csv).expect(400);
      expect(store.payouts).toHaveLength(0);
    });

    it('rejects duplicate references within the file', async () => {
      const csv =
        header + `${DESTINATION},1,USDC,same,\n` + `${DESTINATION},2,USDC,same,\n`;
      const res = await upload(MERCHANT_A, csv).expect(400);
      expect(res.body.message).toBe('Duplicate references in CSV');
      expect(store.payouts).toHaveLength(0);
    });

    it('rejects a batch whose total exceeds the available balance', async () => {
      const csv =
        header + `${DESTINATION},300,USDC,big-1,\n` + `${DESTINATION},300,USDC,big-2,\n`;
      const res = await upload(MERCHANT_A, csv).expect(400);
      expect(res.body.message).toContain('Batch exceeds available balance or daily limit');
      expect(store.payouts).toHaveLength(0);
      expect(queue.addBulk).not.toHaveBeenCalled();
    });

    it('requires a file', async () => {
      await http()
        .post('/v1/payouts/bulk')
        .set('Authorization', asMerchant(MERCHANT_A))
        .set('X-Step-Up-Token', stepUp(MERCHANT_A))
        .expect(400);
    });
  });

  describe('balance and limits', () => {
    it('rejects a payout above the available balance', async () => {
      const res = await createPayout(MERCHANT_A, {
        amount: '500.0000001',
        reference: 'too-much',
      }).expect(400);
      expect(res.body.message).toContain('Insufficient available balance');
      expect(store.payouts).toHaveLength(0);
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('counts pending payouts against the balance', async () => {
      await createPayout(MERCHANT_A, { amount: '400', reference: 'first' }).expect(201);
      const res = await createPayout(MERCHANT_A, {
        amount: '101',
        reference: 'second',
      }).expect(400);
      expect(res.body.message).toContain('Insufficient available balance');
    });

    it('rejects a payout above the daily limit', async () => {
      store.credit(MERCHANT_A, 'USDC', '5000');
      await createPayout(MERCHANT_A, { amount: '900', reference: 'limit-1' }).expect(201);
      const res = await createPayout(MERCHANT_A, {
        amount: '100.0000001',
        reference: 'limit-2',
      }).expect(400);
      expect(res.body.message).toBe(
        `Daily payout limit of ${DAILY_LIMIT} USDC would be exceeded`,
      );
      expect(store.payouts).toHaveLength(1);
    });

    it('applies a per-merchant limit override', async () => {
      store.credit(MERCHANT_A, 'USDC', '5000');
      store.limits.push(
        Object.assign(new MerchantPayoutLimit(), {
          merchantId: MERCHANT_A,
          currency: 'USDC',
          dailyLimit: '50.0000000',
        }),
      );
      const res = await createPayout(MERCHANT_A, {
        amount: '60',
        reference: 'over-override',
      }).expect(400);
      expect(res.body.message).toContain('Daily payout limit of 50.0000000 USDC');
    });
  });

  describe('merchant isolation', () => {
    it('does not let another merchant read or cancel a payout', async () => {
      const created = await createPayout(MERCHANT_A, {
        amount: '25',
        reference: 'private',
      }).expect(201);

      await http()
        .get(`/v1/payouts/${created.body.id}`)
        .set('Authorization', asMerchant(MERCHANT_B))
        .expect(404);

      await http()
        .post(`/v1/payouts/${created.body.id}/cancel`)
        .set('Authorization', asMerchant(MERCHANT_B))
        .expect(404);

      const list = await http()
        .get('/v1/payouts')
        .set('Authorization', asMerchant(MERCHANT_B))
        .expect(200);
      expect(list.body).toMatchObject({ data: [], total: 0 });

      expect(store.payouts[0].status).toBe(PayoutStatus.PENDING);
      expect(queue.getJob).not.toHaveBeenCalled();
      expect((await balance(MERCHANT_B)).available).toBe('500.0000000');
    });

    it('does not accept one merchant step-up token for another', async () => {
      await http()
        .post('/v1/payouts')
        .set('Authorization', asMerchant(MERCHANT_B))
        .set('X-Step-Up-Token', stepUp(MERCHANT_A))
        .send({ destination: DESTINATION, amount: '10', currency: 'USDC', reference: 'stolen' })
        .expect(401);
      expect(store.payouts).toHaveLength(0);
    });
  });
});
