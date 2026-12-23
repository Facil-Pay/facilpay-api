import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  IsEmail,
  IsFQDN,
  IsHexColor,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';

export class CreateStorefrontDto {
  @ApiProperty({ example: 'Acme Main Store' })
  @IsString()
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({ example: 'Acme' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  displayName?: string | null;

  @ApiPropertyOptional({ example: 'https://cdn.example.com/acme-logo.png' })
  @IsOptional()
  @IsUrl({ require_tld: true })
  @MaxLength(2048)
  logo?: string | null;

  @ApiPropertyOptional({ example: '#1a1a2e', default: '#1a1a2e' })
  @IsOptional()
  @IsHexColor()
  primaryColor?: string;

  @ApiPropertyOptional({ example: 'support@acme.example' })
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  supportEmail?: string | null;

  @ApiPropertyOptional({ example: 'https://acme.example/support' })
  @IsOptional()
  @IsUrl({ require_tld: true })
  @MaxLength(2048)
  supportUrl?: string | null;

  @ApiPropertyOptional({ example: 'Thank you for your business.' })
  @IsOptional()
  @IsString()
  receiptFooter?: string | null;

  @ApiPropertyOptional({ example: 'Payment is due within 30 days.' })
  @IsOptional()
  @IsString()
  invoiceFooter?: string | null;

  @ApiPropertyOptional({ example: 'US-TAX-123' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  taxId?: string | null;

  @ApiPropertyOptional({
    description: 'Custom domain to register. It will be used for hosted pages after DNS verification.',
    example: 'pay.acme.example',
  })
  @IsOptional()
  @IsFQDN({ require_tld: true })
  @MaxLength(255)
  customDomain?: string | null;
}

export class UpdateStorefrontDto extends PartialType(CreateStorefrontDto) {}
