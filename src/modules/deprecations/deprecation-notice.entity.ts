import { Column, Entity, PrimaryColumn } from 'typeorm';

/** When each merchant was last emailed about deprecated endpoints. */
@Entity('deprecation_notices')
export class DeprecationNotice {
  @PrimaryColumn('uuid')
  merchantId: string;

  @Column({ type: 'timestamptz' })
  lastSentAt: Date;
}
