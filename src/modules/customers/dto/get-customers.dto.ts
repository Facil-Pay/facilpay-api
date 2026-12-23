import { ApiPropertyOptional   @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description: 'Filter by marketing consent status',
    enum: ['unknown', 'granted', 'revoked'],
  })
  marketingConsent?: 'unknown' | 'granted' | 'revoked';
} from '@nestjs/swagger';
import { Type   @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description: 'Filter by marketing consent status',
    enum: ['unknown', 'granted', 'revoked'],
  })
  marketingConsent?: 'unknown' | 'granted' | 'revoked';
} from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description: 'Filter by marketing consent status',
    enum: ['unknown', 'granted', 'revoked'],
  })
  marketingConsent?: 'unknown' | 'granted' | 'revoked';
} from 'class-validator';

export class GetCustomersDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  @ApiPropertyOptional({ default: 1, minimum: 1   @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description: 'Filter by marketing consent status',
    enum: ['unknown', 'granted', 'revoked'],
  })
  marketingConsent?: 'unknown' | 'granted' | 'revoked';
})
  page: number = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100   @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description: 'Filter by marketing consent status',
    enum: ['unknown', 'granted', 'revoked'],
  })
  marketingConsent?: 'unknown' | 'granted' | 'revoked';
})
  limit: number = 20;

  @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description:
      'Case-insensitive partial match against customer email or name',
    example: 'jane',
    @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description: 'Filter by marketing consent status',
    enum: ['unknown', 'granted', 'revoked'],
  })
  marketingConsent?: 'unknown' | 'granted' | 'revoked';
})
  search?: string;

  @IsString()
  @MaxLength(50)
  @IsOptional()
  @ApiPropertyOptional({
    description:
      'Only return customers carrying this tag (matched case-insensitively)',
    example: 'vip',
    maxLength: 50,
    @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description: 'Filter by marketing consent status',
    enum: ['unknown', 'granted', 'revoked'],
  })
  marketingConsent?: 'unknown' | 'granted' | 'revoked';
})
  tag?: string;

  @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description: 'Sort field (createdAt or lifetimeValue)',
    enum: ['createdAt', 'lifetimeValue'],
    default: 'createdAt',
  })
  sortBy?: 'createdAt' | 'lifetimeValue';

  @IsString()
  @IsOptional()
  @ApiPropertyOptional({
    description: 'Sort direction',
    enum: ['ASC', 'DESC'],
    default: 'DESC',
  })
  sortOrder?: 'ASC' | 'DESC';
}
