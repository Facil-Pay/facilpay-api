import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('storefronts')
@Index('UQ_storefronts_merchant_id_id', ['merchantId', 'id'], { unique: true })
@Index('UQ_storefronts_default_per_merchant', ['merchantId'], {
  unique: true,
  where: '"isDefault" = true',
})
export class Storefront {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  merchantId: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Column({ type: 'boolean', default: false })
  isDefault: boolean;

  @Column({ type: 'varchar', length: 100, nullable: true })
  displayName: string | null;

  @Column({ type: 'text', nullable: true })
  logo: string | null;

  @Column({ type: 'varchar', length: 7, default: '#1a1a2e' })
  primaryColor: string;

  @Column({ type: 'varchar', length: 320, nullable: true })
  supportEmail: string | null;

  @Column({ type: 'varchar', length: 2048, nullable: true })
  supportUrl: string | null;

  @Column({ type: 'text', nullable: true })
  receiptFooter: string | null;

  @Column({ type: 'text', nullable: true })
  invoiceFooter: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  taxId: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
