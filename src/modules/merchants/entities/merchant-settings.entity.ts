import type { LateFee } from '../../invoices/invoice-terms';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

@Entity('merchant_settings')
@Index('idx_merchant_settings_merchant_id', ['merchantId'], { unique: true })
export class MerchantSettings {
  /** Null disables idle expiration, preserving existing token lifetimes. */
  @Column({ type: 'int', nullable: true })
  idleSessionTimeoutMinutes: number | null = null;

  @Column({ type: 'jsonb', nullable: true })
  lateFee: LateFee | null = null;

  @Column({ default: false })
  invoiceApprovalRequired: boolean = false;

  @Column({ type: 'decimal', precision: 12, scale: 2, nullable: true })
  invoiceApprovalThreshold: string | null = null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  invoicePrefix: string | null = null;

  @Column({ type: 'int', default: 6 })
  invoiceNumberPadding: number = 6;

  @Column({ type: 'varchar', length: 10, default: 'never' })
  resetSequence: string = 'never';

  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  merchantId: string;

  @Column({ default: true })
  remindersEnabled: boolean = true;

  /**
   * Feature flag for per-payment Stellar muxed (M-address) deposit addresses.
   * Enabled per merchant so the rollout can be gradual.
   */
  @Column({ default: false })
  muxedAccountsEnabled: boolean = false;

  @Column('int', { array: true, default: [-3, 0, 7] })
  reminderOffsets: number[] = [-3, 0, 7];

  /** IANA timezone used for analytics bucketing, e.g. "America/Sao_Paulo". */
  @Column({ type: 'varchar', length: 64, default: 'UTC' })
  timezone: string = 'UTC';

  /**
   * Per-currency refund approval thresholds.
   * Refunds above the configured amount require a second authorised user to approve.
   * Example: { "USD": 500, "EUR": 450 }
   */
  @Column({ type: 'jsonb', nullable: true })
  refundApprovalThresholds: Record<string, number> | null = null;

  /** Null disables inactivity revocation. */
  @Column({ type: 'int', nullable: true })
  @ApiPropertyOptional({ nullable: true, default: null, minimum: 8, maximum: 3650 })
  apiKeyInactivityDays: number | null = null;

  @Column({ default: false })
  @ApiProperty({ default: false, description: 'Require TOTP or passkey enrollment for the entire team' })
  require2fa: boolean = false;

  /**
   * When false, "Trust this device" is unavailable to the owner and every team
   * member: existing trusted devices stop skipping 2FA and no new ones are issued.
   */
  @Column({ default: true })
  @ApiProperty({ default: true, description: 'Allow team members to mark devices as trusted and skip 2FA on them for 30 days' })
  allowTrustedDevices: boolean = true;

  /**
   * Optional Stellar memo template, e.g. "INV-{invoiceNumber}".
   * Supported placeholders: {paymentId}, {invoiceNumber}, {reference}.
   * Rendered memos must fit within Stellar's 28-byte text memo limit.
   */
  @Column({ type: 'varchar', length: 255, nullable: true })
  @ApiPropertyOptional({
    nullable: true,
    default: null,
    description:
      'Stellar memo template with placeholders {paymentId}, {invoiceNumber}, {reference}. Rendered memo must be <= 28 bytes.',
    example: 'INV-{invoiceNumber}',
  })
  memoTemplate: string | null = null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}