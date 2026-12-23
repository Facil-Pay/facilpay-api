import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { of } from 'rxjs';
import { AppLogger } from '../logger/logger.service';
import { UsersService } from '../users/users.service';
import { AuthService } from './auth.service';
import { GoogleOidcService } from './google-oidc.service';

const CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
const CLIENT_SECRET = 'test-client-secret';
const REDIRECT_URI = 'https://api.test.local/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

function base64Url(input: string): string {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** Builds an unsigned JWT-shaped ID token. The service decodes the payload only. */
function idToken(claims: Record<string, unknown>): string {
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64Url(
    JSON.stringify({
      iss: ISSUER,
      aud: CLIENT_ID,
      email: 'person@example.com',
      email_verified: true,
      ...claims,
    }),
  );
  return `${header}.${payload}.signature`;
}

interface Harness {
  service: GoogleOidcService;
  httpService: { post: jest.Mock };
  usersService: {
    findByEmail: jest.Mock;
    create: jest.Mock;
    markEmailVerified?: jest.Mock;
  };
  authService: { completeOAuthLogin: jest.Mock };
}

function createHarness(configOverrides: Record<string, string> = {}): Harness {
  const config: Record<string, string> = {
    GOOGLE_CLIENT_ID: CLIENT_ID,
    GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    GOOGLE_REDIRECT_URI: REDIRECT_URI,
    GOOGLE_OIDC_ISSUER: ISSUER,
    ...configOverrides,
  };
  const configService = {
    get: jest.fn((key: string, fallback?: string) => config[key] ?? fallback),
  } as unknown as ConfigService;
  const httpService = { post: jest.fn() };
  const usersService = {
    findByEmail: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockResolvedValue({ id: 'new-user' }),
  };
  const authService = {
    completeOAuthLogin: jest.fn().mockResolvedValue({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      user: { id: 'user-1' },
    }),
  };
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const appLogger = { child: jest.fn(() => logger) } as unknown as AppLogger;

  const service = new GoogleOidcService(
    configService,
    httpService as unknown as HttpService,
    authService as unknown as AuthService,
    usersService as unknown as UsersService,
    appLogger,
  );
  return { service, httpService, usersService, authService };
}

function mockTokenExchange(harness: Harness, token: string) {
  harness.httpService.post.mockReturnValue(
    of({ data: { id_token: token, access_token: 'g-at' } }),
  );
}

describe('GoogleOidcService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('buildAuthorizeUrl', () => {
    it('includes the state, PKCE challenge and configured client and redirect', async () => {
      const { service } = createHarness();
      const result = await service.buildAuthorizeUrl();
      const url = new URL(result.url);

      expect(url.origin + url.pathname).toBe(`${ISSUER}/o/oauth2/v2/auth`);
      expect(url.searchParams.get('state')).toBe(result.state);
      expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
      expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
      expect(url.searchParams.get('code_challenge')).toBe(result.codeChallenge);
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    });

    it('requests the openid, email and profile scopes', async () => {
      const { service } = createHarness();
      const result = await service.buildAuthorizeUrl();

      expect(new URL(result.url).searchParams.get('scope')).toBe(
        'openid email profile',
      );
    });

    it('uses the redirect URI override when given', async () => {
      const { service } = createHarness();
      const override = 'https://app.test.local/callback';
      const result = await service.buildAuthorizeUrl(override);

      expect(new URL(result.url).searchParams.get('redirect_uri')).toBe(
        override,
      );
    });

    it('throws when Google sign-in is not configured', async () => {
      const { service } = createHarness({ GOOGLE_CLIENT_ID: '' });
      await expect(service.buildAuthorizeUrl()).rejects.toThrow(
        'Google sign-in is not configured',
      );
    });
  });

  describe('handleCallback', () => {
    it('rejects an unknown state before calling Google', async () => {
      const harness = createHarness();
      await expect(
        harness.service.handleCallback('code', 'verifier', 'unknown-state'),
      ).rejects.toThrow('Invalid or expired Google sign-in state');
      expect(harness.httpService.post).not.toHaveBeenCalled();
    });

    it('rejects an ID token from an unexpected issuer', async () => {
      const harness = createHarness();
      const { state, codeVerifier } = await harness.service.buildAuthorizeUrl();
      mockTokenExchange(harness, idToken({ iss: 'https://evil.example.com' }));

      await expect(
        harness.service.handleCallback('code', codeVerifier, state),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(harness.authService.completeOAuthLogin).not.toHaveBeenCalled();
    });

    it('rejects an unverified Google email', async () => {
      const harness = createHarness();
      const { state, codeVerifier } = await harness.service.buildAuthorizeUrl();
      mockTokenExchange(harness, idToken({ email_verified: false }));

      await expect(
        harness.service.handleCallback('code', codeVerifier, state),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(harness.usersService.create).not.toHaveBeenCalled();
      expect(harness.authService.completeOAuthLogin).not.toHaveBeenCalled();
    });

    it('links an existing verified user by email when confirmLink is set', async () => {
      const harness = createHarness();
      const { state, codeVerifier } = await harness.service.buildAuthorizeUrl();
      mockTokenExchange(harness, idToken({ email: 'Person@Example.com' }));
      harness.usersService.findByEmail.mockResolvedValue({
        id: 'existing-user',
        email: 'person@example.com',
        isEmailVerified: true,
        isActive: true,
        deletedAt: null,
      });

      const result = await harness.service.handleCallback(
        'code',
        codeVerifier,
        state,
        undefined,
        true,
        '127.0.0.1',
        'jest',
      );

      expect(harness.usersService.findByEmail).toHaveBeenCalledWith(
        'person@example.com',
      );
      expect(harness.usersService.create).not.toHaveBeenCalled();
      expect(harness.authService.completeOAuthLogin).toHaveBeenCalledWith(
        'existing-user',
        '127.0.0.1',
        'jest',
      );
      expect(result.access_token).toBe('access-token');
    });

    it('requires confirmLink before linking an existing account', async () => {
      const harness = createHarness();
      const { state, codeVerifier } = await harness.service.buildAuthorizeUrl();
      mockTokenExchange(harness, idToken({}));
      harness.usersService.findByEmail.mockResolvedValue({
        id: 'existing-user',
        isEmailVerified: true,
        isActive: true,
        deletedAt: null,
      });

      await expect(
        harness.service.handleCallback(
          'code',
          codeVerifier,
          state,
          undefined,
          false,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(harness.authService.completeOAuthLogin).not.toHaveBeenCalled();
    });

    it('creates a new verified user when no account exists for the email', async () => {
      const harness = createHarness();
      const { state, codeVerifier } = await harness.service.buildAuthorizeUrl();
      mockTokenExchange(harness, idToken({ email: 'new.person@example.com' }));
      harness.usersService.findByEmail
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'new-user',
          email: 'new.person@example.com',
        });

      await harness.service.handleCallback('code', codeVerifier, state);

      expect(harness.usersService.create).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'new.person@example.com' }),
      );
      expect(harness.authService.completeOAuthLogin).toHaveBeenCalledWith(
        'new-user',
        undefined,
        undefined,
      );
    });
  });
});
