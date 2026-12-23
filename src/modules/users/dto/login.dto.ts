import {
  IsBoolean,
  IsEmail,
  IsString,
  IsNotEmpty,
  IsOptional,
  MaxLength,
  MinLength,
  Matches,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class LoginDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: 'Please provide a valid email address' })
  @IsNotEmpty({ message: 'Email is required' })
  @MaxLength(255, { message: 'Email must not exceed 255 characters' })
  @ApiProperty({
    description: 'Registered email address.',
    example: 'jane.doe@example.com',
    maxLength: 255,
  })
  email: string;

  @IsString()
  @IsNotEmpty({ message: 'Password is required' })
  @MinLength(1, { message: 'Password cannot be empty' })
  @ApiProperty({
    description: 'Account password.',
    example: 'P@ssw0rd!',
  })
  password: string;

  @IsOptional()
  @IsString()
  @Matches(/^(\d{6}|[a-zA-Z0-9]{8,10})$/, {
    message: 'Two-factor code must be 6 digits or a valid backup code',
  })
  @ApiPropertyOptional({
    description:
      'Six-digit authenticator app code or backup code. Required when 2FA is enabled.',
    example: '123456',
  })
  twoFactorCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  @ApiPropertyOptional({
    description:
      'Stable client-generated device identifier for new-device alerts.',
    maxLength: 128,
  })
  deviceId?: string;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    description:
      'Send with twoFactorCode to trust this browser: on success a signed, httpOnly `fp_trusted_device` cookie is set and later logins from it skip 2FA for 30 days. Ignored when the merchant has disabled trusted devices.',
    example: true,
  })
  trustDevice?: boolean;
}
