import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RefundReasonCode } from './refund.entity';

@Entity('refund_policies')
@Index('idx_refund_policies_merchant_currency', ['merchantId', 'currency'])
export class RefundPolicy {
  @PrimaryGeneratedColumn('uuid')
  @ApiProperty({ description: 'Unique policy ID' })
  id: string;

  @Column('uuid')
  @ApiProperty({ description: 'Merchant ID this policy belongs to' })
  merchantId: string;

  @Column({ type: 'varchar', length: 100 })
  @ApiProperty({ description: 'Human-readable policy name', example: 'Small routine refunds' })
  name: string;

  @Column({ type: 'varchar', length: 12 })
  @ApiProperty({ description: 'Currency code (ISO 4217)', example: 'USD' })
  currency: string;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  @ApiPropertyOptional({
    description: 'Maximum refund amount for auto-approval. null means no limit.',
    example: '20.00',
  })
  maxAmount: string | null;

  @Column({ type: 'int', nullable: true })
  @ApiPropertyOptional({
    description: 'Maximum age of payment in days for auto-approval. null means no limit.',
    example: 14,
  })
  maxAgeDays: number | null;

  @Column({ type: 'varchar', array: true, default: '{}' })
  @ApiPropertyOptional({
    description: 'Allowed refund reason codes. Empty array means all reasons allowed.',
    type: [String],
    enum: RefundReasonCode,
    example: [RefundReasonCode.REQUESTED_BY_CUSTOMER, RefundReasonCode.OTHER],
  })
  reasonCodes: RefundReasonCode[];

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  @ApiPropertyOptional({
    description: 'Maximum total refunds per UTC day under this policy. null means no daily limit.',
    example: '500.00',
  })
  dailyLimit: string | null;

  @Column({ type: 'boolean', default: true })
  @ApiProperty({ description: 'Whether this policy is active', default: true })
  enabled: boolean;

  @Column({ type: 'int', default: 0 })
  @ApiProperty({ description: 'Priority order (lower executes first)', default: 0 })
  priority: number;

  @CreateDateColumn()
  @ApiProperty()
  createdAt: Date;

  @UpdateDateColumn()
  @ApiProperty()
  updatedAt: Date;
}
