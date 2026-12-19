import { MigrationInterface, QueryRunner } from 'typeorm';

export class InvoiceDocumentsAndCustomerErasure1795500000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE "invoices" ADD "poNumber" varchar(100), ADD "customFields" jsonb NOT NULL DEFAULT '[]'`);
    await runner.query(`CREATE INDEX "IDX_invoices_merchant_po" ON "invoices" ("merchantId", "poNumber")`);
    await runner.query(`ALTER TABLE "customers" ADD "erasedAt" timestamptz`);
    await runner.query(`CREATE TABLE "invoice_attachments" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "invoiceId" uuid NOT NULL REFERENCES "invoices"("id") ON DELETE CASCADE,
      "filename" varchar(255) NOT NULL, "mimeType" varchar(50) NOT NULL,
      "size" integer NOT NULL CHECK ("size" > 0 AND "size" <= 5242880),
      "content" bytea NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now()
    )`);
    await runner.query(`CREATE INDEX "IDX_invoice_attachments_invoice" ON "invoice_attachments" ("invoiceId")`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE "invoice_attachments"');
    await runner.query('ALTER TABLE "customers" DROP COLUMN "erasedAt"');
    await runner.query('DROP INDEX "IDX_invoices_merchant_po"');
    await runner.query('ALTER TABLE "invoices" DROP COLUMN "customFields", DROP COLUMN "poNumber"');
  }
}
