import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  addEnumValues,
  removeEnumValues,
} from '../common/database/postgres-enum';

const EMAIL_EVENTS = ['api_key_expiring', 'deprecated_endpoint_usage'];

export class CreateDeprecatedEndpointUsage1795600000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "deprecated_endpoint_usage" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "merchantId" uuid NOT NULL,
        "credential" varchar(64) NOT NULL,
        "method" varchar(10) NOT NULL,
        "route" varchar(500) NOT NULL,
        "sunsetAt" timestamptz NOT NULL,
        "link" varchar(2048) NOT NULL,
        "callCount" integer NOT NULL DEFAULT 1,
        "firstUsedAt" timestamptz NOT NULL,
        "lastUsedAt" timestamptz NOT NULL,
        CONSTRAINT "PK_deprecated_endpoint_usage" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_deprecated_endpoint_usage" ON "deprecated_endpoint_usage" ("merchantId", "credential", "method", "route")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_deprecated_endpoint_usage_lastUsedAt" ON "deprecated_endpoint_usage" ("lastUsedAt")`,
    );
    await queryRunner.query(`
      CREATE TABLE "deprecation_notices" (
        "merchantId" uuid NOT NULL,
        "lastSentAt" timestamptz NOT NULL,
        CONSTRAINT "PK_deprecation_notices" PRIMARY KEY ("merchantId")
      )
    `);
    await addEnumValues(queryRunner, 'email_logs', 'eventType', EMAIL_EVENTS);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The previous enum cannot represent these log rows.
    await queryRunner.query(
      `DELETE FROM "email_logs" WHERE "eventType"::text = ANY($1)`,
      [EMAIL_EVENTS],
    );
    await removeEnumValues(
      queryRunner,
      'email_logs',
      'eventType',
      EMAIL_EVENTS,
    );
    await queryRunner.query(`DROP TABLE "deprecation_notices"`);
    await queryRunner.query(`DROP TABLE "deprecated_endpoint_usage"`);
  }
}
