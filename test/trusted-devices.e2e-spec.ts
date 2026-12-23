// otplib ships ESM dependencies; mock it like the unit suites do.
jest.mock('otplib', () => ({
  generateSecret: jest.fn().mockReturnValue('MOCKSECRET'),
  generateURI: jest.fn().mockReturnValue('otpauth://totp/mock'),
  verifySync: jest.fn(({ token }: { token: string }) => ({ valid: token === '123456' })),
}));
jest.mock('bcrypt', () => ({
  compare: jest.fn(async (plain: string) => plain === 'P@ssw0rd!'),
  hash: jest.fn(async () => 'hashed'),
}));

import { INestApplication, UnprocessableEntityException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AuthController } from '../src/modules/auth/auth.controller';
import { AuthService } from '../src/modules/auth/auth.service';
import { TrustedDevicesController } from '../src/modules/auth/trusted-devices.controller';
import { TrustedDevicesService } from '../src/modules/auth/trusted-devices.service';
import { UsersService } from '../src/modules/users/users.service';
import { WebAuthnService } from '../src/modules/auth/webauthn.service';
import { LoginAlertsService } from '../src/modules/auth/login-alerts.service';
import { GoogleOidcService } from '../src/modules/auth/google-oidc.service';
import { Sep10Service } from '../src/modules/auth/sep10.service';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../src/modules/auth/roles.guard';
import { PermissionsGuard } from '../src/modules/auth/guards/permissions.guard';
import { trustedDevicesTestStore } from './support/trusted-devices-test-store';

describe('Trusted devices (e2e)', () => {
  let app: INestApplication<App>;
  let store: ReturnType<typeof trustedDevicesTestStore>;
  let user: Record<string, any>;
  const credentials = { email: 'jane@example.com', password: 'P@ssw0rd!' };

  beforeAll(async () => {
    store = trustedDevicesTestStore();
    const usersService = {
      findByEmail: jest.fn(async () => user),
      isAccountLocked: jest.fn().mockReturnValue(false),
      resetFailedLoginAttempts: jest.fn(),
      incrementFailedLoginAttempts: jest.fn(),
      consumeBackupCode: jest.fn().mockResolvedValue(false),
    };
    const config = {
      get: (key: string, fallback?: unknown) =>
        key === 'TWO_FACTOR_ENCRYPTION_KEY' ? 'test-two-factor-encryption-key-32chars!' : fallback,
    };
    const logger = { child: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }) };
    const authService = new AuthService(
      usersService as any,
      { signAsync: jest.fn().mockResolvedValue('access-jwt') } as any,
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
      { record: jest.fn() } as any,
      { createSession: jest.fn().mockResolvedValue({ id: 'session-1' }) } as any,
      { hasCredentials: jest.fn().mockResolvedValue(false) } as any,
      { lookupCountry: jest.fn().mockReturnValue(null) } as any,
      { sendAlertIfNeeded: jest.fn().mockResolvedValue(false) } as any,
      logger as any,
      store.service,
    );
    const encrypt = (authService as unknown as { encryptTwoFactorSecret: (s: string) => string }).encryptTwoFactorSecret.bind(authService);
    user = {
      id: '00000000-0000-4000-8000-000000000123',
      email: credentials.email,
      password: '$2b$10$stored-hash',
      isEmailVerified: true,
      isActive: true,
      twoFactorEnabled: true,
      twoFactorSecret: encrypt('JBSWY3DPEHPK3PXP'),
    };
    store.users.push(user);

    const moduleFixture = await Test.createTestingModule({
      controllers: [AuthController, TrustedDevicesController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: TrustedDevicesService, useValue: store.service },
        { provide: UsersService, useValue: usersService },
        { provide: WebAuthnService, useValue: {} },
        { provide: LoginAlertsService, useValue: {} },
        { provide: GoogleOidcService, useValue: {} },
        { provide: Sep10Service, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: any) => {
          context.switchToHttp().getRequest().user = { id: user.id };
          return true;
        },
      })
      .overrideGuard(RolesGuard).useValue({ canActivate: () => true })
      .overrideGuard(PermissionsGuard).useValue({ canActivate: () => true })
      .compile();

    app = moduleFixture.createNestApplication();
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
    await app.close();
  });

  const trustCookieFrom = (res: request.Response): string | undefined => {
    const header = res.headers['set-cookie'] as unknown as string[] | undefined;
    return header?.find((c) => c.startsWith('fp_trusted_device='));
  };
  const cookiePair = (setCookie: string) => setCookie.split(';')[0];

  it('trusts a device after 2FA, skips 2FA with its cookie, and lists/revokes it', async () => {
    await request(app.getHttpServer()).post('/v1/auth/login').send(credentials).expect(202);

    const trusted = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ ...credentials, twoFactorCode: '123456', trustDevice: true })
      .expect(200);
    const setCookie = trustCookieFrom(trusted);
    expect(setCookie).toBeDefined();
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Path=\/v1\/auth/);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    expect(setCookie).toMatch(/Expires=/);
    expect(trusted.body).toMatchObject({ access_token: 'access-jwt' });
    expect(trusted.body).not.toHaveProperty('trustedDevice');
    expect(JSON.stringify(trusted.body)).not.toContain(cookiePair(setCookie!).split('=')[1]);
    const cookie = cookiePair(setCookie!);

    const skipped = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .set('Cookie', cookie)
      .send(credentials)
      .expect(200);
    expect(skipped.body).toMatchObject({ access_token: 'access-jwt' });
    expect(skipped.body).not.toHaveProperty('2fa_required');

    const list = await request(app.getHttpServer())
      .get('/v1/auth/trusted-devices')
      .set('Cookie', cookie)
      .expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ current: true, ipAddress: expect.any(String) });
    expect(list.body[0]).not.toHaveProperty('tokenHash');

    const revoked = await request(app.getHttpServer())
      .delete(`/v1/auth/trusted-devices/${list.body[0].id}`)
      .set('Cookie', cookie)
      .expect(204);
    expect(trustCookieFrom(revoked)).toMatch(/fp_trusted_device=;/);

    await request(app.getHttpServer()).post('/v1/auth/login').set('Cookie', cookie).send(credentials).expect(202);
  });

  it('does not trust a device without a valid 2FA code', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ ...credentials, twoFactorCode: '000000', trustDevice: true })
      .expect(401);
    expect(trustCookieFrom(res)).toBeUndefined();
  });

  it('revokes trust on password change', async () => {
    const trusted = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ ...credentials, twoFactorCode: '123456', trustDevice: true })
      .expect(200);
    const cookie = cookiePair(trustCookieFrom(trusted)!);

    user.password = '$2b$10$a-new-password-hash';
    await request(app.getHttpServer()).post('/v1/auth/login').set('Cookie', cookie).send(credentials).expect(202);
    const list = await request(app.getHttpServer()).get('/v1/auth/trusted-devices').expect(200);
    expect(list.body).toHaveLength(0);
  });

  it('honours a merchant that disabled trusted devices', async () => {
    store.settings.push({ merchantId: user.id, require2fa: true, allowTrustedDevices: false });
    const res = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ ...credentials, twoFactorCode: '123456', trustDevice: true })
      .expect(200);
    expect(trustCookieFrom(res)).toBeUndefined();
    store.settings.length = 0;
  });

  it('revokes all trusted devices', async () => {
    for (let i = 0; i < 2; i += 1) {
      await request(app.getHttpServer())
        .post('/v1/auth/login')
        .send({ ...credentials, twoFactorCode: '123456', trustDevice: true })
        .expect(200);
    }
    expect((await request(app.getHttpServer()).get('/v1/auth/trusted-devices').expect(200)).body).toHaveLength(2);
    await request(app.getHttpServer()).delete('/v1/auth/trusted-devices').expect(204);
    expect((await request(app.getHttpServer()).get('/v1/auth/trusted-devices').expect(200)).body).toHaveLength(0);
  });

  it('rejects a non-UUID device id', async () => {
    await request(app.getHttpServer()).delete('/v1/auth/trusted-devices/not-a-uuid').expect(400);
  });
});
