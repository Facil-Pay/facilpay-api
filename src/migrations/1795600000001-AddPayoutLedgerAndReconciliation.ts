import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPayoutLedgerAndReconciliation1795600000001 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // Payouts use Stellar asset codes (up to 12 characters, e.g. USDC).
    await queryRunner.query(
      'ALTER TABLE "ledger_entries" DROP CONSTRAINT "CHK_ledger_entries_currency"',
    );
    await queryRunner.query(
      'ALTER TABLE "ledger_entries" ALTER COLUMN "currency" TYPE varchar(12)',
    );
    await queryRunner.query(
      `ALTER TABLE "ledger_entries" ADD CONSTRAINT "CHK_ledger_entries_currency" CHECK ("currency" ~ '^[A-Z0-9]{1,12}$')`,
    );

    // Payouts completed before they were posted to the ledger.
    await queryRunner.query(`
      INSERT INTO "ledger_entries" (
        "merchantId", "currency", "account", "amount",
        "referenceType", "referenceId", "transactionId", "createdAt"
      )
      SELECT
        p."merchantId", p."currency", line."account",
        p."amount"::numeric * line."sign",
        'PAYOUT', p."id"::text,
        md5('ledger-payout:' || p."id"::text)::uuid,
        COALESCE(p."completedAt", p."updatedAt")
      FROM "payouts" p
      CROSS JOIN (VALUES ('AVAILABLE', -1), ('PAYOUT', 1)) AS line("account", "sign")
      WHERE p."status" = 'COMPLETED' AND p."amount" <> 0
    `);

    await queryRunner.query(`
      CREATE TABLE "payout_reconciliation_mismatches" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "payoutId" uuid NOT NULL,
        "merchantId" varchar NOT NULL,
        "type" varchar(32) NOT NULL,
        "detectedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_payout_reconciliation_mismatches" PRIMARY KEY ("id"),
        CONSTRAINT "FK_payout_reconciliation_mismatches_payout" FOREIGN KEY ("payoutId")
          REFERENCES "payouts" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      'CREATE UNIQUE INDEX "UQ_payout_reconciliation_mismatches_payout_type" ON "payout_reconciliation_mismatches" ("payoutId", "type")',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "payout_reconciliation_mismatches"');

    // Payout entries did not exist before this migration and may use codes the
    // old column cannot hold. The table is append-only, so lift its trigger.
    await queryRunner.query(
      'ALTER TABLE "ledger_entries" DISABLE TRIGGER "TR_ledger_entries_append_only"',
    );
    await queryRunner.query(
      `DELETE FROM "ledger_entries" WHERE "referenceType" = 'PAYOUT'`,
    );
    await queryRunner.query(
      'ALTER TABLE "ledger_entries" ENABLE TRIGGER "TR_ledger_entries_append_only"',
    );

    await queryRunner.query(
      'ALTER TABLE "ledger_entries" DROP CONSTRAINT "CHK_ledger_entries_currency"',
    );
    await queryRunner.query(
      'ALTER TABLE "ledger_entries" ALTER COLUMN "currency" TYPE varchar(3)',
    );
    await queryRunner.query(
      `ALTER TABLE "ledger_entries" ADD CONSTRAINT "CHK_ledger_entries_currency" CHECK ("currency" ~ '^[A-Z]{3}$')`,
    );
  }
}
