import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsEnum, IsOptional, IsString, IsTimeZone, IsUUID } from 'class-validator';

export enum AnalyticsInterval {
  HOUR = 'hour',
  DAY = 'day',
  WEEK = 'week',
  MONTH = 'month',
}

export enum AnalyticsGroupBy {
  STATUS = 'status',
  CURRENCY = 'currency',
  PAYMENT_LINK = 'paymentLink',
  SOURCE = 'source',
}

export class GetPaymentAnalyticsDto {
  @ApiPropertyOptional({
    description: 'Start of the range (inclusive, ISO 8601). Defaults to 30 days before `to`.',
    example: '2026-03-01T00:00:00Z',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description: 'End of the range (exclusive, ISO 8601). Defaults to now.',
    example: '2026-04-01T00:00:00Z',
  })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ enum: AnalyticsInterval, default: AnalyticsInterval.DAY })
  @IsOptional()
  @IsEnum(AnalyticsInterval)
  interval?: AnalyticsInterval = AnalyticsInterval.DAY;

  @ApiPropertyOptional({ description: 'Only include payments in this currency', example: 'USDC' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  currency?: string;

  @ApiPropertyOptional({
    enum: AnalyticsGroupBy,
    description:
      'Split each bucket into one series per group. Use `source` to break down payment link views, completions and revenue by UTM/referral source (links without UTM data are grouped under `direct`).',
  })
  @IsOptional()
  @IsEnum(AnalyticsGroupBy)
  groupBy?: AnalyticsGroupBy;

  @ApiPropertyOptional({
    description:
      'Only include payment link traffic attributed to this source (e.g. `utm_source`, `ref`). Links without UTM data are grouped under `direct`.',
    example: 'twitter',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  source?: string;

  @ApiPropertyOptional({
    description: 'IANA timezone for bucket boundaries. Defaults to the merchant timezone setting, then UTC.',
    example: 'America/Sao_Paulo',
  })
  @IsOptional()
  @IsTimeZone()
  timezone?: string;

  @ApiPropertyOptional({
    description: 'Filter results to a storefront owned by the authenticated merchant.',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @IsOptional()
  @IsUUID('4')
  storefrontId?: string;
}
