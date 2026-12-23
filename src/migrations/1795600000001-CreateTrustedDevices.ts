import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTrustedDevices1795600000001 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "trusted_devices" (
      "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      "userId" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "tokenHash" varchar(64) NOT NULL,
      "securityStamp" varchar(64) NOT NULL,
      "label" varchar(255),
      "ipAddress" varchar(64),
      "expiresAt" timestamptz NOT NULL,
      "lastUsedAt" timestamptz,
      "createdAt" timestamptz NOT NULL DEFAULT now())`);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_trusted_devices_token_hash" ON "trusted_devices" ("tokenHash")`);
    await queryRunner.query(`CREATE INDEX "IDX_trusted_devices_user" ON "trusted_devices" ("userId")`);
    await queryRunner.query(`ALTER TABLE "merchant_settings" ADD "allowTrustedDevices" boolean NOT NULL DEFAULT true`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "merchant_settings" DROP COLUMN "allowTrustedDevices"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_trusted_devices_user"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_trusted_devices_token_hash"`);
    await queryRunner.query(`DROP TABLE "trusted_devices"`);
  }
}
