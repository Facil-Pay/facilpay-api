import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The MerchantDomain entity (custom hosted-checkout domains, verified by DNS TXT
 * record) shipped without a migration. SEP-1 stellar.toml generation reads
 * verified domains from this table.
 */
export class CreateMerchantDomains1795600000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "merchant_domains" (
      "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      "merchant_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "domain" varchar(255) NOT NULL,
      "verification_token" varchar(255) NOT NULL,
      "verified" boolean NOT NULL DEFAULT false,
      "verified_at" timestamptz,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now())`);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_merchant_domains_domain" ON "merchant_domains" ("domain")`);
    await queryRunner.query(`CREATE INDEX "IDX_merchant_domains_merchant_verified" ON "merchant_domains" ("merchant_id", "verified")`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_merchant_domains_merchant_verified"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_merchant_domains_domain"`);
    await queryRunner.query(`DROP TABLE "merchant_domains"`);
  }
}
