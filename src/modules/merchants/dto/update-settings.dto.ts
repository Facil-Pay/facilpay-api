import { ValidateNested } from 'class-validator';
import { LateFeeDto } from '../../invoices/dto/invoice.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsBoolean, IsArray, IsInt, Min, Max, ArrayMinSize, ArrayMaxSize, IsTimeZone, IsObject, IsNumber, ValidateIf, IsString, MaxLength, Matches } from 'class-validator';
import { Type, Transform } from 'class-transformer';

export class UpdateSettingsDto {
  @ApiPropertyOptional({ type: LateFeeDto, nullable: true })
  @IsOptional() @ValidateNested() @Type(() => LateFeeDto)
  lateFee?: LateFeeDto | null;

  @ApiPropertyOptional({ default: false })
  @ValidateIf((_object, value) => value !== undefined) @IsBoolean()
  invoiceApprovalRequired?: boolean;

  @ApiPropertyOptional({ nullable: true, minimum: 0, description: 'Approval required strictly above this amount, in invoice currency. Null applies to all amounts.' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(9999999999.99)
  invoiceApprovalThreshold?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 8, maximum: 3650, description: 'Revoke inactive API keys after this many days; null disables (default).' })
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsInt()
  @Min(8)
  @Max(3650)
  apiKeyInactivityDays?: number | null;

  @ApiPropertyOptional({ default: false, description: 'Require TOTP or a passkey for every team member. Owner must enroll first.' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  @Transform(({ obj }) => obj.require2fa)
  require2fa?: boolean;

  @ApiPropertyOptional({ default: true, description: 'Allow team members to trust a device and skip 2FA on it for 30 days. Set false (typically with require2fa) to always prompt for the second factor.' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  @Transform(({ obj }) => obj.allowTrustedDevices)
  allowTrustedDevices?: boolean;

  @ApiPropertyOptional({ description: 'Expire inactive sessions after this many minutes. Null disables idle expiration.', nullable: true, minimum: 1, maximum: 43200 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(43200)
  idleSessionTimeoutMinutes?: number | null;

  @ApiPropertyOptional({ description: 'Enable or disable invoice reminders', default: true })
  @IsOptional()
  @IsBoolean()
  remindersEnabled?: boolean;

  @ApiPropertyOptional({
    description: 'Days relative to due date to send reminders (negative = before, 0 = on due date, positive = after)',
    example: [-3, 0, 7],
    isArray: true,
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @IsInt({ each: true })
  @Min(-30, { each: true })
  @Max(30, { each: true })
  reminderOffsets?: number[];

  @ApiPropertyOptional({
    description: 'IANA timezone used to bucket analytics',
    example: 'America/Sao_Paulo',
  })
  @IsOptional()
  @IsTimeZone()
  timezone?: string;

  @ApiPropertyOptional({
    description:
      'Enable per-payment Stellar muxed (M-address) deposit addresses for this merchant. ' +
      'When enabled, new payments receive a unique deposit address that matches incoming deposits without a memo.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  muxedAccountsEnabled?: boolean;

  @ApiPropertyOptional({
    description:
      'Per-currency refund approval thresholds. Refunds above the amount require a second user to approve. ' +
      'Pass null to disable. Example: { "USD": 500, "EUR": 450 }',
    example: { USD: 500, EUR: 450 },
  })
  @IsOptional()
  @IsObject()
  refundApprovalThresholds?: Record<string, number> | null;

  @ApiPropertyOptional({
    description:
      'Template used to render the Stellar memo attached to payments. ' +
      'Supported placeholders: {paymentId}, {invoiceNumber}, {reference}. ' +
      'The rendered memo must fit within Stellar\'s 28-byte text memo limit. ' +
      'Pass null to disable templated memos.',
    example: 'INV-{invoiceNumber}',
    nullable: true,
    maxLength: 28,
  })
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString()
  @MaxLength(28)
  @Matches(/^[^{}]*(\{(paymentId|invoiceNumber|reference)\}[^{}]*)*$/, {
    message:
      'memoTemplate may only contain the placeholders {paymentId}, {invoiceNumber} and {reference}',
  })
  memo?: string | null;
}