import { DataSource, getMetadataArgsStorage } from 'typeorm';
import { AddWebhookPayloadStyle1795600000000 } from '../../migrations/1795600000000-AddWebhookPayloadStyle';
import { AddPayoutLedgerAndReconciliation1795600000001 } from '../../migrations/1795600000001-AddPayoutLedgerAndReconciliation';
import { LedgerEntry } from '../ledger/ledger-entry.entity';
import { InAppNotification } from '../notifications/in-app-notification.entity';
import { User } from '../users/user.entity';
import { PayoutReconciliationMismatch } from './entities/payout-reconciliation-mismatch.entity';
import { Payout } from './entities/payout.entity';
import { PayoutReconciliationService } from './payout-reconciliation.service';
import { PayoutsService } from './payouts.service';

// Runs the migrations and the report against real PostgreSQL in its own schema.
const databaseUrl = process.env.TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)(
  'Payout reconciliation (PostgreSQL)',
  () => {
    const schema = 'payout_reconciliation_test';
    const merchantId = '00000000-0000-4000-8000-000000000001';
    const destination = `G${'A'.repeat(55)}`;
    const migrations = [
      new AddWebhookPayloadStyle1795600000000(),
      new AddPayoutLedgerAndReconciliation1795600000001(),
    ];
    const lookup = { findMany: jest.fn() };
    let source: DataSource;
    let service: PayoutReconciliationService;

    const addPayout = async (
      reference: string,
      status: string,
      hash: string | null,
    ) => {
      const [row] = await source.query(
        `INSERT INTO payouts ("merchantId", destination, amount, currency, reference, status, "transactionHash", "completedAt")
       VALUES ($1, $2, 5, 'USDC', $3, $4, $5, '2026-01-02') RETURNING id`,
        [merchantId, destination, reference, status, hash],
      );
      return row.id as string;
    };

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
          Payout,
          LedgerEntry,
          PayoutReconciliationMismatch,
          InAppNotification,
          User,
        ],
      }).initialize();
      await source.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await source.query(`CREATE SCHEMA ${schema}`);
      await source.synchronize();
      // Put back what existed before these migrations.
      await source.query('DROP TABLE payout_reconciliation_mismatches');
      await source.query('CREATE TABLE webhook_endpoints (id uuid)');
      await source.query(
        'ALTER TABLE ledger_entries ALTER COLUMN currency TYPE varchar(3)',
      );
      await source.query(
        `ALTER TABLE ledger_entries ADD CONSTRAINT "CHK_ledger_entries_currency" CHECK (currency ~ '^[A-Z]{3}$')`,
      );
      await source.query(`CREATE FUNCTION prevent_ledger_entry_mutation() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'ledger_entries is append-only'; END; $$`);
      await source.query(`CREATE TRIGGER "TR_ledger_entries_append_only" BEFORE UPDATE OR DELETE ON ledger_entries
      FOR EACH ROW EXECUTE FUNCTION prevent_ledger_entry_mutation()`);
      await source.query(
        `INSERT INTO users (email, password, roles) VALUES ('admin@example.com', 'x', '{ADMIN}'), ('user@example.com', 'x', '{USER}')`,
      );
      service = new PayoutReconciliationService(
        source.getRepository(Payout),
        source,
        lookup as any,
      );
    });
    afterAll(async () => {
      await source?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await source?.destroy();
    });

    it('backfills completed payouts and reverts cleanly', async () => {
      await addPayout('ok', 'COMPLETED', 'ok');
      await addPayout('pending', 'PENDING', null);
      const runner = source.createQueryRunner();
      for (const migration of migrations) await migration.up(runner);
      expect(
        await source.query(
          'SELECT account, amount, currency FROM ledger_entries ORDER BY account',
        ),
      ).toEqual([
        { account: 'AVAILABLE', amount: '-5.00000000', currency: 'USDC' },
        { account: 'PAYOUT', amount: '5.00000000', currency: 'USDC' },
      ]);
      for (const migration of [...migrations].reverse())
        await migration.down(runner);
      expect(await source.query('SELECT 1 FROM ledger_entries')).toHaveLength(
        0,
      );
      for (const migration of migrations) await migration.up(runner);
      await runner.release();
      await expect(source.query('DELETE FROM ledger_entries')).rejects.toThrow(
        'append-only',
      );
    });

    it('flags mismatches, notifies administrators once and clears resolved problems', async () => {
      await addPayout('no-ledger', 'COMPLETED', 'short');
      const ok = {
        status: 'success',
        transfers: [{ destination, assetCode: 'USDC', amount: '5.0000000' }],
      };
      const short = {
        status: 'success',
        transfers: [{ destination, assetCode: 'USDC', amount: '4.0000000' }],
      };
      lookup.findMany.mockResolvedValue(
        new Map([
          ['ok', ok],
          ['short', short],
        ]),
      );
      const query = { from: '2020-01-01', to: '2100-01-01' };

      const report = await service.getReport(merchantId, query);
      const byReference = Object.fromEntries(
        report.data.map((row) => [row.reference, row]),
      );
      expect(byReference.ok).toMatchObject({
        reconciled: true,
        mismatches: [],
        onChainAmount: '5.0000000',
      });
      expect(byReference.pending).toMatchObject({
        reconciled: false,
        mismatches: [],
        onChainStatus: 'not_submitted',
      });
      expect(byReference['no-ledger'].mismatches).toEqual([
        'missing_ledger_entry',
        'wrong_amount',
      ]);

      await Promise.all([
        service.getReport(merchantId, query),
        service.getReport(merchantId, query),
      ]);
      expect(await source.getRepository(InAppNotification).count()).toBe(1);
      expect((await service.getReport('someone-else', query)).total).toBe(0);

      lookup.findMany.mockResolvedValue(
        new Map([
          ['ok', ok],
          ['short', ok],
        ]),
      );
      await service.getReport(merchantId, query);
      expect(
        await source.getRepository(PayoutReconciliationMismatch).find(),
      ).toMatchObject([{ type: 'missing_ledger_entry' }]);
    });

    it('streams flat export rows', async () => {
      const rows: Record<string, unknown>[] = [];
      for await (const batch of service.streamExportRows(merchantId, {}, 2))
        rows.push(...batch);
      expect(rows).toHaveLength(3);
      expect(rows[2]).toMatchObject({
        reference: 'no-ledger',
        mismatches: 'missing_ledger_entry',
        ledgerAmount: null,
      });
    });

    it('posts a processed payout to the ledger', async () => {
      const id = await addPayout('live', 'PENDING', null);
      const payouts = Object.assign(Object.create(PayoutsService.prototype), {
        payoutRepo: source.getRepository(Payout),
        dataSource: source,
        dispatchEvent: jest.fn(),
        usersService: { assertMerchantActive: jest.fn() },
        logger: { error: jest.fn(), warn: jest.fn() },
        stellarService: {
          sendPayout: jest.fn().mockResolvedValue({ hash: 'live' }),
        },
      }) as PayoutsService;
      expect(await payouts.process(id)).toMatchObject({
        status: 'COMPLETED',
        transactionHash: 'live',
      });
      expect(
        await source.getRepository(LedgerEntry).countBy({ referenceId: id }),
      ).toBe(2);
    });
  },
);
