import {
  IsNumber,
  IsString,
  IsNotEmpty,
  IsOptional,
  IsUrl,
  IsEmail,
  Min,
  MaxLength,
  IsPositive,
  IsObject,
  IsInt,
  IsUUID,
  IsArray,
  IsBoolean,
  IsDateString,
  ArrayMinSize,
  ValidateNested,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsISO4217CurrencyCode } from '../../../common/validators/is-iso4217-currency-code.validator';
import { CreatePaymentSplitDto } from './create-payment-split.dto';
import { IsPaymentMetadata } from './payment-metadata.validator';
import {
  registerDecorator,
  ValidationOptions,
  ValidationArguments,
} from 'class-validator';

function IsSplitsSumTo100(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isSplitsSumTo100',
      target: (object as any).constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown, _args: ValidationArguments) {
          if (value === undefined || value === null) return true;
          if (!Array.isArray(value) || value.length === 0) return false;
          const total = value.reduce(
            (sum, split) =>
              sum + Number((split as { percentage?: number }).percentage ?? 0),
            0,
          );
          return Math.abs(total - 100) < 0.01;
        },
        defaultMessage(_args: ValidationArguments) {
          return 'splits percentages must sum to exactly 100';
        },
      },
    });
  };
}

function IsAmountWithinConfiguredLimits(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isAmountWithinConfiguredLimits',
      target: (object as any).constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          if (
            value === undefined ||
            value === null ||
            typeof value !== 'number'
          ) {
            return true;
          }
          const min = Number(process.env.PAYMENT_MIN_AMOUNT ?? 0);
          const max = Number(
            process.env.PAYMENT_MAX_AMOUNT ?? Number.MAX_SAFE_INTEGER,
          );
          return (
            (min ? value >= min : true) &&
            (max !== Number.MAX_SAFE_INTEGER ? value <= max : true)
          );
        },
        defaultMessage() {
          const min = Number(process.env.PAYMENT_MIN_AMOUNT ?? 0);
          const max = Number(
            process.env.PAYMENT_MAX_AMOUNT ?? Number.MAX_SAFE_INTEGER,
          );
          const parts = [] as string[];
          if (min) parts.push(`minimum ${min}`);
          if (max !== Number.MAX_SAFE_INTEGER) parts.push(`maximum ${max}`);
          return `Amount must be within the configured payment limits (${parts.join(' and ')})`;
        },
      },
    });
  };
}

export class CreatePaymentDto {
  @IsNumber()
  @IsNotEmpty()
  @IsPositive({ message: 'Amount must be a positive number' })
  @IsAmountWithinConfiguredLimits()
  @Min(0.01, { message: 'Amount must be at least 0.01' })
  @ApiProperty({
    description: 'Payment amount (must be positive)',
    example: 100.5,
    minimum: 0.01,
  })
  amount: number;

  @IsString()
  @IsNotEmpty({ message: 'Currency is required' })
  @ApiProperty({
    description:
      'Currency code (ISO 4217). Must be supported by this API instance.',
    example: 'USD',
    maxLength: 3,
  })
  @IsISO4217CurrencyCode({ supportedOnly: true })
  currency: string;

  @IsString()
  @IsOptional()
  @MaxLength(500, { message: 'Description must not exceed 500 characters' })
  @ApiPropertyOptional({
    description: 'Optional payment description',
    example: 'Payment for order #12345',
    maxLength: 500,
  })
  description?: string;

  @IsUrl({}, { message: 'callbackUrl must be a valid URL' })
  @IsOptional()
  @ApiPropertyOptional({
    description:
      'URL to receive outbound webhook notifications on payment status changes',
    example: 'https://merchant.example.com/webhooks/payment',
    maxLength: 2048,
  })
  callbackUrl?: string;

  @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description:
      'ID of the merchant this payment belongs to. Used to apply merchant-specific rules such as geo-restrictions.',
    example: 'abc123-merchant-uuid',
  })
  merchantId?: string;

  @IsUUID('4')
  @IsOptional()
  @ApiPropertyOptional({
    description: 'Storefront to associate with this payment. Must belong to the payment merchant.',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  storefrontId?: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  @ApiPropertyOptional({
    description: 'ID of the customer associated with this payment',
    example: 'cust_456',
    maxLength: 200,
  })
  customerId?: string;

  @IsEmail()
  @IsOptional()
  @ApiPropertyOptional({
    description: 'Email address of the merchant for notifications',
    example: 'merchant@example.com',
  })
  merchantEmail?: string;

  @IsEmail()
  @IsOptional()
  @ApiPropertyOptional({
    description: 'Email address of the payer for notifications',
    example: 'payer@example.com',
  })
  payerEmail?: string;

  @IsUUID('4', { message: 'customerId must be a valid UUID' })
  @IsOptional()
  @ApiPropertyOptional({
    description:
      'ID of a customer owned by the authenticated merchant. When provided, the payment merchant is set to the customer owner.',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  customerId?: string;

  @IsObject()
  @IsPaymentMetadata()
  @IsOptional()
  @ApiPropertyOptional({
    description:
      'Arbitrary key-value metadata. Max 20 keys, each value max 500 characters.',
    example: { orderId: 'order_123', customerId: 'cust_456' },
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  metadata?: Record<string, string>;

  @IsInt()
  @IsPositive({ message: 'expiresIn must be a positive number of seconds' })
  @IsOptional()
  @ApiPropertyOptional({
    description:
      'Number of seconds until this payment expires if still PENDING. Defaults to the global default expiry (30 minutes) when omitted.',
    example: 1800,
  })
  expiresIn?: number;

  @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description:
      'ID of the payment link this payment was created from, if any. Used to track the link\'s completion count.',
    example: 'abc123-link-uuid',
  })
  paymentLinkId?: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'splits must contain at least one recipient' })
  @ValidateNested({ each: true })
  @Type(() => CreatePaymentSplitDto)
  @IsSplitsSumTo100()
  @IsOptional()
  @ApiPropertyOptional({
    description:
      'Optional list of recipients to automatically split and distribute this payment to via Stellar once completed. Percentages must sum to exactly 100.',
    type: [CreatePaymentSplitDto],
  })
  splits?: CreatePaymentSplitDto[];

  @IsOptional()
  @IsDateString({}, { message: 'dueDate must be a valid ISO 8601 date string' })
  @ApiPropertyOptional({
    description: 'Invoice due date for reminder system (ISO 8601)',
    example: '2026-02-01T00:00:00.000Z',
  })
  dueDate?: string;

  @IsString()
  @IsOptional()
  @MaxLength(64)
  @ApiPropertyOptional({ description: 'Coupon code applied to a payment-link checkout', example: 'SPRING25' })
  couponCode?: string;

  @IsOptional()
  @IsBoolean({ message: 'remindersEnabled must be a boolean' })
  @ApiPropertyOptional({
    description: 'Whether to send payment reminders (default: true)',
    default: true,
  })
  remindersEnabled?: boolean;
}
