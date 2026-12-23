import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import type { CustomerAddressType } from '../entities/customer-address.entity';

export class CreateCustomerAddressDto {
  @IsIn(['billing', 'shipping'])
  @ApiProperty({ enum: ['billing', 'shipping'] })
  type: CustomerAddressType;

  @IsBoolean()
  @IsOptional()
  @ApiPropertyOptional({ default: false })
  isDefault?: boolean;

  @IsString()
  @MaxLength(255)
  @ApiProperty({ example: '123 Main St' })
  line1: string;

  @IsString()
  @MaxLength(255)
  @IsOptional()
  @ApiPropertyOptional({ example: 'Suite 400' })
  line2?: string;

  @IsString()
  @MaxLength(120)
  @ApiProperty({ example: 'Lagos' })
  city: string;

  @IsString()
  @MaxLength(120)
  @IsOptional()
  @ApiPropertyOptional({ example: 'LA' })
  state?: string;

  @IsString()
  @MaxLength(32)
  @IsOptional()
  @ApiPropertyOptional({ example: '100001' })
  postalCode?: string;

  @IsString()
  @Length(2, 2)
  @Matches(/^[A-Z]{2}$/, {
    message: 'country must be a valid ISO 3166-1 alpha-2 code (e.g. US, NG, GB)',
  })
  @ApiProperty({ example: 'NG', description: 'ISO 3166-1 alpha-2 country code' })
  country: string;
}
