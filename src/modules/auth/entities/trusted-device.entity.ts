import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * A browser the user chose to trust after passing 2FA. While valid, password
 * logins from it skip the second factor. Only a SHA-256 hash of the device
 * token is stored; the raw token lives in a signed, httpOnly cookie.
 */
@Entity('trusted_devices')
@Index('IDX_trusted_devices_user', ['userId'])
export class TrustedDevice {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  userId: string;

  @Index('UQ_trusted_devices_token_hash', { unique: true })
  @Column({ type: 'varchar', length: 64 })
  tokenHash: string;

  /**
   * HMAC over the user's password hash and 2FA secret at trust time. A password
   * change or 2FA reset changes it, which invalidates the device everywhere.
   */
  @Column({ type: 'varchar', length: 64 })
  securityStamp: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  label: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  ipAddress: string | null;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  lastUsedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
