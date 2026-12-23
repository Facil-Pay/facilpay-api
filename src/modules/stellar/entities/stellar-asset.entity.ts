import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';

@Entity('stellar_assets')
export class StellarAsset {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column()
  merchantId: string;

  @Column()
  assetCode: string;

  @Column()
  assetIssuer: string;

  @ApiProperty({ description: 'Whether the issuer home domain lists this asset.' })
  @Column({ default: false })
  isVerified: boolean;

  @ApiProperty({ description: 'Issuer home domain from the Stellar account, if available.', nullable: true })
  @Column({ type: 'varchar', nullable: true })
  issuerHomeDomain: string | null;

  @ApiProperty({ description: 'Time the issuer asset listing was last checked.', nullable: true })
  @Column({ type: 'timestamp with time zone', nullable: true })
  verificationCheckedAt: Date | null;

  @Column({ default: true })
  isAccepted: boolean;

  @Column({ type: 'timestamp with time zone', nullable: true })
  trustlineAddedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
