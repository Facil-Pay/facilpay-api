import { BadRequestException } from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  KeyObject,
  randomBytes,
  X509Certificate,
} from 'crypto';

/** Env var holding the secret used to encrypt client private keys at rest. */
export const CLIENT_CERT_ENCRYPTION_KEY_ENV =
  'WEBHOOK_CLIENT_CERT_ENCRYPTION_KEY';

export const MAX_CERTIFICATE_PEM_LENGTH = 32_768;
export const MAX_PRIVATE_KEY_PEM_LENGTH = 16_384;
const MAX_CHAIN_LENGTH = 5;

// Base64 body only: keeps matching linear and rejects anything that isn't PEM.
const CERTIFICATE_BLOCK =
  /-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----/g;
const PRIVATE_KEY_BLOCK =
  /^-----BEGIN ((?:RSA |EC |ENCRYPTED )?PRIVATE KEY)-----\r?\n[\s\S]*\r?\n-----END \1-----$/;

export interface ParsedClientCertificate {
  /** Leaf certificate first, then any intermediates, normalised PEM. */
  certificatePem: string;
  /** Unencrypted PKCS#8 PEM; encrypt with {@link encryptClientPrivateKey} before storing. */
  privateKeyPem: string;
  fingerprintSha256: string;
  subject: string;
  issuer: string;
  serialNumber: string;
  notBefore: Date;
  notAfter: Date;
}

export function isClientCertEncryptionConfigured(): boolean {
  return Boolean(process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV]);
}

function encryptionKey(): Buffer {
  const secret = process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV];
  if (!secret) {
    throw new Error(
      `${CLIENT_CERT_ENCRYPTION_KEY_ENV} is required to store webhook client certificates`,
    );
  }
  return createHash('sha256').update(secret).digest();
}

/** AES-256-GCM envelope: `v1:<iv>:<tag>:<ciphertext>`, all base64. */
export function encryptClientPrivateKey(pem: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(pem, 'utf8'), cipher.final()]);
  return [
    'v1',
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    data.toString('base64'),
  ].join(':');
}

export function decryptClientPrivateKey(value: string): string {
  const [version, iv, tag, data] = value.split(':');
  if (version !== 'v1' || !iv || !tag || !data) {
    throw new Error('Unsupported webhook client key envelope');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    encryptionKey(),
    Buffer.from(iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function parseCertificateChain(input: string): X509Certificate[] {
  const text = input.trim();
  if (text.length === 0 || text.length > MAX_CERTIFICATE_PEM_LENGTH) {
    throw new BadRequestException(
      'certificate must be a PEM-encoded X.509 certificate',
    );
  }
  const blocks = [...text.matchAll(CERTIFICATE_BLOCK)].map((match) => match[0]);
  const leftover = text.replace(CERTIFICATE_BLOCK, '').trim();
  if (blocks.length === 0 || leftover.length > 0) {
    throw new BadRequestException(
      'certificate must be a PEM-encoded X.509 certificate',
    );
  }
  if (blocks.length > MAX_CHAIN_LENGTH) {
    throw new BadRequestException(
      `certificate chain may contain at most ${MAX_CHAIN_LENGTH} certificates`,
    );
  }
  return blocks.map((block) => {
    try {
      return new X509Certificate(block);
    } catch {
      throw new BadRequestException(
        'certificate is not a valid PEM-encoded X.509 certificate',
      );
    }
  });
}

function parsePrivateKey(input: string, passphrase?: string): KeyObject {
  const text = input.trim();
  if (
    text.length === 0 ||
    text.length > MAX_PRIVATE_KEY_PEM_LENGTH ||
    !PRIVATE_KEY_BLOCK.test(text)
  ) {
    throw new BadRequestException(
      'privateKey must be a PEM-encoded private key',
    );
  }
  try {
    return createPrivateKey({
      key: text,
      format: 'pem',
      ...(passphrase ? { passphrase } : {}),
    });
  } catch {
    const encrypted = /ENCRYPTED/.test(text);
    throw new BadRequestException(
      encrypted && !passphrase
        ? 'privateKey is encrypted; provide its passphrase'
        : 'privateKey is not a valid PEM-encoded private key, or the passphrase is wrong',
    );
  }
}

/**
 * Validates an uploaded client certificate and key. Rejects anything that is
 * not PEM, a key that does not match the certificate, and expired certificates.
 */
export function parseClientCertificate(
  certificate: string,
  privateKey: string,
  passphrase?: string,
  now: Date = new Date(Date.now()),
): ParsedClientCertificate {
  if (typeof certificate !== 'string' || typeof privateKey !== 'string') {
    throw new BadRequestException(
      'certificate and privateKey must be PEM strings',
    );
  }
  const chain = parseCertificateChain(certificate);
  const key = parsePrivateKey(privateKey, passphrase);
  const leaf = chain[0];

  if (key.type !== 'private' || !leaf.checkPrivateKey(key)) {
    throw new BadRequestException('privateKey does not match the certificate');
  }

  const notBefore = new Date(leaf.validFrom);
  const notAfter = new Date(leaf.validTo);
  if (Number.isNaN(notBefore.getTime()) || Number.isNaN(notAfter.getTime())) {
    throw new BadRequestException(
      'certificate has an unreadable validity period',
    );
  }
  if (notAfter <= now) {
    throw new BadRequestException('certificate has expired');
  }

  return {
    certificatePem:
      chain.map((cert) => cert.toString().trim()).join('\n') + '\n',
    privateKeyPem: key.export({ type: 'pkcs8', format: 'pem' }).toString(),
    fingerprintSha256: leaf.fingerprint256,
    subject: leaf.subject,
    issuer: leaf.issuer,
    serialNumber: leaf.serialNumber,
    notBefore,
    notAfter,
  };
}
