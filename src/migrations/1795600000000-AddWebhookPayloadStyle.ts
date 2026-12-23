import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddWebhookPayloadStyle1795600000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // Existing endpoints keep receiving snapshots.
    await queryRunner.query(
      `ALTER TABLE "webhook_endpoints" ADD COLUMN "payloadStyle" varchar(16) NOT NULL DEFAULT 'snapshot'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "webhook_endpoints" DROP COLUMN "payloadStyle"`,
    );
  }
}
