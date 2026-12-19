import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Invoice } from './invoice.entity';

@Entity('invoice_attachments')
export class InvoiceAttachment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index('IDX_invoice_attachments_invoice')
  @Column('uuid')
  invoiceId: string;

  @ManyToOne(() => Invoice, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'invoiceId' })
  invoice: Invoice;

  @Column({ length: 255 })
  filename: string;

  @Column({ length: 50 })
  mimeType: string;

  @Column('integer')
  size: number;

  @Column({ type: 'bytea', select: false })
  content: Buffer;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
