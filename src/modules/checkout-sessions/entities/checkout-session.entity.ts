import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

export enum CheckoutSessionStatus {
  OPEN = 'OPEN',
  COMPLETE = 'COMPLETE',
  EXPIRED = 'EXPIRED',
}

export type AdjustableQuantity = {
  enabled: boolean;
  min?: number;
  max?: number;
};

export type LineItem = {
  productId?: string | null;
  name: string;
  description?: string;
  quantity: number;
  unitAmount: number; // In smallest currency unit (e.g., cents)
  adjustableQuantity?: AdjustableQuantity;
};

export type ConsentCollection = {
  termsOfService?: 'required' | 'none';
};

@Entity('checkout_sessions')
@Index('idx_checkout_sessions_merchant_id', ['merchantId'])
@Index('IDX_checkout_sessions_storefrontId', ['storefrontId'])
@Index('idx_checkout_sessions_public_id', ['publicId'], { unique: true })
export class CheckoutSession {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index({ unique: true })
  @Column({ length: 32 })
  publicId: string; // Public-facing ID for URLs

  @Column()
  merchantId: string;

  @Column({ type: 'uuid', nullable: true })
  storefrontId: string | null;

  @Column('jsonb', { default: [] })
  lineItems: LineItem[];

  /** Product IDs suggested as cross-sell add-ons at checkout. */
  @Column('jsonb', { default: [] })
  crossSellProductIds: string[];

  /** Locale for hosted checkout UI strings; 'auto' uses Accept-Language. */
  @Column({ type: 'varchar', length: 16, default: 'en' })
  locale: string;

  @Column({ length: 3 })
  currency: string;

  /** Amount due in smallest currency unit, after any coupon discount. */
  @Column({ type: 'decimal', precision: 10, scale: 2 })
  total: number;

  /** Line-item total before discount, in smallest currency unit. */
  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  subtotal: number | null;

  /** Coupon discount in smallest currency unit. */
  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  discountAmount: number;

  @Column({ type: 'uuid', nullable: true })
  couponId: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  couponCode: string | null;

  @Column({ nullable: true })
  customerId: string | null;

  @Column({ nullable: true })
  customerEmail: string | null;

  @Column()
  successUrl: string;

  @Column()
  cancelUrl: string;

  @Column({ type: 'timestamp' })
  expiresAt: Date;

  @Column({
    type: 'enum',
    enum: CheckoutSessionStatus,
    default: CheckoutSessionStatus.OPEN,
  })
  status: CheckoutSessionStatus;

  @Column({ nullable: true })
  paymentId: string | null;

  /** Consent collection configuration for this session. */
  @Column('jsonb', { nullable: true })
  consentCollection: ConsentCollection | null;

  /** URL of the merchant's terms of service. */
  @Column({ type: 'varchar', length: 2048, nullable: true })
  termsUrl: string | null;

  /** Timestamp when the buyer accepted the terms of service. */
  @Column({ type: 'timestamp', nullable: true })
  consentGivenAt: Date | null;

  /** IP address from which consent was given. */
  @Column({ type: 'varchar', length: 64, nullable: true })
  consentIp: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
