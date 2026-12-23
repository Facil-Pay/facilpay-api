import { IsEmail, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ForgotPasswordDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: 'Please provide a valid email address' })
  @IsNotEmpty()
  @ApiProperty({
    description: 'Email address of the account to reset',
    example: 'user@example.com',
  })
  email: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({
    description:
      'reCAPTCHA token from the client. Required when CAPTCHA verification is enabled.',
    example: '03AGdBq27X...',
  })
  captchaToken?: string;
}
