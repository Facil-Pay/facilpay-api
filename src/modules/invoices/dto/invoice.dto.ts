import {
  ArrayMinSize,
  ArrayMaxSize,
  IsInt,
  IsIn,
  IsArray,
  IsEmail,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsISO4217CurrencyCode } from '../../../common/validators/is-iso4217-currency-code.validator';

export class InvoiceLineItemDto {
  @IsString()
  @IsOptional()
  @MaxLength(500)
  @ApiPropertyOptional({
    description:
      'Line item description. If productId is provided, this is optional and defaults to the product name.',
    example: 'Consulting services',
  })
  description?: string;

  @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description:
      'Reference to a catalog product. When provided, unitPrice (if omitted) defaults to the product unitAmount at use time.',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  productId?: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @ApiProperty({ example: 2 })
  quantity: number;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @IsOptional()
  @ApiPropertyOptional({
    description:
      'Unit price in decimal currency units. Required if productId is not provided.',
    example: 125,
  })
  unitPrice?: number;
}

export class EarlyPaymentDiscountDto {
  @ApiProperty({ minimum: 0.01, maximum: 99.99, example: 2 })
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(99.99)
  percent: number;

  @ApiProperty({ minimum: 1, maximum: 3650, example: 10 })
  @IsInt() @Min(1) @Max(3650)
  days: number;
}

export class LateFeeDto {
  @ApiProperty({ enum: ['fixed', 'percentage'] })
  @IsIn(['fixed', 'percentage'])
  type: 'fixed' | 'percentage';

  @ApiProperty({ minimum: 0.01, description: 'Currency units for fixed fees, percent of invoice total otherwise.' })
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(999999)
  amount: number;

  @ApiProperty({ minimum: 0, maximum: 3650 })
  @IsInt() @Min(0) @Max(3650)
  graceDays: number;
}

export class CreateInvoiceDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsEmail({}, { each: true })
  @ApiPropertyOptional({ type: [String], maxItems: 5, description: 'Additional invoice recipients; duplicates removed case-insensitively.' })
  ccEmails?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsEmail({}, { each: true })
  @ApiPropertyOptional({ type: [String], maxItems: 5, description: 'Hidden invoice recipients; duplicates removed case-insensitively.' })
  bccEmails?: string[];

  @IsOptional() @ValidateNested() @Type(() => EarlyPaymentDiscountDto)
  @ApiPropertyOptional({ type: EarlyPaymentDiscountDto, nullable: true })
  earlyPaymentDiscount?: EarlyPaymentDiscountDto | null;

  @IsOptional() @ValidateNested() @Type(() => LateFeeDto)
  @ApiPropertyOptional({ type: LateFeeDto, nullable: true, description: 'Overrides merchant default. Null disables late fees.' })
  lateFee?: LateFeeDto | null;

  @IsEmail()
  @ApiProperty({ example: 'billing@example.com' })
  customerEmail: string;

  @IsString()
  @IsOptional()
  @MaxLength(255)
  @ApiPropertyOptional({ example: 'Acme Ltd' })
  customerName?: string;

  @IsString()
  @IsISO4217CurrencyCode({ supportedOnly: true })
  @ApiProperty({ example: 'USD' })
  currency: string;

  @IsISO8601()
  @ApiProperty({ example: '2026-12-31T00:00:00.000Z' })
  dueDate: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  @IsOptional()
  @ApiPropertyOptional({ example: 8.25, minimum: 0, maximum: 100 })
  taxRate?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => InvoiceLineItemDto)
  @ApiProperty({ type: [InvoiceLineItemDto] })
  lineItems: InvoiceLineItemDto[];

  @IsOptional()
  @IsUUID('4')
  @ApiPropertyOptional({
    description: 'Storefront to associate with this invoice.',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  storefrontId?: string;
}

export class UpdateInvoiceDto extends PartialType(CreateInvoiceDto) {}

export class PayInvoiceDto {
  @IsEmail()
  @IsOptional()
  @ApiPropertyOptional({ example: 'payer@example.com' })
  payerEmail?: string;
}
