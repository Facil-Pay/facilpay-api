import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('customers')
@Index('IDX_customers_merchantId', ['merchantId'])
export class Customer {

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  ccEmails: string[] = [];

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  bccEmails: string[] = [];

  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  merchantId: string;

  @Column({ type: 'varchar', length: 320 })
  email: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  name: string | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  phone: string | null;

  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, unknown> | null;

  @Index('IDX_customers_tags', { synchronize: false })
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  tags: string[];

  @Column({ type: 'jsonb', default: () => "'{}'" })
  lifetimeValue: Record<string, number> = {};

  @Column({ type: 'integer', default: 0 })
  paymentCount: number = 0;

  @Column({ type: 'timestamptz', nullable: true })
  firstPaymentAt: Date | null = null;

  @Column({ type: 'timestamptz', nullable: true })
  lastPaymentAt: Date | null = null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  erasedAt: Date | null;

  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  deletedAt: Date | null;
}
