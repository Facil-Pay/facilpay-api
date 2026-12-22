import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateOAuthDeviceCodes1795600000002 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE "oauth_device_codes" (
      "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      "clientId" uuid NOT NULL REFERENCES "oauth_clients"("id") ON DELETE CASCADE,
      "deviceCodeHash" varchar(64) NOT NULL,
      "userCodeHash" varchar(64) NOT NULL,
      "scopes" text[] NOT NULL,
      "status" varchar(16) NOT NULL DEFAULT 'pending'
        CHECK ("status" IN ('pending', 'approved', 'denied', 'consumed')),
      "merchantId" uuid,
      "grantId" uuid REFERENCES "oauth_grants"("id") ON DELETE SET NULL,
      "interval" integer NOT NULL DEFAULT 5,
      "lastPolledAt" timestamptz,
      "expiresAt" timestamptz NOT NULL,
      "decidedAt" timestamptz,
      "createdAt" timestamptz NOT NULL DEFAULT now())`);
    await q.query(`CREATE UNIQUE INDEX "UQ_oauth_device_codes_device_code" ON "oauth_device_codes" ("deviceCodeHash")`);
    await q.query(`CREATE UNIQUE INDEX "UQ_oauth_device_codes_user_code" ON "oauth_device_codes" ("userCodeHash")`);
    await q.query(`CREATE INDEX "IDX_oauth_device_codes_expires" ON "oauth_device_codes" ("expiresAt")`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "IDX_oauth_device_codes_expires"`);
    await q.query(`DROP INDEX IF EXISTS "UQ_oauth_device_codes_user_code"`);
    await q.query(`DROP INDEX IF EXISTS "UQ_oauth_device_codes_device_code"`);
    await q.query(`DROP TABLE "oauth_device_codes"`);
  }
}
