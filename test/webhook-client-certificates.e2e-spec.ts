import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { WebhookClientCertificatesController } from '../src/modules/webhooks/webhook-client-certificates.controller';
import { WebhookClientCertificatesService } from '../src/modules/webhooks/webhook-client-certificates.service';
import { WebhookClientCertificate } from '../src/modules/webhooks/entities/webhook-client-certificate.entity';
import { WebhookEndpoint } from '../src/modules/webhooks/entities/webhook-endpoint.entity';
import { CLIENT_CERT_ENCRYPTION_KEY_ENV } from '../src/modules/webhooks/client-certificate-crypto';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
import {
  CLIENT_CERT_PEM,
  CLIENT_CERT_SHA256_FINGERPRINT,
  CLIENT_ENCRYPTED_KEY_PEM,
  CLIENT_KEY_PASSPHRASE,
  CLIENT_KEY_PEM,
  OTHER_KEY_PEM,
} from './fixtures/mtls-client-certificate';

const MERCHANT = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const ENDPOINT = '123e4567-e89b-12d3-a456-426614174000';
const PLAIN_HTTP_ENDPOINT = '223e4567-e89b-12d3-a456-426614174000';

describe('Webhook mTLS client certificates (e2e)', () => {
  let app: INestApplication;
  const previousKey = process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV];
  const rows: any[] = [];
  const endpoints = [
    {
      id: ENDPOINT,
      merchantId: MERCHANT,
      url: 'https://bank.example.com/hooks',
      destinationType: 'http',
    },
    {
      id: PLAIN_HTTP_ENDPOINT,
      merchantId: MERCHANT,
      url: 'http://bank.example.com/hooks',
      destinationType: 'http',
    },
  ];

  const certRepo = {
    findOne: async ({ where }: any) => {
      const row = rows.find((r) => r.endpointId === where.endpointId);
      if (!row) return null;
      const { encryptedPrivateKey: _hidden, ...visible } = row; // select: false
      return { ...visible };
    },
    create: (value: any) => ({ ...value }),
    save: async (value: any) => {
      const existing = rows.find((r) => r.endpointId === value.endpointId);
      const now = new Date();
      if (existing) {
        Object.assign(existing, value, { updatedAt: now });
        return { ...existing };
      }
      const created = {
        ...value,
        id: 'cert-1',
        createdAt: now,
        updatedAt: now,
      };
      rows.push(created);
      return { ...created };
    },
    delete: async ({ endpointId }: any) => {
      const index = rows.findIndex((r) => r.endpointId === endpointId);
      if (index === -1) return { affected: 0 };
      rows.splice(index, 1);
      return { affected: 1 };
    },
  };
  const endpointRepo = {
    findOne: async ({ where }: any) =>
      endpoints.find((e) => e.id === where.id) ?? null,
  };

  beforeAll(async () => {
    process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV] = 'e2e-client-cert-key';
    const module = await Test.createTestingModule({
      controllers: [WebhookClientCertificatesController],
      providers: [
        WebhookClientCertificatesService,
        {
          provide: getRepositoryToken(WebhookClientCertificate),
          useValue: certRepo,
        },
        {
          provide: getRepositoryToken(WebhookEndpoint),
          useValue: endpointRepo,
        },
        {
          provide: ConfigService,
          useValue: { get: (_: string, fallback: unknown) => fallback },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: any) => {
          const req = context.switchToHttp().getRequest();
          if (req.headers.authorization === 'Bearer owner')
            req.user = { id: MERCHANT, roles: ['USER'] };
          else if (req.headers.authorization === 'Bearer stranger')
            req.user = { id: 'someone-else', roles: ['USER'] };
          else throw new UnauthorizedException();
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    if (previousKey === undefined)
      delete process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV];
    else process.env[CLIENT_CERT_ENCRYPTION_KEY_ENV] = previousKey;
  });

  const path = (id = ENDPOINT) => `/v1/webhooks/${id}/client-certificate`;
  const owner = { Authorization: 'Bearer owner' };

  it('requires authentication and ownership', async () => {
    await request(app.getHttpServer()).get(path()).expect(401);
    await request(app.getHttpServer())
      .put(path())
      .set('Authorization', 'Bearer stranger')
      .send({ certificate: CLIENT_CERT_PEM, privateKey: CLIENT_KEY_PEM })
      .expect(403);
    await request(app.getHttpServer())
      .get(path('323e4567-e89b-12d3-a456-426614174000'))
      .set(owner)
      .expect(404);
    await request(app.getHttpServer())
      .get(path('not-a-uuid'))
      .set(owner)
      .expect(400);
  });

  it('rejects invalid PEM, mismatched keys and non-HTTPS endpoints on upload', async () => {
    const put = (body: object, id?: string) =>
      request(app.getHttpServer()).put(path(id)).set(owner).send(body);

    const garbage = await put({
      certificate: 'hello',
      privateKey: CLIENT_KEY_PEM,
    }).expect(400);
    expect(garbage.body.message).toMatch(/PEM/);
    await put({ certificate: CLIENT_CERT_PEM, privateKey: 'not a key' }).expect(
      400,
    );
    const mismatch = await put({
      certificate: CLIENT_CERT_PEM,
      privateKey: OTHER_KEY_PEM,
    }).expect(400);
    expect(mismatch.body.message).toBe(
      'privateKey does not match the certificate',
    );
    await put({ certificate: CLIENT_CERT_PEM }).expect(400);
    await put({
      certificate: CLIENT_CERT_PEM,
      privateKey: CLIENT_KEY_PEM,
      extra: true,
    }).expect(400);
    await put(
      { certificate: CLIENT_CERT_PEM, privateKey: CLIENT_KEY_PEM },
      PLAIN_HTTP_ENDPOINT,
    ).expect(400);
    expect(rows).toHaveLength(0);
  });

  it('stores the certificate with the key encrypted, and never returns the key', async () => {
    const res = await request(app.getHttpServer())
      .put(path())
      .set(owner)
      .send({
        certificate: CLIENT_CERT_PEM,
        privateKey: CLIENT_ENCRYPTED_KEY_PEM,
        passphrase: CLIENT_KEY_PASSPHRASE,
      })
      .expect(200);

    expect(res.body).toMatchObject({
      endpointId: ENDPOINT,
      fingerprintSha256: CLIENT_CERT_SHA256_FINGERPRINT,
      notAfter: '2126-11-27T19:51:32.000Z',
      expiringSoon: false,
      expiryWarningSentAt: null,
    });
    expect(res.body.certificatePem).toContain('BEGIN CERTIFICATE');
    expect(JSON.stringify(res.body)).not.toMatch(
      /PRIVATE KEY|encryptedPrivateKey|passphrase|s3cret/,
    );

    expect(rows[0].encryptedPrivateKey).toMatch(/^v1:/);
    expect(rows[0].encryptedPrivateKey).not.toContain('PRIVATE KEY');
    expect(JSON.stringify(rows[0])).not.toContain(CLIENT_KEY_PASSPHRASE);

    const fetched = await request(app.getHttpServer())
      .get(path())
      .set(owner)
      .expect(200);
    expect(fetched.body.fingerprintSha256).toBe(CLIENT_CERT_SHA256_FINGERPRINT);
    expect(JSON.stringify(fetched.body)).not.toMatch(
      /PRIVATE KEY|encryptedPrivateKey/,
    );
  });

  it('removes the certificate', async () => {
    await request(app.getHttpServer()).delete(path()).set(owner).expect(204);
    await request(app.getHttpServer()).get(path()).set(owner).expect(404);
    await request(app.getHttpServer()).delete(path()).set(owner).expect(404);
  });
});
