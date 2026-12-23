import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { RiskReviewStatus } from '../merchant-risk-review.entity';
import { RiskRule } from '../risk-rules';

export class ListRiskReviewsDto {
  @ApiPropertyOptional({
    enum: RiskReviewStatus,
    description:
      'Filter by status. Omit to list the active queue (OPEN and ESCALATED).',
  })
  @IsOptional()
  @IsEnum(RiskReviewStatus)
  status?: RiskReviewStatus;

  @ApiPropertyOptional({
    enum: RiskRule,
    description: 'Filter by the rule that raised the flag.',
  })
  @IsOptional()
  @IsEnum(RiskRule)
  rule?: RiskRule;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter by merchant.' })
  @IsOptional()
  @IsUUID()
  merchantId?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 25, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 25;
}
