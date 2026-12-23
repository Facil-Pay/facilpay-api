import { createHash, generateKeyPairSync } from 'crypto';
import { AddressInfo } from 'net';
import { Server, utils } from 'ssh2';
import type { SftpConfig } from './destination.types';
import { HostKeyMismatchError, SftpUploader } from './sftp.uploader';

const { STATUS_CODE } = utils.sftp;

/** Minimal in-memory SFTP server, so the real SSH handshake is exercised. */
function startServer(files: Map<string, Buffer>, supportsRenameOver: boolean) {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  const parsed = utils.parseKey(privateKey);
  if (parsed instanceof Error) throw parsed;
  const fingerprint = `SHA256:${createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '')}`;

  const server = new Server({ hostKeys: [privateKey] }, (client) => {
    client.on('error', () => undefined);
    client.on('authentication', (auth) =>
      auth.method === 'password' && auth.password === 'correct'
        ? auth.accept()
        : auth.reject(['password']),
    );
    client.on('ready', () =>
      client.on('session', (accept) =>
        accept().on('sftp', (acceptSftp) => {
          const sftp = acceptSftp();
          const open = new Map<number, string>();
          let next = 0;
          sftp.on('OPEN', (id, path) => {
            if (path.startsWith('missing/'))
              return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
            const handle = Buffer.alloc(4);
            handle.writeUInt32BE(next);
            open.set(next++, path);
            files.set(path, Buffer.alloc(0));
            sftp.handle(id, handle);
          });
          sftp.on('FSETSTAT', (id) => sftp.status(id, STATUS_CODE.OK));
          sftp.on('WRITE', (id, handle, offset, data) => {
            const path = open.get(handle.readUInt32BE(0))!;
            files.set(
              path,
              Buffer.concat([files.get(path)!.subarray(0, offset), data]),
            );
            sftp.status(id, STATUS_CODE.OK);
          });
          sftp.on('CLOSE', (id) => sftp.status(id, STATUS_CODE.OK));
          sftp.on('REMOVE', (id, path) =>
            sftp.status(
              id,
              files.delete(path) ? STATUS_CODE.OK : STATUS_CODE.NO_SUCH_FILE,
            ),
          );
          sftp.on('RENAME', (id, from, to) => {
            if (files.has(to) && !supportsRenameOver)
              return sftp.status(id, STATUS_CODE.FAILURE);
            files.set(to, files.get(from)!);
            files.delete(from);
            sftp.status(id, STATUS_CODE.OK);
          });
        }),
      ),
    );
  });
  return new Promise<{ server: Server; port: number; fingerprint: string }>(
    (resolve) =>
      server.listen(0, '127.0.0.1', () =>
        resolve({
          server,
          port: (server.address() as AddressInfo).port,
          fingerprint,
        }),
      ),
  );
}

describe('SftpUploader', () => {
  const files = new Map<string, Buffer>();
  let server: Server;
  let config: SftpConfig;
  const uploader = new SftpUploader({ get: () => 'true' } as any);

  beforeAll(async () => {
    const started = await startServer(files, false);
    server = started.server;
    config = {
      host: '127.0.0.1',
      port: started.port,
      username: 'u',
      password: 'correct',
      hostKeyFingerprint: started.fingerprint,
      directory: 'reports',
    };
  });
  beforeEach(() => files.clear());
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('uploads through a temporary name', async () => {
    await uploader.upload(config, 'a.csv', Buffer.from('id\n1\n'));
    expect([...files]).toEqual([['reports/a.csv', Buffer.from('id\n1\n')]]);
  });

  it('replaces a file left by an earlier attempt', async () => {
    files.set('reports/a.csv', Buffer.from('old'));
    await uploader.upload(config, 'a.csv', Buffer.from('new'));
    expect([...files]).toEqual([['reports/a.csv', Buffer.from('new')]]);
  });

  it('leaves nothing behind after a connection test', async () => {
    await uploader.test(config);
    expect(files.size).toBe(0);
  });

  it('refuses a server whose host key is not the pinned one', async () => {
    const other = { ...config, hostKeyFingerprint: `SHA256:${'A'.repeat(43)}` };
    await expect(
      uploader.upload(other, 'a.csv', Buffer.from('x')),
    ).rejects.toThrow(HostKeyMismatchError);
    expect(files.size).toBe(0);
  });

  it('reports bad credentials and missing directories', async () => {
    await expect(
      uploader.test({ ...config, password: 'wrong' }),
    ).rejects.toThrow('authentication');
    await expect(
      uploader.test({ ...config, directory: 'missing' }),
    ).rejects.toThrow('No such file');
  });

  it('refuses internal hosts by default', async () => {
    const strict = new SftpUploader({ get: () => undefined } as any);
    await expect(strict.test(config)).rejects.toThrow('public IP address');
    await expect(strict.test({ ...config, host: 'localhost' })).rejects.toThrow(
      'public IP address',
    );
  });
});
