import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';
import {
  ReportDestination,
  type ReportType,
} from '../destinations/destination.types';

export enum ReportFrequency {
  DAILY = 'DAILY',
  WEEKLY = 'WEEKLY',
  MONTHLY = 'MONTHLY',
}

@Entity('report_subscriptions')
export class ReportSubscription {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column()
  merchantId: string;

  @Column({ type: 'enum', enum: ReportFrequency, default: ReportFrequency.DAILY })
  frequency: ReportFrequency;

  @Column({ type: 'varchar', length: 10, default: ReportDestination.EMAIL })
  destination: ReportDestination;

  /** Records exported to sftp and s3 destinations */
  @Column({ type: 'varchar', length: 20, default: 'payments' })
  reportType: ReportType;

  /** AES-256-GCM encrypted settings and credentials; loaded only when needed */
  @Column({ type: 'text', nullable: true, select: false })
  destinationConfigEncrypted?: string | null;

  /** Outcome of the latest sftp or s3 delivery */
  @Column({ type: 'varchar', length: 10, nullable: true })
  lastDeliveryStatus: 'pending' | 'retrying' | 'delivered' | 'failed' | null;

  @Column({ type: 'text', nullable: true })
  lastDeliveryError: string | null;

  /** Up to 5 recipient email addresses; failure alert contacts for sftp and s3 */
  @Column('text', { array: true })
  recipients: string[];

  /** IANA timezone identifier, e.g. "America/New_York" */
  @Column({ default: 'UTC' })
  timezone: string;

  @Column({ default: false })
  includeCsv: boolean;

  @Column({ default: true })
  isActive: boolean;

  /** Tracks when the last report was dispatched */
  @Column({ type: 'timestamp', nullable: true })
  lastSentAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
