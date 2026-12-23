import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateCustomerAddressesTable1766231000000 implements MigrationInterface {
  name = 'CreateCustomerAddressesTable1766231000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "customer_addresses" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "customerId" uuid NOT NULL,
        "merchantId" uuid NOT NULL,
        "type" character varying(16) NOT NULL,
        "isDefault" boolean NOT NULL DEFAULT false,
        "line1" character varying(255) NOT NULL,
        "line2" character varying(255),
        "city" character varying(120) NOT NULL,
        "state" character varying(120),
        "postalCode" character varying(32),
        "country" character(2) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_customer_addresses_id" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_customer_addresses_customerId" ON "customer_addresses" ("customerId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_customer_addresses_customerId"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "customer_addresses"`);
  }
}
