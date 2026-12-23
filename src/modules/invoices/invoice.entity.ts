import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  Unique,
} from 'typeorm';
import type { EarlyPaymentDiscount, LateFee } from './invoice-terms';
import { InvoiceLineItem } from './invoice-line-item.entity';

export enum InvoiceStatus {
  DRAFT = 'DRAFT',
  PENDING_APPROVAL = 'pending_approval',
  OPEN = 'OPEN',
  PAID = 'PAID',
  VOID = 'VOID',
  OVERDUE = 'OVERDUE',
  UNCOLLECTIBLE = 'UNCOLLECTIBLE',
}

@Entity('invoices')
@Unique('UQ_invoices_merchant_number', ['merchantId', 'number'])
@Index('IDX_invoices_merchant_status', ['merchantId', 'status'])
export class Invoice {

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  ccEmails: string[] = [];

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  bccEmails: string[] = [];

  @Column({ type: 'jsonb', nullable: true })
  earlyPaymentDiscount: EarlyPaymentDiscount | null = null;

  @Column({ type: 'jsonb', nullable: true })
  lateFee: LateFee | null = null;

  @Column({ type: 'timestamptz', nullable: true })
  lateFeeAppliedAt: Date | null = null;

  @Column({ type: 'timestamptz', nullable: true })
  sentAt: Date | null = null;

  @Column({ type: 'uuid', nullable: true })
  draftedBy: string | null = null;

  @Column({ type: 'uuid', nullable: true })
  lastEditedBy: string | null = null;

  @Column({ type: 'uuid', nullable: true })
  approvedBy: string | null = null;

  @Column({ type: 'decimal', precision: 12, scale: 2, default: 0 })
  amountPaid: string = '0.00';

  @Column({ type: 'decimal', precision: 12, scale: 2, default: 0 })
  discountApplied: string = '0.00';

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  reminderKeys: string[] = [];

  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  poNumber: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  customFields: Array<{ label: string; value: string }>;

  @Column({ type: 'integer' })
  number: number;

  @Column({ type: 'uuid' })
  merchantId: string;

  @Index('IDX_invoices_storefrontId')
  @Column({ type: 'uuid', nullable: true })
  storefrontId: string | null;

  @Column({ type: 'varchar', length: 320 })
  customerEmail: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  customerName: string | null;

  @Column({ type: 'varchar', length: 3 })
  currency: string;

  @Column({ type: 'decimal', precision: 12, scale: 2 })
  subtotal: string;

  @Column({ type: 'decimal', precision: 5, scale: 2, default: 0 })
  taxRate: string;

  @Column({ type: 'decimal', precision: 12, scale: 2 })
  taxAmount: string;

  @Column({ type: 'decimal', precision: 12, scale: 2 })
  total: string;

  @Column({ type: 'timestamp with time zone' })
  dueDate: Date;

  @Column({ type: 'varchar', length: 20, default: InvoiceStatus.DRAFT })
  status: InvoiceStatus;

  @Column({ type: 'uuid', nullable: true })
  paymentId: string | null;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 64, unique: true })
  publicToken: string;

  @OneToMany(() => InvoiceLineItem, (lineItem) => lineItem.invoice, {
    cascade: true,
  })
  lineItems: InvoiceLineItem[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}