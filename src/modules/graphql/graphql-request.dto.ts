import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class GraphqlRequestDto {
  @ApiProperty({
    description: 'GraphQL query document. Only queries are supported.',
    example:
      'query Dashboard($limit: Int) { payments(limit: $limit) { total data { id amount customer { email } refunds { amount } } } }',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20_000)
  query: string;

  @ApiPropertyOptional({ type: Object, example: { limit: 20 } })
  @IsOptional()
  @IsObject()
  variables?: Record<string, unknown> | null;

  @ApiPropertyOptional({
    description: 'Required when the document has several operations.',
  })
  @IsOptional()
  @IsString()
  operationName?: string | null;

  /** Sent by some clients; accepted and ignored. */
  @ApiPropertyOptional({
    type: Object,
    description: 'Accepted for client compatibility and ignored.',
  })
  @IsOptional()
  @IsObject()
  extensions?: Record<string, unknown> | null;
}
