import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export enum PayoutMismatchType {
  /** The payout has no transaction hash, or Horizon does not know the hash. */
  MISSING_TX = 'missing_tx',
  /** The ledger or on-chain amount differs from the payout amount. */
  WRONG_AMOUNT = 'wrong_amount',
  /** The transaction was included on-chain but failed. */
  FAILED_TX = 'failed_tx',
  MISSING_LEDGER_ENTRY = 'missing_ledger_entry',
  /** The payout is marked FAILED but its transaction succeeded. */
  UNEXPECTED_TX = 'unexpected_tx',
}

/**
 * Mismatches currently open, so administrators are notified once per problem
 * rather than on every report. A row is removed when the problem goes away.
 */
@Entity('payout_reconciliation_mismatches')
@Index(
  'UQ_payout_reconciliation_mismatches_payout_type',
  ['payoutId', 'type'],
  { unique: true },
)
export class PayoutReconciliationMismatch {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  payoutId: string;

  @Column()
  merchantId: string;

  @Column({ type: 'varchar', length: 32 })
  type: PayoutMismatchType;

  @CreateDateColumn({ type: 'timestamptz' })
  detectedAt: Date;
}
