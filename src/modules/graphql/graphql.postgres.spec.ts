import { DataSource, getMetadataArgsStorage } from 'typeorm';
import { Customer } from '../customers/customer.entity';
import { InvoiceLineItem } from '../invoices/invoice-line-item.entity';
import { Invoice } from '../invoices/invoice.entity';
import { Payment } from '../payments/payment.entity';
import { Refund } from '../payments/refund.entity';
import { Payout } from '../payouts/entities/payout.entity';
import { Product } from '../products/product.entity';
import { GraphqlDataService } from './graphql-data.service';
import { GraphqlService } from './graphql.service';

// Verifies batching and merchant scoping with real SQL in its own schema.
const databaseUrl = process.env.TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)('GraphQL queries (PostgreSQL)', () => {
  const schema = 'graphql_test';
  const mine = '00000000-0000-4000-8000-000000000001';
  const other = '00000000-0000-4000-8000-000000000002';
  const queries: string[] = [];
  let source: DataSource;
  let service: GraphqlService;

  beforeAll(async () => {
    // Some existing nullable columns declare no type, which TypeORM reads as Object.
    for (const { options } of getMetadataArgsStorage().columns) {
      if ((options.type as unknown) === Object) options.type = 'varchar';
    }
    source = await new DataSource({
      type: 'postgres',
      url: databaseUrl,
      schema,
      extra: { options: `-c search_path=${schema},public` },
      entities: [
        Payment,
        Customer,
        Invoice,
        InvoiceLineItem,
        Product,
        Refund,
        Payout,
      ],
      logging: ['query'],
      logger: {
        logQuery: (sql: string) => queries.push(sql),
        logSchemaBuild: () => undefined,
        logQueryError: () => undefined,
      } as any,
    }).initialize();
    await source.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await source.query(`CREATE SCHEMA ${schema}`);
    await source.synchronize();
    for (const merchantId of [mine, other]) {
      for (let i = 0; i < 3; i++) {
        const [customer] = await source.query(
          'INSERT INTO customers ("merchantId", email) VALUES ($1, $2) RETURNING id',
          [merchantId, `c${i}@example.com`],
        );
        for (let j = 0; j < 2; j++) {
          const [payment] = await source.query(
            `INSERT INTO payments ("merchantId", "customerId", amount, currency) VALUES ($1, $2, 10.5, 'USD') RETURNING id`,
            [merchantId, customer.id],
          );
          await source.query(
            'INSERT INTO refunds ("paymentId", amount, status) VALUES ($1, 1, $2), ($1, 2, $2)',
            [payment.id, 'COMPLETED'],
          );
        }
      }
    }
    service = new GraphqlService(new GraphqlDataService(source), {
      get: () => undefined,
    } as any);
  });
  afterAll(async () => {
    await source?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await source?.destroy();
  });
  const run = (query: string) =>
    service.run({ merchantId: mine, scopes: null }, { query });

  it('resolves payment → customer → refunds without N+1 queries', async () => {
    queries.length = 0;
    const { body } = await run(
      '{ payments { total data { amount customer { email refunds(limit: 3) { amount } } refunds { amount } } } }',
    );
    expect(body.errors).toBeUndefined();
    const page = body.data!.payments as any;
    expect(page.total).toBe(6);
    expect(page.data).toHaveLength(6);
    for (const payment of page.data) {
      expect(payment.amount).toBe('10.50');
      expect(payment.refunds).toHaveLength(2);
      expect(payment.customer.refunds).toHaveLength(3);
    }
    // Page + count, customers, and two queries for each of the two refund lists.
    expect(queries.length).toBeLessThanOrEqual(7);
  });

  it('never returns another merchant’s rows', async () => {
    const [foreign] = await source.query(
      'SELECT p.id, r.id AS refund FROM payments p JOIN refunds r ON r."paymentId" = p.id WHERE p."merchantId" = $1',
      [other],
    );
    const { body } = await run(
      `{ payment(id: "${foreign.id}") { id } refund(id: "${foreign.refund}") { id } refunds { total } customers { total } bad: payment(id: "x") { id } }`,
    );
    expect(body).toEqual({
      data: {
        payment: null,
        refund: null,
        refunds: { total: 12 },
        customers: { total: 3 },
        bad: null,
      },
    });
  });

  it('reads every remaining resource and filter', async () => {
    const { body } = await run(`{
      invoices(status: OPEN, customerEmail: "a@b.c") { data { id lineItems { id } payment { id } } }
      payouts(status: COMPLETED, currency: "USDC") { total }
      payments(status: PENDING, currency: "USD") { total }
      refunds(status: "COMPLETED") { total data { payment { id } } }
      customers(email: "C1@example.com") { total data { payments { id } } } }`);
    expect(body.errors).toBeUndefined();
    expect(body.data).toMatchObject({
      payments: { total: 6 },
      refunds: { total: 12 },
      customers: { total: 1 },
    });
  });
});
