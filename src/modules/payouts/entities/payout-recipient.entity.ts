import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export enum PayoutRecipientAsset {
  XLM = 'XLM',
  USDC = 'USDC',
  EURC = 'EURC',
}

@Entity('payout_recipients')
@Index('IDX_payout_recipients_merchant_id', ['merchantId'])
@Index('IDX_payout_recipients_merchant_name', ['merchantId', 'name'], {
  unique: true,
})
export class PayoutRecipient {
  @ApiProperty({ description: 'Unique recipient identifier' })
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ApiProperty({ description: 'Owning merchant identifier' })
  @Index()
  @Column({ name: 'merchant_id', type: 'uuid' })
  merchantId: string;

  @ApiProperty({ description: 'Human-readable recipient name' })
  @Column({ type: 'varchar', length: 120 })
  name: string;

  @ApiPropertyOptional({
    description: 'Stellar public key (G...) for the recipient',
  })
  @Column({ name: 'stellar_address', type: 'varchar', length: 56, nullable: true })
  stellarAddress: string | null;

  @ApiPropertyOptional({
    description: 'Federation address (name*domain) for the recipient',
  })
  @Column({
    name: 'federation_address',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  federationAddress: string | null;

  @ApiPropertyOptional({ description: 'Optional memo attached to payouts' })
  @Column({ type: 'varchar', length: 64, nullable: true })
  memo: string | null;

  @ApiProperty({
    description: 'Asset used when paying this recipient',
    enum: PayoutRecipientAsset,
  })
  @Column({
    type: 'varchar',
    length: 16,
    default: PayoutRecipientAsset.XLM,
  })
  asset: PayoutRecipientAsset;

  @ApiProperty({ description: 'Creation timestamp' })
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @ApiProperty({ description: 'Last update timestamp' })
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

export class CreatePayoutRecipientDto {
  @ApiProperty({ description: 'Human-readable recipient name', maxLength: 120 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional({ description: 'Stellar public key (G...)' })
  @ValidateIf((o: CreatePayoutRecipientDto) => !o.federationAddress)
  @IsString()
  @IsNotEmpty()
  @MaxLength(56)
  stellarAddress?: string;

  @ApiPropertyOptional({ description: 'Federation address (name*domain)' })
  @ValidateIf((o: CreatePayoutRecipientDto) => !o.stellarAddress)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  federationAddress?: string;

  @ApiPropertyOptional({ description: 'Optional memo', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  memo?: string;

  @ApiPropertyOptional({
    description: 'Asset used when paying this recipient',
    enum: PayoutRecipientAsset,
  })
  @IsOptional()
  @IsEnum(PayoutRecipientAsset)
  asset?: PayoutRecipientAsset;
}

export class UpdatePayoutRecipientDto {
  @ApiPropertyOptional({ description: 'Human-readable recipient name', maxLength: 120 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ description: 'Stellar public key (G...)' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(56)
  stellarAddress?: string;

  @ApiPropertyOptional({ description: 'Federation address (name*domain)' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  federationAddress?: string;

  @ApiPropertyOptional({ description: 'Optional memo', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  memo?: string;

  @ApiPropertyOptional({
    description: 'Asset used when paying this recipient',
    enum: PayoutRecipientAsset,
  })
  @IsOptional()
  @IsEnum(PayoutRecipientAsset)
  asset?: PayoutRecipientAsset;
}

export class ListPayoutRecipientsQueryDto {
  @ApiPropertyOptional({ description: 'Filter by recipient name' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ description: 'Filter by asset', enum: PayoutRecipientAsset })
  @IsOptional()
  @IsEnum(PayoutRecipientAsset)
  asset?: PayoutRecipientAsset;

  @ApiPropertyOptional({ description: 'Page number (1-based)', default: 1 })
  @IsOptional()
  page?: number;

  @ApiPropertyOptional({ description: 'Page size', default: 20 })
  @IsOptional()
  limit?: number;
}

export class PayoutRecipientResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  merchantId: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional()
  stellarAddress: string | null;

  @ApiPropertyOptional()
  federationAddress: string | null;

  @ApiPropertyOptional()
  memo: string | null;

  @ApiProperty({ enum: PayoutRecipientAsset })
  asset: PayoutRecipientAsset;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class CreatePayoutDto {
  @ApiPropertyOptional({
    description: 'Saved payout recipient identifier',
  })
  @IsOptional()
  @IsUUID()
  recipientId?: string;

  @ApiPropertyOptional({ description: 'Stellar public key (G...)' })
  @IsOptional()
  @IsString()
  @MaxLength(56)
  stellarAddress?: string;

  @ApiPropertyOptional({ description: 'Federation address (name*domain)' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  federationAddress?: string;

  @ApiPropertyOptional({ description: 'Optional memo', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  memo?: string;

  @ApiPropertyOptional({
    description: 'Asset used for the payout',
    enum: PayoutRecipientAsset,
  })
  @IsOptional()
  @IsEnum(PayoutRecipientAsset)
  asset?: PayoutRecipientAsset;
}