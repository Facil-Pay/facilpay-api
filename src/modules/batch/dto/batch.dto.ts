import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { MAX_BATCH_REQUESTS } from '../../../common/batch/batch-context';

export const BATCH_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type BatchMethod = (typeof BATCH_METHODS)[number];

export class BatchSubRequestDto {
  @ApiPropertyOptional({
    description: 'Client reference echoed in the matching response',
    example: 'create-order-1',
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  id?: string;

  @ApiProperty({ enum: BATCH_METHODS, example: 'POST' })
  @IsIn(BATCH_METHODS)
  method: BatchMethod;

  @ApiProperty({
    description:
      'Path below /v1/, including any query string. /v1/batch is rejected.',
    example: '/v1/payments',
    maxLength: 2048,
  })
  @IsString()
  @MaxLength(2048)
  path: string;

  @ApiPropertyOptional({
    description: 'JSON body for the sub-request',
    type: 'object',
    additionalProperties: true,
    example: { amount: 100, currency: 'USD' },
  })
  @IsOptional()
  body?: unknown;

  @ApiPropertyOptional({
    description:
      'Sent as the Idempotency-Key header of this sub-request. Must be unique within the batch.',
    example: 'order-1-attempt-1',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9._-]{1,255}$/, {
    message:
      'idempotencyKey must be 1-255 characters of letters, numbers, "-", "_" or "."',
  })
  idempotencyKey?: string;
}

export class BatchRequestDto {
  @ApiProperty({
    type: [BatchSubRequestDto],
    minItems: 1,
    maxItems: MAX_BATCH_REQUESTS,
    description: 'Sub-requests, run one after another in the given order',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_REQUESTS)
  @ValidateNested({ each: true })
  @Type(() => BatchSubRequestDto)
  requests: BatchSubRequestDto[];
}

export class BatchSubResponseDto {
  @ApiPropertyOptional({ example: 'create-order-1' })
  id?: string;

  @ApiProperty({ example: 201, description: 'HTTP status of this sub-request' })
  status: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'Selected response headers',
    example: { 'content-type': 'application/json; charset=utf-8' },
  })
  headers: Record<string, string>;

  @ApiProperty({
    description:
      'Parsed JSON, text for text responses, base64 for binary responses, or null when empty',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  body: unknown;

  @ApiPropertyOptional({
    enum: ['base64'],
    description: 'Present when body is base64-encoded binary data',
  })
  encoding?: 'base64';
}

export class BatchResponseDto {
  @ApiProperty({
    type: [BatchSubResponseDto],
    description: 'One entry per sub-request, in request order',
  })
  responses: BatchSubResponseDto[];
}
