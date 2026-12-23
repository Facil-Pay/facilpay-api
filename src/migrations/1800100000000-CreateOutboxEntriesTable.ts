import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateOutboxEntriesTable1800100000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "outbox_entries" (
        "id"          uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
        "merchantId"  uuid,
        "eventType"   varchar(128)  NOT NULL,
        "payload"     jsonb         NOT NULL,
        "sent"        boolean       NOT NULL DEFAULT false,
        "sentAt"      timestamptz,
        "createdAt"   timestamptz   NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_outbox_sent_created"
        ON "outbox_entries" ("sent", "createdAt")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_outbox_sent_created"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "outbox_entries"`);
  }
}
