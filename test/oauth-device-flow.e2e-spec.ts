import { INestApplication, UnprocessableEntityException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { OAuthController } from '../src/modules/auth/oauth/oauth.controller';
import { OAuthService } from '../src/modules/auth/oauth/oauth.service';
import { OAuthDeviceService } from '../src/modules/auth/oauth/oauth-device.service';
import { OAuthDeviceCode } from '../src/modules/auth/oauth/oauth.entity';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
import { oauthTestStore } from './support/oauth-test-store';

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

describe('OAuth device authorization flow (e2e)', () => {
  const merchantId = randomUUID();
  let app: INestApplication<App>;
  let store: ReturnType<typeof oauthTestStore>;
  let client: { client_id: string; client_secret: string };

  beforeAll(async () => {
    process.env.OAUTH_DEVICE_VERIFICATION_URI = 'https://dashboard.facilpay.test/device';
    store = oauthTestStore();
    client = await store.service.register(randomUUID(), {
      name: 'FacilPay CLI',
      redirectUris: ['https://cli.example/callback'],
      scopes: ['customers:read', 'events:read'],
    });

    const moduleFixture = await Test.createTestingModule({
      controllers: [OAuthController],
      providers: [
        { provide: OAuthService, useValue: store.service },
        { provide: OAuthDeviceService, useValue: store.device },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: any) => {
          context.switchToHttp().getRequest().user = { id: merchantId };
          return true;
        },
      })
      .compile();

    app = moduleFixture.createNestApplication();
    // Mirrors the global pipe configured in src/main.ts.
    app.useGlobalPipes(new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      transformOptions: { enableImplicitConversion: true },
      exceptionFactory: (errors) => new UnprocessableEntityException(errors.flatMap((e) => Object.values(e.constraints ?? {}))),
    }));
    await app.init();
  });

  afterAll(async () => {
    delete process.env.OAUTH_DEVICE_VERIFICATION_URI;
    await app.close();
  });

  const pollForm = (deviceCode: string) =>
    request(app.getHttpServer())
      .post('/v1/oauth/token')
      .type('form')
      .send({ grant_type: DEVICE_GRANT, client_id: client.client_id, device_code: deviceCode });

  it('runs the full flow: device code, pending, slow_down, approval page, approval, tokens, single use', async () => {
    const codeRes = await request(app.getHttpServer())
      .post('/v1/oauth/device/code')
      .type('form')
      .send({ client_id: client.client_id, scope: 'customers:read events:read' })
      .expect(200);
    expect(codeRes.headers['cache-control']).toBe('no-store');
    expect(codeRes.body).toMatchObject({
      user_code: expect.stringMatching(/^[A-Z]{4}-[A-Z]{4}$/),
      verification_uri: 'https://dashboard.facilpay.test/device',
      expires_in: 600,
      interval: 5,
    });
    const { device_code: deviceCode, user_code: userCode } = codeRes.body;

    const pending = await pollForm(deviceCode).expect(400);
    expect(pending.body).toMatchObject({ error: 'authorization_pending' });

    const slow = await pollForm(deviceCode).expect(400);
    expect(slow.body).toMatchObject({ error: 'slow_down' });

    const page = await request(app.getHttpServer())
      .get('/v1/oauth/device')
      .query({ user_code: userCode.toLowerCase() })
      .expect(200);
    expect(page.body).toMatchObject({
      client_id: client.client_id,
      name: 'FacilPay CLI',
      scopes: ['customers:read', 'events:read'],
      user_code: userCode,
    });

    const approval = await request(app.getHttpServer())
      .post('/v1/oauth/device/approve')
      .send({ user_code: userCode, approved: true })
      .expect(200);
    expect(approval.body).toMatchObject({ status: 'approved', name: 'FacilPay CLI' });

    // Respect the (raised) polling interval before the next poll.
    (store.tables.get(OAuthDeviceCode) as OAuthDeviceCode[])[0].lastPolledAt = new Date(Date.now() - 60_000);
    const tokens = await pollForm(deviceCode).expect(200);
    expect(tokens.headers['cache-control']).toBe('no-store');
    expect(tokens.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'customers:read events:read' });
    expect(tokens.body.access_token).toMatch(/^fp_oauth_access_/);
    expect(tokens.body.refresh_token).toMatch(/^fp_oauth_refresh_/);

    const reused = await pollForm(deviceCode).expect(400);
    expect(reused.body).toMatchObject({ error: 'invalid_grant' });

    await request(app.getHttpServer())
      .post('/v1/oauth/device/approve')
      .send({ user_code: userCode, approved: true })
      .expect(404);

    // Refresh tokens issued by the device flow rotate through the normal grant.
    const refreshed = await request(app.getHttpServer())
      .post('/v1/oauth/token')
      .send({ grant_type: 'refresh_token', client_id: client.client_id, client_secret: client.client_secret, refresh_token: tokens.body.refresh_token })
      .expect(200);
    expect(refreshed.body.refresh_token).not.toBe(tokens.body.refresh_token);
  });

  it('returns access_denied after the merchant denies', async () => {
    const { body } = await request(app.getHttpServer())
      .post('/v1/oauth/device/code')
      .send({ client_id: client.client_id, scope: 'customers:read' })
      .expect(200);
    await request(app.getHttpServer())
      .post('/v1/oauth/device/approve')
      .send({ user_code: body.user_code, approved: false })
      .expect(200);
    const res = await pollForm(body.device_code).expect(400);
    expect(res.body).toMatchObject({ error: 'access_denied' });
  });

  it('returns expired_token once the 10-minute window has passed', async () => {
    const { body } = await request(app.getHttpServer())
      .post('/v1/oauth/device/code')
      .send({ client_id: client.client_id, scope: 'customers:read' })
      .expect(200);
    const rows = store.tables.get(OAuthDeviceCode) as OAuthDeviceCode[];
    rows[rows.length - 1].expiresAt = new Date(Date.now() - 1);
    const res = await pollForm(body.device_code).expect(400);
    expect(res.body).toMatchObject({ error: 'expired_token' });
  });

  it('rejects unregistered scopes with invalid_scope and unknown clients with invalid_client', async () => {
    const scope = await request(app.getHttpServer())
      .post('/v1/oauth/device/code')
      .send({ client_id: client.client_id, scope: 'webhooks:write' })
      .expect(400);
    expect(scope.body).toMatchObject({ error: 'invalid_scope' });

    const unknown = await request(app.getHttpServer())
      .post('/v1/oauth/device/code')
      .send({ client_id: randomUUID(), scope: 'customers:read' })
      .expect(401);
    expect(unknown.body).toMatchObject({ error: 'invalid_client' });
  });

  it('still requires client_secret for the authorization_code and refresh_token grants', async () => {
    await request(app.getHttpServer())
      .post('/v1/oauth/token')
      .send({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: 'x' })
      .expect(422);
    await request(app.getHttpServer())
      .post('/v1/oauth/token')
      .send({ grant_type: DEVICE_GRANT, client_id: client.client_id })
      .expect(422);
  });
});
