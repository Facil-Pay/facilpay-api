import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';

@Entity('oauth_clients')
export class OAuthClient {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') developerId: string;
  @Column({ length: 255 }) name: string;
  @Column({ select: false }) secretHash: string;
  @Column('text', { array: true }) redirectUris: string[];
  @Column('text', { array: true }) scopes: string[];
  @Column({ default: true }) isActive: boolean;
  @CreateDateColumn() createdAt: Date;
}

@Entity('oauth_grants')
@Index('IDX_oauth_grants_merchant', ['merchantId'])
export class OAuthGrant {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') clientId: string;
  @ManyToOne(() => OAuthClient, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'clientId' }) client: OAuthClient;
  @Column('uuid') merchantId: string;
  @Column('text', { array: true }) scopes: string[];
  @Column({ type: 'timestamptz', nullable: true }) revokedAt: Date | null;
  @CreateDateColumn() createdAt: Date;
}

@Entity('oauth_credentials')
@Index('IDX_oauth_credentials_grant', ['grantId'])
export class OAuthCredential {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true })
  @Column({ length: 64 }) tokenHash: string;
  @Column({ type: 'varchar', length: 16 }) kind: 'code' | 'access' | 'refresh';
  @Column('uuid') grantId: string;
  @ManyToOne(() => OAuthGrant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'grantId' }) grant: OAuthGrant;
  @Column({ type: 'timestamptz' }) expiresAt: Date;
  @Column({ type: 'timestamptz', nullable: true }) consumedAt: Date | null;
  @Column({ type: 'text', nullable: true }) redirectUri: string | null;
  @Column({ type: 'varchar', length: 43, nullable: true }) codeChallenge: string | null;
}

export type OAuthDeviceCodeStatus = 'pending' | 'approved' | 'denied' | 'consumed';

/** RFC 8628 device authorization request. Device and user codes are stored as SHA-256 hashes only. */
@Entity('oauth_device_codes')
@Index('IDX_oauth_device_codes_expires', ['expiresAt'])
export class OAuthDeviceCode {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') clientId: string;
  @ManyToOne(() => OAuthClient, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'clientId' }) client: OAuthClient;
  @Index({ unique: true })
  @Column({ length: 64 }) deviceCodeHash: string;
  @Index({ unique: true })
  @Column({ length: 64 }) userCodeHash: string;
  @Column('text', { array: true }) scopes: string[];
  @Column({ type: 'varchar', length: 16, default: 'pending' }) status: OAuthDeviceCodeStatus;
  @Column({ type: 'uuid', nullable: true }) merchantId: string | null;
  @Column({ type: 'uuid', nullable: true }) grantId: string | null;
  /** Minimum seconds between token polls; raised by 5 on every slow_down. */
  @Column({ type: 'int', default: 5 }) interval: number;
  @Column({ type: 'timestamptz', nullable: true }) lastPolledAt: Date | null;
  @Column({ type: 'timestamptz' }) expiresAt: Date;
  @Column({ type: 'timestamptz', nullable: true }) decidedAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}
