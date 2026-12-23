import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import {
  MAX_CERTIFICATE_PEM_LENGTH,
  MAX_PRIVATE_KEY_PEM_LENGTH,
} from '../client-certificate-crypto';

export class UploadClientCertificateDto {
  @ApiProperty({
    description:
      'PEM-encoded X.509 client certificate. Intermediate certificates may follow the leaf certificate.',
    example:
      '-----BEGIN CERTIFICATE-----\nMIIDXzCCAkegAwIBAgIU...\n-----END CERTIFICATE-----',
    maxLength: MAX_CERTIFICATE_PEM_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_CERTIFICATE_PEM_LENGTH)
  certificate: string;

  @ApiProperty({
    description:
      'PEM-encoded private key matching the certificate (PKCS#8, PKCS#1 RSA or SEC1 EC). Stored encrypted and never returned.',
    example:
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC...\n-----END PRIVATE KEY-----',
    maxLength: MAX_PRIVATE_KEY_PEM_LENGTH,
    writeOnly: true,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PRIVATE_KEY_PEM_LENGTH)
  privateKey: string;

  @ApiPropertyOptional({
    description:
      'Passphrase for an encrypted (`ENCRYPTED PRIVATE KEY`) key. Used once to decrypt the key and never stored.',
    writeOnly: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  passphrase?: string;
}
