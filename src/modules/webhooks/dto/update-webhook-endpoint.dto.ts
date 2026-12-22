import { IsUrl, IsArray, ArrayNotEmpty, IsEnum, ArrayUnique, IsOptional, IsBoolean, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { WEBHOOK_EVENT_TYPES, WebhookEventType } from '../entities/webhook-endpoint.entity';
import { SUPPORTED_API_VERSIONS, CURRENT_API_VERSION } from '../payload-serializers/registry';
import { WEBHOOK_PAYLOAD_STYLES } from '../payload-serializers/thin';
import type { WebhookPayloadStyle } from '../payload-serializers/thin';
import { WEBHOOK_SIGNATURE_SCHEMES, WebhookSignatureScheme } from '../webhook-signing';
import { IsObject } from 'class-validator';
import { IsIn, MaxLength } from 'class-validator';

export class UpdateWebhookEndpointDto {
  @IsOptional() @IsIn(['http', 'sqs', 'eventbridge'])
  @ApiPropertyOptional({ enum: ['http', 'sqs', 'eventbridge'] })
  destinationType?: 'http' | 'sqs' | 'eventbridge';

  @IsOptional() @IsString() @MaxLength(2048)
  @ApiPropertyOptional({ description: 'Replacement SQS queue or EventBridge bus ARN' })
  destinationArn?: string;

  @IsOptional() @IsString() @MaxLength(2048)
  @ApiPropertyOptional({ description: 'Replacement cross-account IAM role ARN' })
  roleArn?: string;

  @IsOptional()
  @IsObject()
  @ApiPropertyOptional({ description: 'Replacement custom headers; use {} to clear' })
  headers?: Record<string, string>;

  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true }, { message: 'url must be a valid HTTPS URL' })
  @ApiPropertyOptional({
    description: 'New HTTPS URL for this endpoint',
    example: 'https://merchant.example.com/webhooks/v2',
  })
  url?: string;

  @IsOptional()
  @IsArray()
  @ArrayNotEmpty({ message: 'At least one event type must be specified' })
  @ArrayUnique()
  @IsEnum(WEBHOOK_EVENT_TYPES, {
    each: true,
    message: `Each event must be one of: ${WEBHOOK_EVENT_TYPES.join(', ')}`,
  })
  @ApiPropertyOptional({
    description: 'Replacement set of event subscriptions',
    enum: WEBHOOK_EVENT_TYPES,
    isArray: true,
    example: ['payment.completed', 'refund.issued'],
  })
  events?: WebhookEventType[];

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    description: 'Enable or disable the endpoint without deleting it',
    example: false,
  })
  isActive?: boolean;

  @IsOptional()
  @IsString()
  @IsEnum(SUPPORTED_API_VERSIONS, {
    message: `apiVersion must be one of: ${SUPPORTED_API_VERSIONS.join(', ')}`,
  })
  @ApiPropertyOptional({
    description: `Upgrade the endpoint to a different payload version. Supported: ${SUPPORTED_API_VERSIONS.join(', ')}`,
    enum: SUPPORTED_API_VERSIONS,
    example: '2026-10-01',
  })
  apiVersion?: string;

  @IsOptional()
  @IsIn(WEBHOOK_SIGNATURE_SCHEMES, {
    message: `signatureScheme must be one of: ${WEBHOOK_SIGNATURE_SCHEMES.join(', ')}`,
  })
  @ApiPropertyOptional({
    description:
      'Switch how deliveries are signed. Existing endpoints stay on `hmac-sha256` unless changed.',
    enum: WEBHOOK_SIGNATURE_SCHEMES,
    default: 'hmac-sha256',
    example: 'ed25519',
  })
  signatureScheme?: WebhookSignatureScheme;

  @IsOptional()
  @IsIn(WEBHOOK_PAYLOAD_STYLES, {
    message: `payloadStyle must be one of: ${WEBHOOK_PAYLOAD_STYLES.join(', ')}`,
  })
  @ApiPropertyOptional({
    description:
      'Switch between `snapshot` and `thin` bodies. Applies to events fired after the change; retries and replays resend the stored body.',
    enum: WEBHOOK_PAYLOAD_STYLES,
    example: 'thin',
  })
  payloadStyle?: WebhookPayloadStyle;
}
