import {
  ApiProperty,
  ApiPropertyOptional,
  PartialType,
} from '@nestjs/swagger';
import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsArray,
  ValidateNested,
  IsInt,
  IsPositive,
  Min,
  MaxLength,
  IsUrl,
  IsEmail,
  Max,
  IsBoolean,
  ArrayMaxSize,
  ArrayUnique,
  IsIn,
  IsUUID,
} from 'class-validator';
import { Type } from 'class-transformer';
import { IsISO4217CurrencyCode } from '../../../common/validators/is-iso4217-currency-code.validator';

export class AdjustableQuantityDto {
  @ApiProperty({
    description: 'Whether the buyer can adjust the quantity of this line item',
    example: true,
  })
  @IsBoolean()
  enabled: boolean;

  @ApiPropertyOptional({
    description: 'Minimum quantity the buyer can select',
    example: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  min?: number;

  @ApiPropertyOptional({
    description: 'Maximum quantity the buyer can select',
    example: 10,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  max?: number;
}

export class LineItemDto {
  @ApiPropertyOptional({
    description: 'Product ID from catalog',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @IsOptional()
  @IsString()
  productId?: string;

  @ApiPropertyOptional({ description: 'Item name. Optional if productId is provided.', example: 'Product 1' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ description: 'Item description', example: 'A great product' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty({ description: 'Quantity', example: 2 })
  @IsInt()
  @IsPositive()
  quantity: number;

  @ApiPropertyOptional({
    description: 'Unit amount in smallest currency unit. Optional if productId is provided.',
    example: 1000,
  })
  @IsOptional()
  @IsInt()
  @IsPositive()
  @Min(1)
  unitAmount?: number;

  @ApiPropertyOptional({
    description: 'Quantity adjustment rules for this line item on hosted checkout',
    type: AdjustableQuantityDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AdjustableQuantityDto)
  adjustableQuantity?: AdjustableQuantityDto;
}

export class CreateCheckoutSessionDto {
  @ApiPropertyOptional({
    description: 'Storefront to associate with this checkout session.',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @IsOptional()
  @IsUUID('4')
  storefrontId?: string;

  @ApiProperty({
    description: 'Line items for the checkout session',
    type: [LineItemDto],
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => LineItemDto)
  lineItems: LineItemDto[];

  @ApiProperty({ description: 'Currency code (ISO 4217)', example: 'USD' })
  @IsString()
  @IsISO4217CurrencyCode({ supportedOnly: true })
  currency: string;

  @ApiPropertyOptional({ description: 'Customer ID from merchant system', example: 'cus_123' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  customerId?: string;

  @ApiPropertyOptional({ description: 'Customer email', example: 'customer@example.com' })
  @IsOptional()
  @IsEmail()
  customerEmail?: string;

  @ApiProperty({ description: 'Success redirect URL', example: 'https://example.com/success' })
  @IsString()
  @IsUrl()
  successUrl: string;

  @ApiProperty({ description: 'Cancel redirect URL', example: 'https://example.com/cancel' })
  @IsString()
  @IsUrl()
  cancelUrl: string;

  @ApiPropertyOptional({
    description: 'Coupon code to apply. Validated against the session currency and amount.',
    example: 'SPRING10',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  couponCode?: string;

  @ApiPropertyOptional({ description: 'Session expiry in minutes', example: 30, default: 30 })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(1440) // Max 24 hours
  expiresInMinutes?: number;

  @ApiPropertyOptional({
    description: 'Product IDs to suggest as cross-sell items at checkout',
    type: [String],
    example: ['123e4567-e89b-12d3-a456-426614174000'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsString({ each: true })
  crossSellProductIds?: string[];

  @ApiPropertyOptional({
    description: 'Locale for hosted checkout UI strings. Use "auto" to detect from Accept-Language.',
    example: 'en',
    default: 'en',
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  @IsIn(['auto', 'en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'ja', 'zh'])
  locale?: string;
}

export class AddCheckoutLineItemDto {
  @ApiProperty({
    description: 'Product ID to add to the checkout session',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @IsString()
  @IsNotEmpty()
  productId: string;

  @ApiPropertyOptional({
    description: 'Quantity to add. Defaults to 1.',
    example: 1,
    default: 1,
  })
  @IsOptional()
  @IsInt()
  @IsPositive()
  @Min(1)
  quantity?: number;
}

export class UpdateLineItemQuantityDto {
  @ApiProperty({
    description: 'New quantity for the line item',
    example: 3,
  })
  @IsInt()
  @IsPositive()
  @Min(1)
  quantity: number;
}

export class ApplyCheckoutCouponDto {
  @ApiProperty({ description: 'Coupon code to apply to the session', example: 'SPRING10' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  couponCode: string;
}

export class UpdateCheckoutSessionDto extends PartialType(CreateCheckoutSessionDto) {}

export class CheckoutSessionResponseDto {
  @ApiProperty({ description: 'Session public ID for URLs' })
  publicId: string;

  @ApiProperty({ description: 'Full checkout URL for payer' })
  checkoutUrl: string;

  @ApiProperty({ description: 'Session status' })
  status: string;

  @ApiProperty({ description: 'Session expiry time' })
  expiresAt: Date;

  @ApiProperty({ description: 'Total amount in smallest currency unit' })
  total: number;

  @ApiProperty({ description: 'Currency code' })
  currency: string;
}

export class PublicCheckoutSessionDto {
  @ApiProperty({ description: 'Merchant display name' })
  merchantDisplayName: string;

  @ApiProperty({ description: 'Merchant logo URL' })
  merchantLogo: string | null;

  @ApiProperty({ description: 'Primary brand color' })
  primaryColor: string;

  @ApiPropertyOptional({ description: 'Storefront support email', nullable: true })
  supportEmail: string | null;

  @ApiPropertyOptional({ description: 'Storefront support URL', nullable: true })
  supportUrl: string | null;

  @ApiProperty({ description: 'Line items' })
  lineItems: LineItemDto[];

  @ApiProperty({ description: 'Subtotal before discount, formatted' })
  subtotalFormatted: string;

  @ApiProperty({ description: 'Coupon discount, formatted' })
  discountFormatted: string;

  @ApiProperty({ description: 'Applied coupon code', nullable: true })
  couponCode: string | null;

  @ApiProperty({ description: 'Total amount formatted' })
  totalFormatted: string;

  @ApiProperty({ description: 'Session status' })
  status: string;

  @ApiProperty({ description: 'Whether session is expired' })
  isExpired: boolean;

  @ApiProperty({ description: 'Success URL' })
  successUrl: string;

  @ApiProperty({ description: 'Cancel URL' })
  cancelUrl: string;

  @ApiProperty({
    description: 'Suggested cross-sell products with prices',
    type: [Object],
    required: false,
  })
  crossSellProducts?: Array<{
    id: string;
    name: string;
    description?: string | null;
    unitAmount: number;
    currency: string;
    imageUrl?: string | null;
  }>;

  @ApiProperty({ description: 'Resolved locale for hosted checkout UI strings', example: 'en' })
  locale: string;

  @ApiProperty({
    description: 'Translated hosted checkout UI strings',
    type: Object,
    example: { payNow: 'Pay now', total: 'Total' },
  })
  uiStrings: Record<string, string>;
}
