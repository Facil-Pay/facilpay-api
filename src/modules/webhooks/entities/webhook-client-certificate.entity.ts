import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * mTLS client certificate presented when delivering to one webhook endpoint.
 * The private key is stored AES-256-GCM encrypted and is never selected by
 * default nor returned by the API.
 */
@Entity('webhook_client_certificates')
@Index('UQ_webhook_client_certificates_endpointId', ['endpointId'], {
  unique: true,
})
@Index('IDX_webhook_client_certificates_notAfter', ['notAfter'])
export class WebhookClientCertificate {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  endpointId: string;

  @Column({ type: 'uuid' })
  merchantId: string;

  /** Leaf certificate first, then any intermediates. Public material. */
  @Column({ type: 'text' })
  certificatePem: string;

  @Column({ type: 'text', select: false })
  encryptedPrivateKey: string;

  @Column({ type: 'varchar', length: 128 })
  fingerprintSha256: string;

  @Column({ type: 'text' })
  subject: string;

  @Column({ type: 'text' })
  issuer: string;

  @Column({ type: 'varchar', length: 128 })
  serialNumber: string;

  @Column({ type: 'timestamptz' })
  notBefore: Date;

  @Column({ type: 'timestamptz' })
  notAfter: Date;

  /** Set when the 30-day expiry warning was queued; reset when the certificate is replaced. */
  @Column({ type: 'timestamptz', nullable: true })
  expiryWarningSentAt: Date | null = null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
