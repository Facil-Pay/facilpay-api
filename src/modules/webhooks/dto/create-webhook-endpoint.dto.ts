import { IsUrl, IsArray, ArrayNotEmpty, IsEnum, ArrayUnique, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { WEBHOOK_EVENT_TYPES, WebhookEventType } from '../entities/webhook-endpoint.entity';
import { SUPPORTED_API_VERSIONS, CURRENT_API_VERSION } from '../payload-serializers/registry';
import { WEBHOOK_SIGNATURE_SCHEMES, type WebhookSignatureScheme } from '../webhook-signing';
import { FILTER_FIELD_NAMES, MAX_FILTER_LENGTH } from '../event-filter';
import { IsObject } from 'class-validator';
import { IsIn, ValidateIf, MaxLength } from 'class-validator';

export class CreateWebhookEndpointDto {
  @IsOptional()
  @IsIn(['http', 'sqs', 'eventbridge'])
  @ApiPropertyOptional({ enum: ['http', 'sqs', 'eventbridge'], default: 'http' })
  destinationType?: 'http' | 'sqs' | 'eventbridge';

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @ApiPropertyOptional({ description: 'SQS queue ARN or EventBridge event bus ARN' })
  destinationArn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @ApiPropertyOptional({ description: 'Cross-account IAM role ARN' })
  roleArn?: string;

  @IsOptional()
  @IsObject()
  @ApiPropertyOptional({ description: 'Custom static headers. Reserved transport and signature headers are rejected. Use {} to clear.' })
  headers?: Record<string, string>;

  @ValidateIf((dto) => !dto.destinationType || dto.destinationType === 'http' || dto.url !== undefined)
  @IsUrl({ protocols: ['https'], require_protocol: true }, { message: 'url must be a valid HTTPS URL' })
  @ApiPropertyOptional({
    description: 'Required for HTTP destinations; HTTPS URL that receives webhook POST requests',
    example: 'https://merchant.example.com/webhooks',
  })
  url?: string;

  @IsArray()
  @ArrayNotEmpty({ message: 'At least one event type must be specified' })
  @ArrayUnique()
  @IsEnum(WEBHOOK_EVENT_TYPES, {
    each: true,
    message: `Each event must be one of: ${WEBHOOK_EVENT_TYPES.join(', ')}`,
  })
  @ApiProperty({
    description: 'Event types this endpoint subscribes to',
    enum: WEBHOOK_EVENT_TYPES,
    isArray: true,
    example: ['payment.created', 'payment.completed'],
  })
  events: WebhookEventType[];

  @IsOptional()
  @IsString()
  @IsEnum(SUPPORTED_API_VERSIONS, {
    message: `apiVersion must be one of: ${SUPPORTED_API_VERSIONS.join(', ')}`,
  })
  @ApiPropertyOptional({
    description: `API version to use for payload serialisation. Defaults to ${CURRENT_API_VERSION}`,
    enum: SUPPORTED_API_VERSIONS,
    example: CURRENT_API_VERSION,
  })
  apiVersion?: string;

  @IsOptional()
  @IsIn(WEBHOOK_SIGNATURE_SCHEMES, {
    message: `signatureScheme must be one of: ${WEBHOOK_SIGNATURE_SCHEMES.join(', ')}`,
  })
  @ApiPropertyOptional({
    description:
      'How deliveries are signed. `hmac-sha256` (default) uses the endpoint secret; `ed25519` uses the platform key published at GET /v1/webhooks/public-keys.',
    enum: WEBHOOK_SIGNATURE_SCHEMES,
    default: 'hmac-sha256',
    example: 'ed25519',
  })
  signatureScheme?: WebhookSignatureScheme;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_FILTER_LENGTH)
  @ApiPropertyOptional({
    type: String,
    description:
      'Expression an event must match to be delivered: field, comparison, value, joined with AND/OR and parentheses. Fields: ' +
      FILTER_FIELD_NAMES.join(', ') +
      '. Other events are logged as skipped.',
    maxLength: MAX_FILTER_LENGTH,
    example: 'amount > 1000 AND currency = "USD"',
  })
  filter?: string;
}
