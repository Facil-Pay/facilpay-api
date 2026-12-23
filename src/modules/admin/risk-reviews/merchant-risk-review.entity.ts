import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { RiskRule } from './risk-rules';
import type { RiskFlagMetrics } from './risk-rules';

export enum RiskReviewStatus {
  OPEN = 'OPEN',
  ESCALATED = 'ESCALATED',
  RESOLVED = 'RESOLVED',
}

/** Statuses that keep a review in the admin queue. */
export const ACTIVE_RISK_REVIEW_STATUSES = [
  RiskReviewStatus.OPEN,
  RiskReviewStatus.ESCALATED,
];

@Entity('merchant_risk_reviews')
@Index('IDX_merchant_risk_reviews_status_createdAt', ['status', 'createdAt'])
@Index('IDX_merchant_risk_reviews_merchantId', ['merchantId'])
// At most one active review per merchant and rule; repeat triggers update it.
@Index('UQ_merchant_risk_reviews_active_rule', ['merchantId', 'rule'], {
  unique: true,
  where: `"status" IN ('OPEN', 'ESCALATED')`,
})
export class MerchantRiskReview {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  merchantId: string;

  @Column({ type: 'varchar', length: 32 })
  rule: RiskRule;

  @Column({ type: 'varchar', length: 16, default: RiskReviewStatus.OPEN })
  status: RiskReviewStatus;

  /** Metric values that triggered the rule most recently, including the threshold used. */
  @Column({ type: 'jsonb' })
  metrics: RiskFlagMetrics;

  @Column({ type: 'int', default: 1 })
  triggerCount: number;

  @Column({ type: 'timestamptz' })
  lastTriggeredAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  escalatedAt: Date | null = null;

  @Column({ type: 'uuid', nullable: true })
  escalatedBy: string | null = null;

  @Column({ type: 'text', nullable: true })
  escalationNote: string | null = null;

  @Column({ type: 'timestamptz', nullable: true })
  resolvedAt: Date | null = null;

  @Column({ type: 'uuid', nullable: true })
  resolvedBy: string | null = null;

  @Column({ type: 'text', nullable: true })
  resolutionNote: string | null = null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
