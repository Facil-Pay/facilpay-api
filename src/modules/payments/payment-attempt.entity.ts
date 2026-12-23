import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Payment } from './payment.entity';

export enum PaymentAttemptOutcome {
  MATCHED = 'matched',
  REJECTED = 'rejected',
}

@Entity('payment_attempts')
@Unique('UQ_payment_attempts_payment_tx', ['paymentId', 'txHash'])
@Index('IDX_payment_attempts_payment_id', ['paymentId'])
@Index('IDX_payment_attempts_tx_hash', ['txHash'])
export class PaymentAttempt {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'payment_id', type: 'uuid' })
  paymentId: string;

  @ManyToOne(() => Payment, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'payment_id' })
  payment: Payment;

  @Column({ name: 'tx_hash', type: 'varchar', length: 128 })
  txHash: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  asset: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  amount: string | null;

  @Column({ type: 'varchar', length: 32 })
  outcome: PaymentAttemptOutcome;

  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}