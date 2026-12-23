import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type CustomerAddressType = 'billing' | 'shipping';

@Entity('customer_addresses')
@Index('IDX_customer_addresses_customerId', ['customerId'])
export class CustomerAddress {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  customerId: string;

  @Column('uuid')
  merchantId: string;

  @Column({ type: 'varchar', length: 16 })
  type: CustomerAddressType;

  @Column({ type: 'boolean', default: false })
  isDefault: boolean = false;

  @Column({ type: 'varchar', length: 255 })
  line1: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  line2: string | null = null;

  @Column({ type: 'varchar', length: 120 })
  city: string;

  @Column({ type: 'varchar', length: 120, nullable: true })
  state: string | null = null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  postalCode: string | null = null;

  @Column({ type: 'char', length: 2 })
  country: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
