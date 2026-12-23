import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsOptional, IsString, Matches } from 'class-validator';

export class GetGeographyAnalyticsDto {
  @ApiPropertyOptional({
    description:
      'Start of the range (inclusive, ISO 8601). Defaults to 30 days before `to`.',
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

  @ApiPropertyOptional({
    description: 'Only include payments in this currency (case-insensitive).',
    example: 'USDC',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Matches(/^[A-Z0-9]{1,12}$/, {
    message: 'currency must be 1-12 letters or digits',
  })
  currency?: string;
}
