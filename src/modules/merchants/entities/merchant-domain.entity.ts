import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('merchant_domains')
@Index('UQ_merchant_domains_domain', ['domain'], { unique: true })
export class MerchantDomain {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Merchant account (a users.id); the FK and ON DELETE CASCADE live in the migration. */
  @Column({ name: 'merchant_id', type: 'uuid' })
  merchantId: string;

  @Column({ type: 'uuid', nullable: true })
  storefrontId: string | null;

  @ManyToOne(() => Merchant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'merchant_id' })
  merchant?: Merchant;

  @Column({ type: 'varchar', length: 255 })
  domain: string;

  @Column({ name: 'verification_token', type: 'varchar', length: 255 })
  verificationToken: string;

  @Column({ type: 'boolean', default: false })
  verified: boolean;

  @Column({ name: 'verified_at', type: 'timestamptz', nullable: true })
  verifiedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}