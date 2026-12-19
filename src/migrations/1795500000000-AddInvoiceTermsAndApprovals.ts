import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddInvoiceTermsAndApprovals1795500000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE invoices
      ALTER COLUMN status TYPE varchar(20),
      ADD COLUMN "earlyPaymentDiscount" jsonb,
      ADD COLUMN "lateFee" jsonb,
      ADD COLUMN "lateFeeAppliedAt" timestamptz,
      ADD COLUMN "sentAt" timestamptz,
      ADD COLUMN "draftedBy" uuid,
      ADD COLUMN "approvedBy" uuid,
      ADD COLUMN "lastEditedBy" uuid,
      ADD COLUMN "amountPaid" numeric(12,2) NOT NULL DEFAULT 0,
      ADD COLUMN "discountApplied" numeric(12,2) NOT NULL DEFAULT 0,
      ADD COLUMN "reminderKeys" text[] NOT NULL DEFAULT '{}',
      ADD COLUMN "ccEmails" text[] NOT NULL DEFAULT '{}',
      ADD COLUMN "bccEmails" text[] NOT NULL DEFAULT '{}'`);
    await queryRunner.query(`ALTER TABLE invoice_line_items ADD COLUMN type varchar(20) NOT NULL DEFAULT 'item'`);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_invoice_late_fee" ON invoice_line_items ("invoiceId") WHERE type = 'late_fee'`);
    await queryRunner.query(`ALTER TABLE customers ADD COLUMN "ccEmails" text[] NOT NULL DEFAULT '{}', ADD COLUMN "bccEmails" text[] NOT NULL DEFAULT '{}'`);
    await queryRunner.query(`ALTER TABLE merchant_settings ADD COLUMN "lateFee" jsonb, ADD COLUMN "invoiceApprovalRequired" boolean NOT NULL DEFAULT false, ADD COLUMN "invoiceApprovalThreshold" numeric(12,2)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE invoices SET status = 'DRAFT' WHERE status = 'pending_approval'`);
    await queryRunner.query(`ALTER TABLE merchant_settings DROP COLUMN "invoiceApprovalThreshold", DROP COLUMN "invoiceApprovalRequired", DROP COLUMN "lateFee"`);
    await queryRunner.query(`ALTER TABLE customers DROP COLUMN "bccEmails", DROP COLUMN "ccEmails"`);
    await queryRunner.query(`DROP INDEX "UQ_invoice_late_fee"`);
    await queryRunner.query(`ALTER TABLE invoice_line_items DROP COLUMN type`);
    await queryRunner.query(`ALTER TABLE invoices
      DROP COLUMN "earlyPaymentDiscount", DROP COLUMN "lateFee", DROP COLUMN "lateFeeAppliedAt",
      DROP COLUMN "sentAt", DROP COLUMN "draftedBy", DROP COLUMN "approvedBy", DROP COLUMN "lastEditedBy",
      DROP COLUMN "amountPaid", DROP COLUMN "discountApplied", DROP COLUMN "reminderKeys", DROP COLUMN "ccEmails", DROP COLUMN "bccEmails",
      ALTER COLUMN status TYPE varchar(16)`);
  }
}
