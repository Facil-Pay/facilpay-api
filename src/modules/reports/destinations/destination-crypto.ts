import { ServiceUnavailableException } from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'crypto';
import type { DestinationConfig } from './destination.types';

function key(): Buffer {
  const secret = process.env.REPORT_DESTINATION_ENCRYPTION_KEY;
  if (!secret) {
    throw new ServiceUnavailableException(
      'SFTP and S3 report destinations are not configured on this server',
    );
  }
  return createHash('sha256').update(secret).digest();
}

export function encryptDestination(config: DestinationConfig): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([
    cipher.update(JSON.stringify(config), 'utf8'),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), data]
    .map((part) => part.toString('base64'))
    .join('.');
}

export function decryptDestination(value: string): DestinationConfig {
  const [iv, tag, data] = value
    .split('.')
    .map((part) => Buffer.from(part, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', key(), iv, {
    authTagLength: 16,
  });
  decipher.setAuthTag(tag);
  return JSON.parse(
    Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8'),
  ) as DestinationConfig;
}
