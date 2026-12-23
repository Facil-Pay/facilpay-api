import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  OneToMany,
  JoinColumn,
  Index,
} from 'typeorm';

export enum RecurringPaymentInterval {
  DAILY = 'daily',
  WEEKLY = 'weekly',
  MONTHLY = 'monthly',
}

export enum RecurringPaymentStatus {
  ACTIVE = 'active',
  TRIALING = 'trialing',
  PAUSED = 'paused',
  CANCELLED = 'cancelled',
}

export enum CancellationReason {
  TOO_EXPENSIVE = 'too_expensive',
  NOT_USING = 'not_using',
  MISSING_FEATURES = 'missing_features',
  SWITCHED_PROVIDER = 'switched_provider',
  FOUND_ALTERNATIVE = 'found_alternative',
  OTHER = 'other',
}

@Entity('recurring_payments')
export class RecurringPayment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  amount: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  pendingProrationAmount: number | null;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  prorationBaseAmount: number | null;

  @Column()
  currency: string;

  @Column({ type: 'enum', enum: RecurringPaymentInterval })
  interval: RecurringPaymentInterval;

  @Column({
    type: 'enum',
    enum: RecurringPaymentStatus,
    default: RecurringPaymentStatus.ACTIVE,
  })
  status: RecurringPaymentStatus;

  @Column({ nullable: true })
  description: string | null;

  @Column({ nullable: true })
  merchantId: string | null;

  @Column({ type: 'uuid', nullable: true })
  customerId: string | null;

  @Column({ nullable: true })
  merchantEmail: string | null;

  @Column({ nullable: true })
  payerEmail: string | null;

  @Column({ nullable: true, length: 2048 })
  callbackUrl: string | null;

  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, string> | null;

  @Column()
  createdBy: string;

  @Column({ type: 'timestamp' })
  nextRunAt: Date;

  @Column({ type: 'int', default: 0 })
  trialDays: number;

  @Column({ type: 'timestamp', nullable: true })
  trialEndsAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  trialEndingNotifiedAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  lastRunAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  endAt: Date | null;

  @Column({ type: 'int', nullable: true })
  maxOccurrences: number | null;

  @Column({ type: 'int', nullable: true })
  billingAnchorDay: number | null;

  @Column({ type: 'uuid', nullable: true })
  planId: string | null;

  @ManyToOne(() => RecurringPaymentPlan, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'planId' })
  plan: RecurringPaymentPlan | null;

  @OneToMany(() => RecurringPaymentItem, (item) => item.recurringPayment)
  items: RecurringPaymentItem[];

  @Column({ type: 'int', default: 0 })
  occurrences: number;

  @Column({ type: 'int', default: 0 })
  consecutiveFailures: number;

  @Column({ type: 'int', default: 3 })
  notifyDaysBefore: number;

  @Column({ type: 'boolean', default: true })
  payerCancellationEnabled: boolean;

  @Column({ type: 'varchar', length: 64, nullable: true })
  cancelTokenHash: string | null;

  @Column({ type: 'timestamp', nullable: true })
  cancelTokenExpiresAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  cancelTokenUsedAt: Date | null;

  @Column({ type: 'int', nullable: true })
  lastNotifiedCycle: number | null;

  @Column({ type: 'timestamp', nullable: true })
  cancelledAt: Date | null;

  @Column({ type: 'uuid', nullable: true })
  couponId: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  couponCode: string | null;

  @Column({ type: 'int', default: 0 })
  couponCyclesApplied: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  couponDiscountTotal: number | null;

  @Column({
    type: 'enum',
    enum: CancellationReason,
    nullable: true,
  })
  cancellationReason: CancellationReason | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  cancellationFeedback: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('recurring_payment_plans')
export class RecurringPaymentPlan {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  name: string;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  amount: number;

  @Column()
  currency: string;

  @Column({ type: 'enum', enum: RecurringPaymentInterval })
  interval: RecurringPaymentInterval;

  @Column({ type: 'int', default: 0 })
  trialDays: number;

  @Column({ type: 'int', nullable: true })
  billingAnchorDay: number | null;

  @Column({ type: 'boolean', default: false })
  archived: boolean;

  @Column({ nullable: true })
  merchantId: string | null;

  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, string> | null;

  @Column()
  createdBy: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('recurring_payment_items')
export class RecurringPaymentItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'uuid' })
  recurringPaymentId: string;

  @ManyToOne(() => RecurringPayment, (payment) => payment.items, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'recurringPaymentId' })
  recurringPayment: RecurringPayment;

  @Column({ type: 'uuid', nullable: true })
  productId: string | null;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  unitAmount: number;

  @Column()
  currency: string;

  @Column({ type: 'int', default: 1 })
  quantity: number;

  @Column({ type: 'timestamp', default: () => 'CURRENT_TIMESTAMP' })
  addedAt: Date;

  @Column({ type: 'timestamp', nullable: true })
  removedAt: Date | null;
}

@Entity('recurring_payment_charges')
export class RecurringPaymentCharge {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'uuid' })
  recurringPaymentId: string;

  @ManyToOne(() => RecurringPayment, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'recurringPaymentId' })
  recurringPayment: RecurringPayment;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  amount: number;

  @Column()
  currency: string;

  @Column({ type: 'jsonb', nullable: true })
  items: Array<{
    itemId: string | null;
    productId: string | null;
    unitAmount: number;
    quantity: number;
    amount: number;
  }> | null;

  @Column({ type: 'timestamp' })
  chargedAt: Date;

  @CreateDateColumn()
  createdAt: Date;
}
