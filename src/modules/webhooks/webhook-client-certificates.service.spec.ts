import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createServer, request, Server } from 'https';
import { AddressInfo } from 'net';
import { CLIENT_CERT_ENCRYPTION_KEY_ENV } from './client-certificate-crypto';
import { WebhookClientCertificate } from './entities/webhook-client-certificate.entity';
import {
  CLIENT_CERT_EXPIRY_WARNING_DAYS,
  WebhookClientCertificatesService,
} from './webhook-client-certificates.service';
import {
  CLIENT_CERT_NOT_AFTER,
  CLIENT_CERT_PEM,
  CLIENT_CERT_SHA256_FINGERPRINT,
  CLIENT_KEY_PEM,
  OTHER_KEY_PEM,
} from '../../../test/fixtures/mtls-client-certificate';

const DAY_MS = 24 * 60 * 60 * 1000;
const merchantId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const endpointId = '123e4567-e89b-12d3-a456-426614174000';

function setup(endpointOverrides: Record<string, unknown> = {}) {
  const rows: WebhookClientCertificate[] = [];
  let updatedAtTick = 0;
  const endpoint = {
    id: endpointId,
    merchantId,
    url: 'https://bank.example.com/hooks',
    destinationType: 'http',
    ...endpointOverrides,
  };
  const endpointRepo = {
    findOne: jest.fn(async ({ where }: any) =>
      where.id === endpoint.id ? endpoint : null,
    ),
  };

  const claimExecute = jest.fn(async () => ({ affected: 1 }));
  const certRepo: any = {
    rows,
    findOne: jest.fn(async ({ where }: any) => {
      const row = rows.find((r) => r.endpointId === where.endpointId);
      // Mirrors `select: false`: the key is not loaded by default.
      return row ? { ...row, encryptedPrivateKey: undefined } : null;
    }),
    create: jest.fn((value: Partial<WebhookClientCertificate>) =>
      Object.assign(new WebhookClientCertificate(), value),
    ),
    save: jest.fn(async (value: WebhookClientCertificate) => {
      const existing = rows.find((r) => r.endpointId === value.endpointId);
      const saved = Object.assign(
        existing ?? new WebhookClientCertificate(),
        value,
        {
          id: existing?.id ?? 'cert-1',
          createdAt: existing?.createdAt ?? new Date('2026-12-21T00:00:00Z'),
          updatedAt: new Date(Date.UTC(2026, 11, 21) + ++updatedAtTick),
        },
      );
      if (!existing) rows.push(saved);
      return { ...saved };
    }),
    delete: jest.fn(async ({ endpointId: id }: any) => {
      const index = rows.findIndex((r) => r.endpointId === id);
      if (index === -1) return { affected: 0 };
      rows.splice(index, 1);
      return { affected: 1 };
    }),
    update: jest.fn(
      async ({ id }: any, patch: Partial<WebhookClientCertificate>) => {
        Object.assign(rows.find((r) => r.id === id) ?? {}, patch);
      },
    ),
    createQueryBuilder: jest.fn(() => {
      const builder: any = {
        params: {} as Record<string, unknown>,
        addSelect: jest.fn(() => builder),
        where: jest.fn((_sql: string, params?: object) => {
          Object.assign(builder.params, params);
          return builder;
        }),
        andWhere: jest.fn((_sql: string, params?: object) => {
          Object.assign(builder.params, params);
          return builder;
        }),
        orderBy: jest.fn(() => builder),
        update: jest.fn(() => builder),
        set: jest.fn(() => builder),
        getOne: jest.fn(
          async () =>
            rows.find((r) => r.endpointId === builder.params.endpointId) ??
            null,
        ),
        getMany: jest.fn(async () =>
          rows.filter(
            (r) =>
              r.notAfter > (builder.params.now as Date) &&
              r.notAfter <= (builder.params.horizon as Date) &&
              !r.expiryWarningSentAt,
          ),
        ),
        execute: claimExecute,
      };
      return builder;
    }),
  };
  const email = {
    sendWebhookClientCertificateExpiring: jest
      .fn()
      .mockResolvedValue(undefined),
  };
  const users = {
    findOne: jest.fn().mockResolvedValue({
      id: merchantId,
      email: 'ops@bank-merchant.example',
    }),
  };
  const config = {
    get: jest.fn((_name: string, fallback?: unknown) => fallback),
  };
  const service = new WebhookClientCertificatesService(
    certRepo,
    endpointRepo as any,
    config as any,
    email as any,
    users as any,
  );
  return { service, certRepo, endpointRepo, email, users, rows, claimExecute };
}

describe('WebhookClientCertificatesService', () => {
  const previousKey = process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV];
  let services: WebhookClientCertificatesService[] = [];

  beforeEach(() => {
    process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV] = 'service-spec-key';
    services = [];
  });

  afterEach(() => {
    services.forEach((service) => service.onModuleDestroy());
    if (previousKey === undefined)
      delete process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV];
    else process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV] = previousKey;
  });

  function build(endpointOverrides?: Record<string, unknown>) {
    const ctx = setup(endpointOverrides);
    services.push(ctx.service);
    return ctx;
  }

  describe('upload', () => {
    it('stores the key encrypted and never returns it', async () => {
      const { service, rows } = build();
      const view = await service.upload(endpointId, merchantId, {
        certificate: CLIENT_CERT_PEM,
        privateKey: CLIENT_KEY_PEM,
      });

      expect(view).toMatchObject({
        endpointId,
        fingerprintSha256: CLIENT_CERT_SHA256_FINGERPRINT,
        notAfter: CLIENT_CERT_NOT_AFTER,
        expiryWarningSentAt: null,
      });
      expect(JSON.stringify(view)).not.toMatch(
        /PRIVATE KEY|encryptedPrivateKey/,
      );
      expect(rows[0].encryptedPrivateKey).toMatch(/^v1:/);
      expect(rows[0].encryptedPrivateKey).not.toContain('PRIVATE KEY');
    });

    it('replaces an existing certificate and resets the expiry warning', async () => {
      const { service, rows } = build();
      await service.upload(endpointId, merchantId, {
        certificate: CLIENT_CERT_PEM,
        privateKey: CLIENT_KEY_PEM,
      });
      rows[0].expiryWarningSentAt = new Date();
      await service.upload(endpointId, merchantId, {
        certificate: CLIENT_CERT_PEM,
        privateKey: CLIENT_KEY_PEM,
      });
      expect(rows).toHaveLength(1);
      expect(rows[0].expiryWarningSentAt).toBeNull();
    });

    it('rejects invalid PEM and mismatched keys', async () => {
      const { service, rows } = build();
      await expect(
        service.upload(endpointId, merchantId, {
          certificate: 'nope',
          privateKey: CLIENT_KEY_PEM,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.upload(endpointId, merchantId, {
          certificate: CLIENT_CERT_PEM,
          privateKey: OTHER_KEY_PEM,
        }),
      ).rejects.toThrow('does not match');
      expect(rows).toHaveLength(0);
    });

    it('only accepts https HTTP endpoints', async () => {
      await expect(
        build({ url: 'http://bank.example.com/hooks' }).service.upload(
          endpointId,
          merchantId,
          {
            certificate: CLIENT_CERT_PEM,
            privateKey: CLIENT_KEY_PEM,
          },
        ),
      ).rejects.toThrow('https://');
      await expect(
        build({ destinationType: 'sqs' }).service.upload(
          endpointId,
          merchantId,
          {
            certificate: CLIENT_CERT_PEM,
            privateKey: CLIENT_KEY_PEM,
          },
        ),
      ).rejects.toThrow('HTTP webhook endpoints');
    });

    it('refuses to store keys when no encryption key is configured', async () => {
      delete process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV];
      await expect(
        build().service.upload(endpointId, merchantId, {
          certificate: CLIENT_CERT_PEM,
          privateKey: CLIENT_KEY_PEM,
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('enforces endpoint ownership', async () => {
      const { service } = build();
      await expect(
        service.upload(endpointId, 'another-merchant', {
          certificate: CLIENT_CERT_PEM,
          privateKey: CLIENT_KEY_PEM,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.get('00000000-0000-0000-0000-000000000000', merchantId),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('get and remove', () => {
    it('returns 404 when no certificate is configured, and removes it', async () => {
      const { service } = build();
      await expect(service.get(endpointId, merchantId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await service.upload(endpointId, merchantId, {
        certificate: CLIENT_CERT_PEM,
        privateKey: CLIENT_KEY_PEM,
      });
      await expect(service.get(endpointId, merchantId)).resolves.toMatchObject({
        endpointId,
      });
      await service.remove(endpointId, merchantId);
      await expect(
        service.remove(endpointId, merchantId),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.getHttpsAgent(endpointId)).resolves.toBeUndefined();
    });
  });

  describe('getHttpsAgent', () => {
    it('returns undefined without a certificate and caches the agent per certificate version', async () => {
      const { service } = build();
      expect(await service.getHttpsAgent(endpointId)).toBeUndefined();

      await service.upload(endpointId, merchantId, {
        certificate: CLIENT_CERT_PEM,
        privateKey: CLIENT_KEY_PEM,
      });
      const first = await service.getHttpsAgent(endpointId);
      expect(first).toBeDefined();
      expect(first!.options).toMatchObject({
        cert: CLIENT_CERT_PEM.trim() + '\n',
        minVersion: 'TLSv1.2',
      });
      expect(await service.getHttpsAgent(endpointId)).toBe(first);

      await service.upload(endpointId, merchantId, {
        certificate: CLIENT_CERT_PEM,
        privateKey: CLIENT_KEY_PEM,
      });
      expect(await service.getHttpsAgent(endpointId)).not.toBe(first);
    });

    it('presents the client certificate in a real TLS handshake', async () => {
      const { service } = build();
      await service.upload(endpointId, merchantId, {
        certificate: CLIENT_CERT_PEM,
        privateKey: CLIENT_KEY_PEM,
      });
      const agent = await service.getHttpsAgent(endpointId);

      const server: Server = createServer(
        {
          cert: CLIENT_CERT_PEM,
          key: CLIENT_KEY_PEM,
          requestCert: true,
          rejectUnauthorized: false,
        },
        (req, res) => {
          const peer = (
            req.socket as import('tls').TLSSocket
          ).getPeerCertificate();
          res.end(peer?.fingerprint256 ?? 'none');
        },
      );
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      try {
        const { port } = server.address() as AddressInfo;
        const body = await new Promise<string>((resolve, reject) => {
          // The test server uses a self-signed certificate; production agents verify servers normally.
          const req = request(
            {
              host: '127.0.0.1',
              port,
              path: '/',
              method: 'POST',
              agent,
              rejectUnauthorized: false,
            },
            (res) => {
              let data = '';
              res.on('data', (chunk) => (data += chunk));
              res.on('end', () => resolve(data));
            },
          );
          req.on('error', reject);
          req.end('{}');
        });
        expect(body).toBe(CLIENT_CERT_SHA256_FINGERPRINT);
      } finally {
        agent?.destroy();
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it('fails loudly when the stored key cannot be decrypted', async () => {
      const { service } = build();
      await service.upload(endpointId, merchantId, {
        certificate: CLIENT_CERT_PEM,
        privateKey: CLIENT_KEY_PEM,
      });
      process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV] =
        'rotated-without-reencrypting';
      await expect(service.getHttpsAgent(endpointId)).rejects.toThrow();
    });
  });

  describe('sendExpiryWarnings', () => {
    async function uploaded() {
      const ctx = build();
      await ctx.service.upload(endpointId, merchantId, {
        certificate: CLIENT_CERT_PEM,
        privateKey: CLIENT_KEY_PEM,
      });
      return ctx;
    }

    it(`warns ${CLIENT_CERT_EXPIRY_WARNING_DAYS} days ahead, once`, async () => {
      const { service, email, rows } = await uploaded();
      const thirtyDaysBefore = new Date(
        CLIENT_CERT_NOT_AFTER.getTime() - 30 * DAY_MS,
      );

      expect(await service.sendExpiryWarnings(thirtyDaysBefore)).toBe(1);
      expect(email.sendWebhookClientCertificateExpiring).toHaveBeenCalledWith({
        to: 'ops@bank-merchant.example',
        certificateId: 'cert-1',
        endpointUrl: 'https://bank.example.com/hooks',
        subject: rows[0].subject,
        fingerprintSha256: CLIENT_CERT_SHA256_FINGERPRINT,
        expiresAt: CLIENT_CERT_NOT_AFTER,
        daysUntilExpiry: 30,
        manageUrl: `http://localhost:3000/v1/webhooks/${endpointId}/client-certificate`,
      });

      // The claim was recorded; simulate it on the in-memory row.
      rows[0].expiryWarningSentAt = thirtyDaysBefore;
      expect(
        await service.sendExpiryWarnings(
          new Date(thirtyDaysBefore.getTime() + DAY_MS),
        ),
      ).toBe(0);
      expect(email.sendWebhookClientCertificateExpiring).toHaveBeenCalledTimes(
        1,
      );
    });

    it('does not warn earlier than 30 days or after expiry', async () => {
      const { service, email } = await uploaded();
      expect(
        await service.sendExpiryWarnings(
          new Date(CLIENT_CERT_NOT_AFTER.getTime() - 31 * DAY_MS),
        ),
      ).toBe(0);
      expect(
        await service.sendExpiryWarnings(
          new Date(CLIENT_CERT_NOT_AFTER.getTime() + 1),
        ),
      ).toBe(0);
      expect(email.sendWebhookClientCertificateExpiring).not.toHaveBeenCalled();
    });

    it('skips certificates another worker already claimed', async () => {
      const { service, email, claimExecute } = await uploaded();
      claimExecute.mockResolvedValueOnce({ affected: 0 });
      expect(
        await service.sendExpiryWarnings(
          new Date(CLIENT_CERT_NOT_AFTER.getTime() - 10 * DAY_MS),
        ),
      ).toBe(0);
      expect(email.sendWebhookClientCertificateExpiring).not.toHaveBeenCalled();
    });

    it('releases the claim when the email cannot be queued', async () => {
      const { service, email, certRepo } = await uploaded();
      email.sendWebhookClientCertificateExpiring.mockRejectedValueOnce(
        new Error('redis down'),
      );
      expect(
        await service.sendExpiryWarnings(
          new Date(CLIENT_CERT_NOT_AFTER.getTime() - 10 * DAY_MS),
        ),
      ).toBe(0);
      expect(certRepo.update).toHaveBeenCalledWith(
        { id: 'cert-1' },
        { expiryWarningSentAt: null },
      );
    });
  });
});
