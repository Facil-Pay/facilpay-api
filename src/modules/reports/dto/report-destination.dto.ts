import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsFQDN,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

// eslint-disable-next-line no-control-regex -- rejecting them is the point
const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f]*$/;

export class SftpDestinationDto {
  @ApiProperty({
    example: 'sftp.merchant.example',
    description: 'Public host name of the SFTP server',
  })
  @IsFQDN()
  host: string;

  @ApiPropertyOptional({ default: 22 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @ApiProperty({ example: 'facilpay' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  username: string;

  @ApiPropertyOptional({
    writeOnly: true,
    description: 'Required unless privateKey is given',
  })
  @ValidateIf((dto: SftpDestinationDto) => !dto.privateKey)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  password?: string;

  @ApiPropertyOptional({
    writeOnly: true,
    description: 'PEM or OpenSSH private key',
  })
  @IsOptional()
  @IsString()
  @MaxLength(16384)
  privateKey?: string;

  @ApiPropertyOptional({
    writeOnly: true,
    description: 'Passphrase of privateKey',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  passphrase?: string;

  @ApiProperty({
    example: 'SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8',
    description:
      'Pinned host key fingerprint, as printed by `ssh-keygen -lf`. Uploads stop if the server presents another key.',
  })
  @Matches(/^SHA256:[A-Za-z0-9+/]{43}=?$/, {
    message: 'hostKeyFingerprint must look like SHA256:<43 base64 characters>',
  })
  hostKeyFingerprint: string;

  @ApiPropertyOptional({
    default: '.',
    example: '/reports',
    description: 'Existing directory to upload to',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  @Matches(NO_CONTROL_CHARACTERS)
  directory?: string;
}

export class S3DestinationDto {
  @ApiProperty({ example: 'merchant-finance-reports' })
  @Matches(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, {
    message: 'bucket must be a valid S3 bucket name',
  })
  bucket: string;

  @ApiProperty({ example: 'eu-west-1' })
  @Matches(/^[a-z]{2}(-[a-z]+)+-\d$/, {
    message: 'region must be a valid AWS region',
  })
  region: string;

  @ApiPropertyOptional({ example: 'facilpay/reports' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  @Matches(NO_CONTROL_CHARACTERS)
  prefix?: string;

  @ApiProperty({
    writeOnly: true,
    description: 'Access key of an IAM user limited to s3:PutObject',
  })
  @Matches(/^[A-Z0-9]{16,128}$/, {
    message: 'accessKeyId must be a valid AWS access key ID',
  })
  accessKeyId: string;

  @ApiProperty({ writeOnly: true })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  secretAccessKey: string;
}
