import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('sep41_tokens')
@Index('UQ_sep41_tokens_merchant_contract', ['merchantId', 'contractId'], {
  unique: true,
})
export class Sep41Token {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'uuid' })
  merchantId: string;

  @Column({ type: 'varchar', length: 56 })
  contractId: string;

  @Column({ type: 'varchar', length: 12 })
  symbol: string;

  @Column({ type: 'smallint' })
  decimals: number;

  @Column({ type: 'boolean', default: true })
  isEnabled: boolean;

  @Column({ type: 'bigint', default: 0 })
  lastProcessedLedger: string;

  @Column({ type: 'varchar', nullable: true })
  cursor: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
