import { randomUUID } from 'crypto';
import { oauthTestStore } from '../../../../test/support/oauth-test-store';
import { OAuthDeviceCode, OAuthGrant } from './oauth.entity';
import { DEVICE_CODE_GRANT_TYPE } from './oauth.dto';
import {
  DEVICE_CODE_TTL_SECONDS,
  OAuthDeviceError,
  formatUserCode,
  generateUserCode,
  normalizeUserCode,
} from './oauth-device.service';

describe('OAuthDeviceService (RFC 8628 device authorization)', () => {
  let store: ReturnType<typeof oauthTestStore>;
  let app: { client_id: string; client_secret: string };
  const merchant = randomUUID();

  const rows = () => store.tables.get(OAuthDeviceCode) as OAuthDeviceCode[];
  const poll = (deviceCode: string, clientId = app.client_id) =>
    store.device.exchange({ grant_type: DEVICE_CODE_GRANT_TYPE, client_id: clientId, device_code: deviceCode });
  const start = (scope = 'customers:read') => store.device.requestCode({ client_id: app.client_id, scope });
  const expectOAuthError = async (promise: Promise<unknown>, error: string, status = 400) => {
    const thrown = await promise.then(() => undefined, (err) => err);
    expect(thrown).toBeInstanceOf(OAuthDeviceError);
    expect(thrown.getStatus()).toBe(status);
    expect(thrown.getResponse()).toMatchObject({ error });
  };

  beforeEach(async () => {
    delete process.env.OAUTH_DEVICE_VERIFICATION_URI;
    process.env.APP_URL = 'https://dashboard.facilpay.test/';
    store = oauthTestStore();
    app = await store.service.register(randomUUID(), {
      name: 'FacilPay CLI',
      redirectUris: ['https://cli.example/callback'],
      scopes: ['customers:read', 'events:read'],
    });
  });

  afterAll(() => {
    delete process.env.APP_URL;
  });

  describe('user codes', () => {
    it('uses the RFC 8628 base-20 consonant alphabet and normalises input', () => {
      for (let i = 0; i < 50; i += 1) expect(generateUserCode()).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/);
      expect(normalizeUserCode(' wdjb-mjht ')).toBe('WDJBMJHT');
      expect(formatUserCode('WDJBMJHT')).toBe('WDJB-MJHT');
    });
  });

  describe('requestCode', () => {
    it('returns the RFC 8628 response with a 10-minute expiry and stores only hashes', async () => {
      const before = Date.now();
      const res = await start('customers:read events:read');

      expect(res).toMatchObject({
        user_code: expect.stringMatching(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/),
        verification_uri: 'https://dashboard.facilpay.test/device',
        expires_in: 600,
        interval: 5,
      });
      expect(res.verification_uri_complete).toBe(`https://dashboard.facilpay.test/device?user_code=${res.user_code}`);
      expect(res.device_code).toMatch(/^fp_oauth_device_/);

      const [row] = rows();
      expect(row.status).toBe('pending');
      expect(row.scopes).toEqual(['customers:read', 'events:read']);
      expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(before + DEVICE_CODE_TTL_SECONDS * 1000);
      expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + DEVICE_CODE_TTL_SECONDS * 1000);
      const stored = JSON.stringify(rows());
      expect(stored).not.toContain(res.device_code);
      expect(stored).not.toContain(normalizeUserCode(res.user_code));
    });

    it('honours OAUTH_DEVICE_VERIFICATION_URI', async () => {
      process.env.OAUTH_DEVICE_VERIFICATION_URI = 'https://facilpay.test/activate';
      const res = await start();
      expect(res.verification_uri).toBe('https://facilpay.test/activate');
    });

    it('rejects scopes the app did not register, unknown clients and wrong secrets', async () => {
      await expectOAuthError(start('webhooks:write'), 'invalid_scope');
      await expectOAuthError(store.device.requestCode({ client_id: randomUUID(), scope: 'customers:read' }), 'invalid_client', 401);
      await expectOAuthError(
        store.device.requestCode({ client_id: app.client_id, client_secret: 'wrong', scope: 'customers:read' }),
        'invalid_client',
        401,
      );
      await expect(
        store.device.requestCode({ client_id: app.client_id, client_secret: app.client_secret, scope: 'customers:read' }),
      ).resolves.toHaveProperty('device_code');
    });
  });

  describe('approval page', () => {
    it('shows the app name and requested scopes for a user code, ignoring case and separators', async () => {
      const res = await start('customers:read events:read');
      const details = await store.device.describe(res.user_code.toLowerCase().replace('-', ' '));
      expect(details).toMatchObject({
        client_id: app.client_id,
        name: 'FacilPay CLI',
        scopes: ['customers:read', 'events:read'],
        user_code: res.user_code,
      });
    });

    it('rejects unknown user codes', async () => {
      await expect(store.device.describe('BBBB-BBBB')).rejects.toThrow('user code');
      await expect(store.device.describe('short')).rejects.toThrow('user code');
    });
  });

  describe('polling the token endpoint', () => {
    it('returns authorization_pending, then slow_down with a raised interval when polled too fast', async () => {
      const res = await start();
      await expectOAuthError(poll(res.device_code), 'authorization_pending');
      await expectOAuthError(poll(res.device_code), 'slow_down');
      expect(rows()[0].interval).toBe(10);

      // Polling again after the raised interval returns to authorization_pending.
      rows()[0].lastPolledAt = new Date(Date.now() - 11_000);
      await expectOAuthError(poll(res.device_code), 'authorization_pending');
      expect(rows()[0].interval).toBe(10);
    });

    it('issues scoped tokens after approval and treats both codes as single-use', async () => {
      const res = await start('customers:read events:read');
      await expectOAuthError(poll(res.device_code), 'authorization_pending');

      await expect(store.device.decide(merchant, { user_code: res.user_code, approved: true })).resolves.toMatchObject({
        status: 'approved', name: 'FacilPay CLI', scopes: ['customers:read', 'events:read'],
      });
      rows()[0].lastPolledAt = new Date(Date.now() - 60_000);

      const tokens = await poll(res.device_code);
      expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'customers:read events:read' });
      await expect(store.service.validateAccessToken(tokens.access_token)).resolves.toMatchObject({
        id: merchant, scopes: ['customers:read', 'events:read'],
      });
      expect(store.tables.get(OAuthGrant)).toHaveLength(1);

      await expectOAuthError(poll(res.device_code), 'invalid_grant');
      await expect(store.device.decide(merchant, { user_code: res.user_code, approved: true })).rejects.toThrow('user code');
      await expect(store.device.describe(res.user_code)).rejects.toThrow('user code');
    });

    it('returns access_denied when the merchant denies, without creating a grant', async () => {
      const res = await start();
      await store.device.decide(merchant, { user_code: res.user_code, approved: false });
      await expectOAuthError(poll(res.device_code), 'access_denied');
      expect(store.tables.get(OAuthGrant)).toHaveLength(0);
      await expect(store.device.decide(merchant, { user_code: res.user_code, approved: true })).rejects.toThrow('user code');
    });

    it('returns expired_token after 10 minutes and refuses to approve expired codes', async () => {
      const res = await start();
      rows()[0].expiresAt = new Date(Date.now() - 1);
      await expectOAuthError(poll(res.device_code), 'expired_token');
      await expect(store.device.describe(res.user_code)).rejects.toThrow('user code');
      await expect(store.device.decide(merchant, { user_code: res.user_code, approved: true })).rejects.toThrow('user code');
    });

    it('rejects unknown device codes and codes issued to another client', async () => {
      const res = await start();
      const other = await store.service.register(randomUUID(), {
        name: 'Other', redirectUris: ['https://other.example/cb'], scopes: ['customers:read'],
      });
      await expectOAuthError(poll('fp_oauth_device_unknown'), 'invalid_grant');
      await expectOAuthError(poll(res.device_code, other.client_id), 'invalid_grant');
    });

    it('rejects a wrong client secret when one is sent', async () => {
      const res = await start();
      await expectOAuthError(
        store.device.exchange({ grant_type: DEVICE_CODE_GRANT_TYPE, client_id: app.client_id, client_secret: 'nope', device_code: res.device_code }),
        'invalid_client',
        401,
      );
    });
  });

  it('prunes device codes that expired more than a day ago', async () => {
    await start();
    await start();
    rows()[0].expiresAt = new Date(Date.now() - 2 * 86_400_000);
    await store.device.pruneExpired();
    expect(rows()).toHaveLength(1);
  });

  it('keeps the authorization_code grant requiring a client secret', async () => {
    await expect(
      store.service.exchange({ grant_type: 'authorization_code', client_id: app.client_id, code: 'x' }),
    ).rejects.toThrow('client');
  });
});
