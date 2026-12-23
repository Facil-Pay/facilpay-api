import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  addEnumValues,
  removeEnumValues,
} from '../common/database/postgres-enum';

const EMAIL_EVENTS = ['report_delivery_failed'];

export class AddReportDestinations1795800000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "report_subscriptions"
        ADD COLUMN "destination" varchar(10) NOT NULL DEFAULT 'email',
        ADD COLUMN "reportType" varchar(20) NOT NULL DEFAULT 'payments',
        ADD COLUMN "destinationConfigEncrypted" text,
        ADD COLUMN "lastDeliveryStatus" varchar(10),
        ADD COLUMN "lastDeliveryError" text
    `);
    await addEnumValues(queryRunner, 'email_logs', 'eventType', EMAIL_EVENTS);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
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
    // Without a destination these would start emailing their alert contacts.
    await queryRunner.query(
      `UPDATE "report_subscriptions" SET "isActive" = false WHERE "destination" <> 'email'`,
    );
    await queryRunner.query(`
      ALTER TABLE "report_subscriptions"
        DROP COLUMN "lastDeliveryError",
        DROP COLUMN "lastDeliveryStatus",
        DROP COLUMN "destinationConfigEncrypted",
        DROP COLUMN "reportType",
        DROP COLUMN "destination"
    `);
  }
}
