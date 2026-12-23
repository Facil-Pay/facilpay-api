// otplib ships ESM dependencies; mock it the same way auth.service.spec.ts does.
jest.mock('otplib', () => ({
  generateSecret: jest.fn().mockReturnValue('MOCKSECRET'),
  generateURI: jest.fn().mockReturnValue('otpauth://totp/mock'),
  verifySync: jest.fn().mockReturnValue({ valid: false }),
}));
jest.mock('bcrypt');

import * as bcrypt from 'bcrypt';
import * as otplib from 'otplib';
import { AuthService } from './auth.service';
import { trustedDevicesTestStore } from '../../../test/support/trusted-devices-test-store';

describe('AuthService login with trusted devices', () => {
  let store: ReturnType<typeof trustedDevicesTestStore>;
  let service: AuthService;
  let user: Record<string, any>;
  const audit = { record: jest.fn() };
  const users = {
    findByEmail: jest.fn(),
    isAccountLocked: jest.fn().mockReturnValue(false),
    resetFailedLoginAttempts: jest.fn(),
    incrementFailedLoginAttempts: jest.fn(),
    consumeBackupCode: jest.fn().mockResolvedValue(false),
    findByIdWithSecrets: jest.fn(),
    disableTwoFactor: jest.fn(),
    enableTwoFactor: jest.fn(),
  };

  const encryptSecret = (secret: string) =>
    (service as unknown as { encryptTwoFactorSecret: (s: string) => string }).encryptTwoFactorSecret(secret);

  beforeEach(() => {
    jest.clearAllMocks();
    store = trustedDevicesTestStore();
    const config = {
      get: (key: string, fallback?: unknown) =>
        key === 'TWO_FACTOR_ENCRYPTION_KEY' ? 'test-two-factor-encryption-key-32chars!' : fallback,
    };
    const logger = { child: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }) };
    service = new AuthService(
      users as any,
      { signAsync: jest.fn().mockResolvedValue('jwt') } as any,
      {} as any,
      config as any,
      store.dataSource,
      {} as any,
      {} as any,
      { record: jest.fn() } as any,
      { save: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
      audit as any,
      { createSession: jest.fn().mockResolvedValue({ id: 'session-1' }) } as any,
      { hasCredentials: jest.fn().mockResolvedValue(false) } as any,
      { lookupCountry: jest.fn().mockReturnValue(null) } as any,
      { sendAlertIfNeeded: jest.fn().mockResolvedValue(false) } as any,
      logger as any,
      store.service,
    );
    user = {
      id: 'user-1',
      email: 'jane@example.com',
      password: '$2b$10$stored-hash',
      isEmailVerified: true,
      isActive: true,
      twoFactorEnabled: true,
      twoFactorSecret: encryptSecret('JBSWY3DPEHPK3PXP'),
    };
    users.findByEmail.mockResolvedValue(user);
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);
    (otplib.verifySync as jest.Mock).mockReturnValue({ valid: true });
  });

  const login = (extra: Record<string, unknown> = {}, cookie?: string) =>
    service.login({ email: user.email, password: 'correct', ...extra } as any, '203.0.113.7', 'Mozilla/5.0 Chrome/120.0', cookie);

  it('trusts the device only when requested with a valid 2FA code', async () => {
    const plain = await login({ twoFactorCode: '123456' });
    expect(plain.trustedDevice).toBeUndefined();

    const trusted = await login({ twoFactorCode: '123456', trustDevice: true });
    expect(trusted.access_token).toBe('jwt');
    expect(trusted.trustedDevice?.cookieValue).toMatch(/^[\w-]+\.[\w-]+$/);
    expect(store.devices).toHaveLength(1);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.trusted_device.created' }));
  });

  it('never trusts a device when the 2FA code is wrong', async () => {
    (otplib.verifySync as jest.Mock).mockReturnValue({ valid: false });
    await expect(login({ twoFactorCode: '000000', trustDevice: true })).rejects.toThrow('Invalid two-factor code');
    expect(store.devices).toHaveLength(0);
  });

  it('skips the 2FA prompt for a trusted device but still requires the password', async () => {
    const { trustedDevice } = await login({ twoFactorCode: '123456', trustDevice: true });

    const result = await login({}, trustedDevice!.cookieValue);
    expect(result['2fa_required']).toBeUndefined();
    expect(result.access_token).toBe('jwt');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.login.trusted_device' }));

    (bcrypt.compare as jest.Mock).mockResolvedValue(false);
    await expect(login({}, trustedDevice!.cookieValue)).rejects.toThrow('Invalid credentials');
  });

  it('still prompts for 2FA without a cookie or with a forged one', async () => {
    await expect(login()).resolves.toMatchObject({ '2fa_required': true });
    await expect(login({}, 'forged.cookie')).resolves.toMatchObject({ '2fa_required': true });
  });

  it('prompts for 2FA again after a password change', async () => {
    const { trustedDevice } = await login({ twoFactorCode: '123456', trustDevice: true });
    user.password = '$2b$10$changed-hash';
    await expect(login({}, trustedDevice!.cookieValue)).resolves.toMatchObject({ '2fa_required': true });
  });

  it('prompts for 2FA again after a 2FA reset', async () => {
    const { trustedDevice } = await login({ twoFactorCode: '123456', trustDevice: true });
    user.twoFactorSecret = encryptSecret('NEWSECRETNEWSECR');
    await expect(login({}, trustedDevice!.cookieValue)).resolves.toMatchObject({ '2fa_required': true });
  });

  it('ignores trustDevice and existing trust when the merchant disabled trusted devices', async () => {
    const { trustedDevice } = await login({ twoFactorCode: '123456', trustDevice: true });
    store.settings.push({ merchantId: 'user-1', require2fa: true, allowTrustedDevices: false });

    await expect(login({}, trustedDevice!.cookieValue)).resolves.toMatchObject({ '2fa_required': true });
    const result = await login({ twoFactorCode: '123456', trustDevice: true });
    expect(result.access_token).toBe('jwt');
    expect(result.trustedDevice).toBeUndefined();
    expect(store.devices).toHaveLength(1);
  });

  it('deletes trusted devices when 2FA is disabled', async () => {
    await login({ twoFactorCode: '123456', trustDevice: true });
    users.findByIdWithSecrets.mockResolvedValue({ ...user, failedLoginAttempts: 0 });
    await service.disableTwoFactor('user-1', { password: 'correct' } as any);
    expect(users.disableTwoFactor).toHaveBeenCalledWith('user-1');
    expect(store.devices).toHaveLength(0);
  });
});
