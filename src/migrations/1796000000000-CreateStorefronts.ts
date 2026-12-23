import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateStorefronts1796000000000 implements MigrationInterface {
  name = 'CreateStorefronts1796000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "storefronts" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "merchantId" uuid NOT NULL,
        "name" varchar(100) NOT NULL,
        "isDefault" boolean NOT NULL DEFAULT false,
        "displayName" varchar(100),
        "logo" text,
        "primaryColor" varchar(7) NOT NULL DEFAULT '#1a1a2e',
        "supportEmail" varchar(320),
        "supportUrl" varchar(2048),
        "receiptFooter" text,
        "invoiceFooter" text,
        "taxId" varchar(100),
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_storefronts" PRIMARY KEY ("id"),
        CONSTRAINT "FK_storefronts_merchantId_users" FOREIGN KEY ("merchantId")
          REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "UQ_storefronts_merchant_id_id" UNIQUE ("merchantId", "id")
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_storefronts_default_per_merchant"
      ON "storefronts" ("merchantId") WHERE "isDefault" = true
    `);

    await queryRunner.query(`
      INSERT INTO "storefronts"
        ("merchantId", "name", "isDefault", "displayName", "logo", "primaryColor",
         "supportEmail", "supportUrl", "receiptFooter", "invoiceFooter", "taxId")
      SELECT u."id", COALESCE(NULLIF(BTRIM(b."displayName"), ''), 'Default'), true,
             b."displayName", b."logo", COALESCE(b."primaryColor", '#1a1a2e'),
             b."supportEmail", b."supportUrl", b."receiptFooter", b."invoiceFooter", b."taxId"
        FROM "users" u
        LEFT JOIN "merchant_branding" b ON b."merchantId" = u."id"
      ON CONFLICT DO NOTHING
    `);

    await queryRunner.query(`
      ALTER TABLE "merchant_domains" ADD COLUMN "storefrontId" uuid
    `);
    await queryRunner.query(`
      UPDATE "merchant_domains" d
         SET "storefrontId" = s."id"
        FROM "storefronts" s
       WHERE s."merchantId" = d."merchant_id" AND s."isDefault" = true
    `);
    await queryRunner.query(`
      ALTER TABLE "merchant_domains"
      ADD CONSTRAINT "FK_merchant_domains_storefrontId"
      FOREIGN KEY ("storefrontId") REFERENCES "storefronts"("id") ON DELETE CASCADE
    `);

    for (const table of ['payments', 'payment_links', 'invoices', 'checkout_sessions']) {
      await queryRunner.query(`ALTER TABLE "${table}" ADD COLUMN "storefrontId" uuid`);
      await queryRunner.query(`
        UPDATE "${table}" resource
           SET "storefrontId" = storefront."id"
          FROM "storefronts" storefront
         WHERE resource."merchantId" = storefront."merchantId"
           AND storefront."isDefault" = true
      `);
      await queryRunner.query(`
        ALTER TABLE "${table}"
        ADD CONSTRAINT "FK_${table}_storefrontId"
        FOREIGN KEY ("storefrontId") REFERENCES "storefronts"("id") ON DELETE SET NULL
      `);
      await queryRunner.query(
        `CREATE INDEX "IDX_${table}_storefrontId" ON "${table}" ("storefrontId")`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['checkout_sessions', 'invoices', 'payment_links', 'payments']) {
      await queryRunner.query(`DROP INDEX "IDX_${table}_storefrontId"`);
      await queryRunner.query(`
        ALTER TABLE "${table}"
        DROP CONSTRAINT "FK_${table}_storefrontId",
        DROP COLUMN "storefrontId"
      `);
    }
    await queryRunner.query(`
      ALTER TABLE "merchant_domains"
      DROP CONSTRAINT "FK_merchant_domains_storefrontId",
      DROP COLUMN "storefrontId"
    `);
    await queryRunner.query(`DROP INDEX "UQ_storefronts_default_per_merchant"`);
    await queryRunner.query(`DROP TABLE "storefronts"`);
  }
}
