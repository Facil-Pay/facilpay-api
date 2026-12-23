import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** `credential` value for calls made with a user session instead of an API key. */
export const SESSION_CREDENTIAL = 'session';

/** Calls to a deprecated endpoint, aggregated per merchant, credential and route. */
@Entity('deprecated_endpoint_usage')
@Index(
  'UQ_deprecated_endpoint_usage',
  ['merchantId', 'credential', 'method', 'route'],
  { unique: true },
)
@Index('IDX_deprecated_endpoint_usage_lastUsedAt', ['lastUsedAt'])
export class DeprecatedEndpointUsage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  merchantId: string;

  /** API key ID, or `session`. */
  @Column({ type: 'varchar', length: 64 })
  credential: string;

  @Column({ type: 'varchar', length: 10 })
  method: string;

  /** Route template, never the raw path, which can contain identifiers. */
  @Column({ type: 'varchar', length: 500 })
  route: string;

  @Column({ type: 'timestamptz' })
  sunsetAt: Date;

  @Column({ type: 'varchar', length: 2048 })
  link: string;

  @Column({ type: 'int', default: 1 })
  callCount: number;

  @Column({ type: 'timestamptz' })
  firstUsedAt: Date;

  @Column({ type: 'timestamptz' })
  lastUsedAt: Date;
}
