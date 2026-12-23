import { BadRequestException } from '@nestjs/common';
import {
  CLIENT_CERT_ENCRYPTION_KEY_ENV,
  decryptClientPrivateKey,
  encryptClientPrivateKey,
  parseClientCertificate,
} from './client-certificate-crypto';
import {
  CLIENT_CERT_NOT_AFTER,
  CLIENT_CERT_PEM,
  CLIENT_CERT_SHA256_FINGERPRINT,
  CLIENT_ENCRYPTED_KEY_PEM,
  CLIENT_KEY_PASSPHRASE,
  CLIENT_KEY_PEM,
  OTHER_KEY_PEM,
} from '../../../test/fixtures/mtls-client-certificate';

function expectBadRequest(fn: () => unknown, message: RegExp) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).message).toMatch(message);
    return;
  }
  throw new Error('expected a BadRequestException');
}

describe('parseClientCertificate', () => {
  it('accepts a matching certificate and key and extracts metadata', () => {
    const parsed = parseClientCertificate(CLIENT_CERT_PEM, CLIENT_KEY_PEM);
    expect(parsed.fingerprintSha256).toBe(CLIENT_CERT_SHA256_FINGERPRINT);
    expect(parsed.subject).toContain('CN=merchant-client.example.com');
    expect(parsed.notAfter).toEqual(CLIENT_CERT_NOT_AFTER);
    expect(parsed.notBefore.getTime()).toBeLessThan(parsed.notAfter.getTime());
    expect(parsed.serialNumber).toMatch(/^[0-9A-F]+$/);
    expect(
      parsed.certificatePem.startsWith('-----BEGIN CERTIFICATE-----'),
    ).toBe(true);
    expect(parsed.privateKeyPem.startsWith('-----BEGIN PRIVATE KEY-----')).toBe(
      true,
    );
  });

  it('accepts a chain (leaf first) and surrounding whitespace', () => {
    const parsed = parseClientCertificate(
      `\n${CLIENT_CERT_PEM}\n${CLIENT_CERT_PEM}\n`,
      `  ${CLIENT_KEY_PEM}  `,
    );
    expect(parsed.certificatePem.match(/BEGIN CERTIFICATE/g)).toHaveLength(2);
  });

  it('decrypts an encrypted key with its passphrase and stores it unencrypted for re-encryption', () => {
    const parsed = parseClientCertificate(
      CLIENT_CERT_PEM,
      CLIENT_ENCRYPTED_KEY_PEM,
      CLIENT_KEY_PASSPHRASE,
    );
    expect(parsed.privateKeyPem).toContain('BEGIN PRIVATE KEY');
    expect(parsed.privateKeyPem).not.toContain('ENCRYPTED');
  });

  it.each([
    ['plain text', 'not a certificate'],
    ['DER-looking base64 without armour', 'MIIDXzCCAkegAwIBAgIURIJl'],
    ['junk around the PEM block', `hello\n${CLIENT_CERT_PEM}`],
    [
      'a corrupted body',
      '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----',
    ],
    ['a private key in the certificate field', CLIENT_KEY_PEM],
  ])('rejects %s as the certificate', (_label, certificate) => {
    expectBadRequest(
      () => parseClientCertificate(certificate, CLIENT_KEY_PEM),
      /certificate/,
    );
  });

  it.each([
    ['plain text', 'secret'],
    ['a certificate', CLIENT_CERT_PEM],
    [
      'a corrupted body',
      '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----',
    ],
    [
      'mismatched armour',
      CLIENT_KEY_PEM.replace('END PRIVATE KEY', 'END RSA PRIVATE KEY'),
    ],
  ])('rejects %s as the private key', (_label, key) => {
    expectBadRequest(
      () => parseClientCertificate(CLIENT_CERT_PEM, key),
      /privateKey/,
    );
  });

  it('rejects a key that does not match the certificate', () => {
    expectBadRequest(
      () => parseClientCertificate(CLIENT_CERT_PEM, OTHER_KEY_PEM),
      /does not match/,
    );
  });

  it('asks for the passphrase of an encrypted key and rejects a wrong one', () => {
    expectBadRequest(
      () => parseClientCertificate(CLIENT_CERT_PEM, CLIENT_ENCRYPTED_KEY_PEM),
      /provide its passphrase/,
    );
    expectBadRequest(
      () =>
        parseClientCertificate(
          CLIENT_CERT_PEM,
          CLIENT_ENCRYPTED_KEY_PEM,
          'wrong',
        ),
      /passphrase is wrong/,
    );
  });

  it('rejects an expired certificate', () => {
    const afterExpiry = new Date(CLIENT_CERT_NOT_AFTER.getTime() + 1000);
    expectBadRequest(
      () =>
        parseClientCertificate(
          CLIENT_CERT_PEM,
          CLIENT_KEY_PEM,
          undefined,
          afterExpiry,
        ),
      /expired/,
    );
  });

  it('rejects more than five certificates', () => {
    expectBadRequest(
      () =>
        parseClientCertificate(
          Array(6).fill(CLIENT_CERT_PEM).join('\n'),
          CLIENT_KEY_PEM,
        ),
      /at most 5/,
    );
  });
});

describe('client private key encryption', () => {
  const previous = process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV];
  afterEach(() => {
    if (previous === undefined)
      delete process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV];
    else process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV] = previous;
  });

  it('round-trips and never contains the plaintext key', () => {
    process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV] = 'unit-test-key';
    const envelope = encryptClientPrivateKey(CLIENT_KEY_PEM);
    expect(envelope).toMatch(/^v1:/);
    expect(envelope).not.toContain('PRIVATE KEY');
    expect(encryptClientPrivateKey(CLIENT_KEY_PEM)).not.toBe(envelope); // random IV
    expect(decryptClientPrivateKey(envelope)).toBe(CLIENT_KEY_PEM);
  });

  it('fails on tampering or a different encryption key', () => {
    process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV] = 'unit-test-key';
    const envelope = encryptClientPrivateKey(CLIENT_KEY_PEM);
    const [v, iv, tag, data] = envelope.split(':');
    const flipped = Buffer.from(data, 'base64');
    flipped[0] ^= 0xff;
    expect(() =>
      decryptClientPrivateKey(
        [v, iv, tag, flipped.toString('base64')].join(':'),
      ),
    ).toThrow();

    process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV] = 'another-key';
    expect(() => decryptClientPrivateKey(envelope)).toThrow();
  });

  it('requires the encryption key to be configured', () => {
    delete process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV];
    expect(() => encryptClientPrivateKey(CLIENT_KEY_PEM)).toThrow(
      CLIENT_CERT_ENCRYPTION_KEY_ENV,
    );
  });
});
