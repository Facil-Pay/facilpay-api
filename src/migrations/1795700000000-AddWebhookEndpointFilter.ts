import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  addEnumValues,
  removeEnumValues,
} from '../common/database/postgres-enum';

export class AddWebhookEndpointFilter1795700000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "webhook_endpoints" ADD COLUMN "filter" varchar(500)`,
    );
    await addEnumValues(queryRunner, 'webhook_deliveries', 'status', [
      'skipped',
    ]);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Skipped deliveries were never sent and the previous enum cannot represent them.
    await queryRunner.query(
      `DELETE FROM "webhook_deliveries" WHERE "status"::text = 'skipped'`,
    );
    await removeEnumValues(queryRunner, 'webhook_deliveries', 'status', [
      'skipped',
    ]);
    await queryRunner.query(
      `ALTER TABLE "webhook_endpoints" DROP COLUMN "filter"`,
    );
  }
}
