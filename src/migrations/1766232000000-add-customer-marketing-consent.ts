import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddCustomerMarketingConsent1766232000000 implements MigrationInterface {
  name = 'AddCustomerMarketingConsent1766232000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "marketingConsent" jsonb NOT NULL DEFAULT '{"status":"unknown","source":null,"updatedAt":null}'`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "customer_marketing_consent_history" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "customerId" uuid NOT NULL,
        "merchantId" uuid NOT NULL,
        "status" character varying(16) NOT NULL,
        "source" character varying(120),
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_customer_marketing_consent_history_id" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_consent_history_customerId" ON "customer_marketing_consent_history" ("customerId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_consent_history_customerId"`);
    await queryRunner.query(
      `DROP TABLE IF EXISTS "customer_marketing_consent_history"`,
    );
    await queryRunner.query(
      `ALTER TABLE "customers" DROP COLUMN IF EXISTS "marketingConsent"`,
    );
  }
}
