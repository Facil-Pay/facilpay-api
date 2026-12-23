import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

export enum SettlementSchedule {
  DAILY = 'daily',
  WEEKLY = 'weekly',
  MONTHLY = 'monthly',
}

export enum ReserveStatus {
  HELD = 'held',
  RELEASED = 'released',
  FORFEITED = 'forfeited',
}

@Entity('merchant_settlement_configs')
@Index(['userId', 'currency'], { unique: true })
export class MerchantSettlementConfig {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  userId: string;

  @Column({ type: 'enum', enum: SettlementSchedule, default: SettlementSchedule.MONTHLY })
  schedule: SettlementSchedule;

  @Column({ length: 3 })
  currency: string;

  @Column({ type: 'uuid', nullable: true })
  destinationId: string | null = null;

  @Column({ nullable: true })
  lastSettledAt: Date | null = null;

  /** Reserve percentage (0-50) - amount held back from each settlement */
  @Column({ type: 'int', default: 0 })
  reservePercent: number = 0;

  /** Number of days to hold the reserve (1-180) */
  @Column({ type: 'int', default: 0 })
  reserveDays: number = 0;

  /** Current total reserved amount for this merchant/currency */
  @Column({ type: 'decimal', precision: 12, scale: 2, default: 0 })
  totalReservedAmount: number = 0;

  /** Fixed fee charged per instant payout (in the config currency) */
  @Column({ type: 'decimal', precision: 12, scale: 2, default: 0 })
  instantFeeFixed: number = 0;

  /** Variable fee charged per instant payout, in basis points (0-10000) */
  @Column({ type: 'int', default: 0 })
  instantFeeBps: number = 0;

  /** Maximum total amount that can be paid out instantly per day (0 = unlimited) */
  @Column({ type: 'decimal', precision: 12, scale: 2, default: 0 })
  instantDailyLimit: number = 0;

  /** Total amount paid out instantly in the current day window */
  @Column({ type: 'decimal', precision: 12, scale: 2, default: 0 })
  instantPaidToday: number = 0;

  /** Start of the current daily instant payout window */
  @Column({ nullable: true })
  instantLimitResetAt: Date | null = null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}