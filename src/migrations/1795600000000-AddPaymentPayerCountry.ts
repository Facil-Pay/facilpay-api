import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stores the payer country resolved by IP geo lookup when a payment is
 * created, so geography analytics never need to look it up again.
 * Existing payments stay NULL and are reported as `unknown`.
 */
export class AddPaymentPayerCountry1795600000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "payerCountry" varchar(2) NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_payments_merchantId_payerCountry" ON "payments" ("merchantId", "payerCountry")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_payments_merchantId_payerCountry"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payments" DROP COLUMN IF EXISTS "payerCountry"`,
    );
  }
}
