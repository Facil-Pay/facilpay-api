import { createHash } from 'crypto';
import { trustedDevicesTestStore } from '../../../test/support/trusted-devices-test-store';
import {
  TRUSTED_DEVICE_COOKIE,
  TRUSTED_DEVICE_TTL_DAYS,
  TrustableUser,
  describeUserAgent,
  readCookie,
} from './trusted-devices.service';

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_2) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

describe('TrustedDevicesService', () => {
  let store: ReturnType<typeof trustedDevicesTestStore>;
  let user: TrustableUser;

  beforeEach(() => {
    store = trustedDevicesTestStore();
    user = { id: 'user-1', password: '$2b$10$hash', twoFactorEnabled: true, twoFactorSecret: 'enc:secret' };
    store.users.push({ ...user });
  });

  const issue = async (target: TrustableUser = user) => {
    const issued = await store.service.issue(target, { ipAddress: '203.0.113.7', userAgent: CHROME_MAC });
    if (!issued) throw new Error('expected a trusted device');
    return issued;
  };

  describe('issue', () => {
    it('stores only a hash of the device token and returns a signed cookie value valid for 30 days', async () => {
      const before = Date.now();
      const issued = await issue();
      const [token, signature] = issued.cookieValue.split('.');

      expect(signature).toBeTruthy();
      expect(store.devices).toHaveLength(1);
      expect(store.devices[0].tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
      expect(JSON.stringify(store.devices)).not.toContain(token);
      expect(store.devices[0]).toMatchObject({ userId: 'user-1', label: 'Chrome on macOS', ipAddress: '203.0.113.7' });
      expect(issued.expiresAt.getTime()).toBeGreaterThanOrEqual(before + TRUSTED_DEVICE_TTL_DAYS * 86_400_000);
    });

    it('refuses to trust a device when the merchant disabled trusted devices', async () => {
      store.settings.push({ merchantId: 'user-1', allowTrustedDevices: false });
      await expect(store.service.issue(user)).resolves.toBeNull();
      expect(store.devices).toHaveLength(0);
    });

    it('refuses when any team the user belongs to disabled trusted devices', async () => {
      store.members.push({ userId: 'user-1', merchantId: 'merchant-9' });
      store.settings.push({ merchantId: 'merchant-9', require2fa: true, allowTrustedDevices: false });
      await expect(store.service.issue(user)).resolves.toBeNull();
    });
  });

  describe('verify', () => {
    it('accepts a valid cookie and records its use', async () => {
      const issued = await issue();
      const device = await store.service.verify(user, issued.cookieValue);
      expect(device?.id).toBe(issued.deviceId);
      expect(store.devices[0].lastUsedAt).toBeInstanceOf(Date);
    });

    it('rejects tampered, unsigned or foreign cookies', async () => {
      const issued = await issue();
      const [token] = issued.cookieValue.split('.');
      await expect(store.service.verify(user, `${token}.forged`)).resolves.toBeNull();
      await expect(store.service.verify(user, token)).resolves.toBeNull();
      await expect(store.service.verify(user, undefined)).resolves.toBeNull();
      await expect(
        store.service.verify({ ...user, id: 'someone-else' }, issued.cookieValue),
      ).resolves.toBeNull();

      const otherSecret = trustedDevicesTestStore('another-secret');
      otherSecret.devices.push(...store.devices);
      await expect(otherSecret.service.verify(user, issued.cookieValue)).resolves.toBeNull();
    });

    it('revokes trust on password change', async () => {
      const issued = await issue();
      await expect(store.service.verify({ ...user, password: '$2b$10$new-hash' }, issued.cookieValue)).resolves.toBeNull();
      expect(store.devices).toHaveLength(0);
    });

    it('revokes trust on 2FA reset (disable or new authenticator secret)', async () => {
      const first = await issue();
      await expect(
        store.service.verify({ ...user, twoFactorSecret: 'enc:new-secret' }, first.cookieValue),
      ).resolves.toBeNull();

      const second = await issue();
      await expect(
        store.service.verify({ ...user, twoFactorEnabled: false, twoFactorSecret: null }, second.cookieValue),
      ).resolves.toBeNull();
      expect(store.devices).toHaveLength(0);
    });

    it('rejects and removes expired devices', async () => {
      const issued = await issue();
      store.devices[0].expiresAt = new Date(Date.now() - 1);
      await expect(store.service.verify(user, issued.cookieValue)).resolves.toBeNull();
      expect(store.devices).toHaveLength(0);
    });

    it('stops honouring existing devices once the merchant disables trusted devices', async () => {
      const issued = await issue();
      store.settings.push({ merchantId: 'user-1', allowTrustedDevices: false });
      await expect(store.service.verify(user, issued.cookieValue)).resolves.toBeNull();
    });
  });

  describe('list and revoke', () => {
    it('lists live devices, flags the current one and drops invalidated ones', async () => {
      const current = await issue();
      await issue();
      const stale = await issue();
      store.devices.find((d) => d.id === stale.deviceId)!.securityStamp = 'f'.repeat(64);

      const list = await store.service.list('user-1', current.cookieValue);
      expect(list).toHaveLength(2);
      expect(list.filter((d) => d.current).map((d) => d.id)).toEqual([current.deviceId]);
      expect(list[0]).not.toHaveProperty('tokenHash');
      expect(store.devices.map((d) => d.id)).not.toContain(stale.deviceId);
    });

    it('revokes one device, reporting whether it was the current one', async () => {
      const current = await issue();
      const other = await issue();
      await expect(store.service.revoke('user-1', other.deviceId, current.cookieValue)).resolves.toEqual({ current: false });
      await expect(store.service.revoke('user-1', current.deviceId, current.cookieValue)).resolves.toEqual({ current: true });
      expect(store.devices).toHaveLength(0);
    });

    it("cannot revoke another user's device", async () => {
      const issued = await issue();
      await expect(store.service.revoke('user-2', issued.deviceId)).rejects.toThrow('not found');
      expect(store.devices).toHaveLength(1);
    });

    it('revokes all devices for a user', async () => {
      await issue();
      await issue();
      await expect(store.service.revokeAll('user-1')).resolves.toBe(2);
      expect(store.devices).toHaveLength(0);
    });
  });

  describe('cookie helpers', () => {
    it('produces httpOnly cookie options scoped to /v1/auth', () => {
      const expires = new Date(Date.now() + 1000);
      expect(store.service.cookieOptions(expires)).toMatchObject({ httpOnly: true, sameSite: 'strict', path: '/v1/auth', expires });
    });

    it('reads the trust cookie from a Cookie header', () => {
      expect(readCookie(`a=1; ${TRUSTED_DEVICE_COOKIE}=abc.def; b=2`, TRUSTED_DEVICE_COOKIE)).toBe('abc.def');
      expect(readCookie(undefined, TRUSTED_DEVICE_COOKIE)).toBeUndefined();
      expect(readCookie('other=1', TRUSTED_DEVICE_COOKIE)).toBeUndefined();
    });

    it('labels common user agents', () => {
      expect(describeUserAgent(CHROME_MAC)).toBe('Chrome on macOS');
      expect(describeUserAgent(undefined)).toBeNull();
    });
  });
});
