import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'crypto';
import { lookup } from 'dns/promises';
import { posix } from 'path';
import { Client, SFTPWrapper } from 'ssh2';
import { isSafeHttpsUrl } from '../../../common/validators/is-safe-https-url.validator';
import {
  CONNECTION_TEST_FILE,
  ReportUploader,
  SftpConfig,
} from './destination.types';

const CONNECT_TIMEOUT_MS = 15_000;
const TRANSFER_TIMEOUT_MS = 120_000;

/** The server is not the one the merchant pinned; retrying cannot help. */
export class HostKeyMismatchError extends Error {
  constructor() {
    super('SFTP server host key does not match the pinned fingerprint');
  }
}

export function hostKeyMatches(key: Buffer, fingerprint: string): boolean {
  const expected = Buffer.from(fingerprint.replace(/^SHA256:/, ''), 'base64');
  const actual = createHash('sha256').update(key).digest();
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

@Injectable()
export class SftpUploader implements ReportUploader<SftpConfig> {
  constructor(private readonly configService: ConfigService) {}

  upload(config: SftpConfig, fileName: string, data: Buffer): Promise<void> {
    return this.withSftp(config, async (sftp) => {
      const target = posix.join(config.directory, fileName);
      // Rename at the end so pollers never pick up a half-written report.
      const partial = `${target}.part`;
      await call((done) => sftp.writeFile(partial, data, done));
      try {
        await call((done) => sftp.ext_openssh_rename(partial, target, done));
      } catch {
        // Servers without the OpenSSH extension refuse to rename over an existing file.
        await call((done) => sftp.unlink(target, done)).catch(() => undefined);
        await call((done) => sftp.rename(partial, target, done));
      }
    });
  }

  test(config: SftpConfig): Promise<void> {
    return this.withSftp(config, async (sftp) => {
      const path = posix.join(config.directory, CONNECTION_TEST_FILE);
      await call((done) => sftp.writeFile(path, 'ok', done));
      await call((done) => sftp.unlink(path, done));
    });
  }

  private async withSftp(
    config: SftpConfig,
    work: (sftp: SFTPWrapper) => Promise<void>,
  ): Promise<void> {
    const host = await this.resolvePublicHost(config.host);
    const client = new Client();
    let hostKeyRejected = false;
    let timer: NodeJS.Timeout | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('SFTP transfer timed out')),
          TRANSFER_TIMEOUT_MS,
        );
        client.on('error', (error) =>
          reject(hostKeyRejected ? new HostKeyMismatchError() : error),
        );
        client.on('close', () =>
          reject(new Error('SFTP connection closed unexpectedly')),
        );
        client.on('ready', () => {
          client.sftp((error, sftp) => {
            if (error) reject(error);
            else work(sftp).then(resolve, reject);
          });
        });
        client.connect({
          host,
          port: config.port,
          username: config.username,
          password: config.password,
          privateKey: config.privateKey,
          passphrase: config.passphrase,
          readyTimeout: CONNECT_TIMEOUT_MS,
          hostVerifier: (key: Buffer) => {
            const matches = hostKeyMatches(key, config.hostKeyFingerprint);
            hostKeyRejected = !matches;
            return matches;
          },
        });
      });
    } finally {
      clearTimeout(timer);
      client.end();
    }
  }

  /** Returns the checked IP so a second DNS answer cannot redirect us to an internal host. */
  private async resolvePublicHost(host: string): Promise<string> {
    const addresses = await lookup(host, { all: true }).catch(() => {
      throw new Error('SFTP host could not be resolved');
    });
    const allowPrivate =
      this.configService.get<string>('REPORT_SFTP_ALLOW_PRIVATE_HOSTS') ===
      'true';
    const isPublic = addresses.every(({ address, family }) =>
      isSafeHttpsUrl(`https://${family === 6 ? `[${address}]` : address}/`),
    );
    if (!addresses[0] || (!allowPrivate && !isPublic)) {
      throw new Error('SFTP host must resolve to a public IP address');
    }
    return addresses[0].address;
  }
}

function call(
  run: (done: (error?: Error | null) => void) => void,
): Promise<void> {
  return new Promise((resolve, reject) =>
    run((error) => (error ? reject(error) : resolve())),
  );
}
