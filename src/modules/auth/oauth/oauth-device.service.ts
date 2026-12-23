import { HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomBytes, randomInt, timingSafeEqual } from 'crypto';
import { DataSource, LessThan, Repository } from 'typeorm';
import { OAuthClient, OAuthDeviceCode, OAuthGrant } from './oauth.entity';
import { DeviceApprovalDto, DeviceAuthorizationRequestDto, OAuthTokenDto } from './oauth.dto';
import { OAuthService, hashOAuthToken } from './oauth.service';
import { UsersService } from '../../users/users.service';
import { GRANULAR_SCOPE_PATTERN } from '../../api-keys/scopes';

/** Device and user codes expire 10 minutes after issue (RFC 8628 §3.2 expires_in). */
export const DEVICE_CODE_TTL_SECONDS = 600;
/** Default minimum polling interval (RFC 8628 §3.2 interval). */
export const DEVICE_POLL_INTERVAL_SECONDS = 5;
/** Added to the interval on every slow_down response (RFC 8628 §3.5). */
export const DEVICE_SLOW_DOWN_INCREMENT_SECONDS = 5;

/** RFC 8628 §6.1: base-20 consonant alphabet avoids vowels (no words) and look-alike characters. */
const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
const USER_CODE_LENGTH = 8;

export type DeviceFlowErrorCode =
  | 'authorization_pending'
  | 'slow_down'
  | 'access_denied'
  | 'expired_token'
  | 'invalid_grant'
  | 'invalid_client'
  | 'invalid_scope'
  | 'invalid_request';

/** OAuth error response body `{ error, error_description }` (RFC 6749 §5.2, RFC 8628 §3.5). */
export class OAuthDeviceError extends HttpException {
  constructor(
    readonly error: DeviceFlowErrorCode,
    description: string,
    status: number = error === 'invalid_client' ? HttpStatus.UNAUTHORIZED : HttpStatus.BAD_REQUEST,
  ) {
    super({ error, error_description: description }, status);
  }
}

/** Uppercases and drops separators so "wdjb mjht" and "WDJB-MJHT" match. */
export function normalizeUserCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z]/g, '');
}

export function formatUserCode(normalized: string): string {
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}

export function generateUserCode(): string {
  let code = '';
  for (let i = 0; i < USER_CODE_LENGTH; i += 1) code += USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)];
  return code;
}

type PollOutcome =
  | { error: DeviceFlowErrorCode; description: string }
  | { tokens: Awaited<ReturnType<OAuthService['issue']>> };

@Injectable()
export class OAuthDeviceService {
  constructor(
    @InjectRepository(OAuthClient) private readonly clients: Repository<OAuthClient>,
    @InjectRepository(OAuthDeviceCode) private readonly deviceCodes: Repository<OAuthDeviceCode>,
    private readonly dataSource: DataSource,
    private readonly oauth: OAuthService,
    private readonly users: UsersService,
  ) {}

  verificationUri(): string {
    const configured = process.env.OAUTH_DEVICE_VERIFICATION_URI?.trim();
    if (configured) return configured;
    return `${(process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '')}/device`;
  }

  /** POST /v1/oauth/device/code — RFC 8628 §3.1/§3.2. */
  async requestCode(dto: DeviceAuthorizationRequestDto) {
    const client = await this.authenticateClient(dto.client_id, dto.client_secret);
    const scopes = [...new Set(dto.scope.split(' ').filter(Boolean))];
    if (!scopes.length || scopes.some((scope) => !GRANULAR_SCOPE_PATTERN.test(scope) || !client.scopes.includes(scope))) {
      throw new OAuthDeviceError('invalid_scope', 'Requested scopes must be registered for this app');
    }

    const deviceCode = `fp_oauth_device_${randomBytes(32).toString('base64url')}`;
    const userCode = await this.uniqueUserCode();
    await this.deviceCodes.save(this.deviceCodes.create({
      clientId: client.id,
      deviceCodeHash: hashOAuthToken(deviceCode),
      userCodeHash: hashOAuthToken(userCode),
      scopes,
      status: 'pending',
      merchantId: null,
      grantId: null,
      interval: DEVICE_POLL_INTERVAL_SECONDS,
      lastPolledAt: null,
      decidedAt: null,
      expiresAt: new Date(Date.now() + DEVICE_CODE_TTL_SECONDS * 1000),
    }));

    const verificationUri = this.verificationUri();
    const complete = new URL(verificationUri);
    complete.searchParams.set('user_code', formatUserCode(userCode));
    return {
      device_code: deviceCode,
      user_code: formatUserCode(userCode),
      verification_uri: verificationUri,
      verification_uri_complete: complete.toString(),
      expires_in: DEVICE_CODE_TTL_SECONDS,
      interval: DEVICE_POLL_INTERVAL_SECONDS,
    };
  }

  /** GET /v1/oauth/device — data for the approval page: app name and requested scopes. */
  async describe(userCode: string) {
    const normalized = normalizeUserCode(userCode);
    const record = normalized.length === USER_CODE_LENGTH
      ? await this.deviceCodes.findOneBy({ userCodeHash: hashOAuthToken(normalized) })
      : null;
    if (!this.isPending(record)) throw this.invalidUserCode();
    const client = await this.clients.findOneBy({ id: record.clientId, isActive: true });
    if (!client) throw this.invalidUserCode();
    return {
      client_id: client.id,
      name: client.name,
      scopes: record.scopes,
      user_code: formatUserCode(normalized),
      expires_at: record.expiresAt.toISOString(),
    };
  }

  /** POST /v1/oauth/device/approve — single-use approve or deny by the signed-in merchant. */
  async decide(merchantId: string, dto: DeviceApprovalDto) {
    const normalized = normalizeUserCode(dto.user_code);
    if (normalized.length !== USER_CODE_LENGTH) throw this.invalidUserCode();
    if (dto.approved) await this.users.assertMerchantActive(merchantId);

    return this.dataSource.transaction(async (manager) => {
      const record = await manager.findOne(OAuthDeviceCode, {
        where: { userCodeHash: hashOAuthToken(normalized) },
        lock: { mode: 'pessimistic_write' },
      });
      if (!this.isPending(record)) throw this.invalidUserCode();
      const client = await manager.findOneBy(OAuthClient, { id: record.clientId, isActive: true });
      if (!client) throw this.invalidUserCode();

      record.status = dto.approved ? 'approved' : 'denied';
      record.merchantId = merchantId;
      record.decidedAt = new Date();
      await manager.save(OAuthDeviceCode, record);
      return { status: record.status, client_id: client.id, name: client.name, scopes: record.scopes };
    });
  }

  /** POST /v1/oauth/token with grant_type=urn:ietf:params:oauth:grant-type:device_code — RFC 8628 §3.4/§3.5. */
  async exchange(dto: OAuthTokenDto) {
    const client = await this.authenticateClient(dto.client_id, dto.client_secret);
    if (!dto.device_code) throw new OAuthDeviceError('invalid_request', 'device_code is required');
    const deviceCodeHash = hashOAuthToken(dto.device_code);

    // Outcomes are returned rather than thrown inside the transaction so that the
    // polling bookkeeping (lastPolledAt, raised interval) is committed.
    const outcome: PollOutcome = await this.dataSource.transaction(async (manager) => {
      const record = await manager.findOne(OAuthDeviceCode, {
        where: { deviceCodeHash },
        lock: { mode: 'pessimistic_write' },
      });
      if (!record || record.clientId !== client.id) {
        return { error: 'invalid_grant', description: 'Unknown device code' };
      }
      if (record.status === 'consumed') {
        return { error: 'invalid_grant', description: 'Device code has already been used' };
      }
      const now = Date.now();
      if (record.expiresAt.getTime() <= now) {
        return { error: 'expired_token', description: 'Device code expired; request a new one' };
      }
      if (record.status === 'denied') {
        return { error: 'access_denied', description: 'The merchant denied the authorization request' };
      }
      if (record.status === 'pending') {
        const tooFast = record.lastPolledAt !== null && now - record.lastPolledAt.getTime() < record.interval * 1000;
        if (tooFast) record.interval += DEVICE_SLOW_DOWN_INCREMENT_SECONDS;
        record.lastPolledAt = new Date(now);
        await manager.save(OAuthDeviceCode, record);
        return tooFast
          ? { error: 'slow_down', description: `Polling too fast; wait at least ${record.interval} seconds between requests` }
          : { error: 'authorization_pending', description: 'The merchant has not approved the request yet' };
      }

      // Approved: consume the device code and issue tokens under a new grant.
      await this.users.assertMerchantActive(record.merchantId!);
      const grant = await manager.save(OAuthGrant, manager.create(OAuthGrant, {
        clientId: client.id, merchantId: record.merchantId!, scopes: record.scopes, revokedAt: null,
      }));
      record.status = 'consumed';
      record.grantId = grant.id;
      await manager.save(OAuthDeviceCode, record);
      return { tokens: await this.oauth.issue(manager, grant) };
    });

    if ('error' in outcome) throw new OAuthDeviceError(outcome.error, outcome.description);
    return outcome.tokens;
  }

  /** Expired device codes are useless after their 10-minute window; keep a day for diagnostics. */
  @Cron(CronExpression.EVERY_HOUR)
  async pruneExpired(): Promise<void> {
    await this.deviceCodes.delete({ expiresAt: LessThan(new Date(Date.now() - 86_400_000)) });
  }

  private async authenticateClient(clientId: string, secret?: string): Promise<OAuthClient> {
    const client = await this.clients.createQueryBuilder('client').addSelect('client.secretHash')
      .where('client.id = :id AND client.isActive = true', { id: clientId }).getOne();
    if (!client) throw new OAuthDeviceError('invalid_client', 'Unknown or inactive OAuth client');
    if (secret !== undefined) {
      const actual = Buffer.from(hashOAuthToken(secret), 'hex');
      const expected = Buffer.from(client.secretHash ?? '', 'hex');
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        throw new OAuthDeviceError('invalid_client', 'Invalid OAuth client credentials');
      }
    }
    return client;
  }

  private async uniqueUserCode(): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generateUserCode();
      if (!await this.deviceCodes.existsBy({ userCodeHash: hashOAuthToken(code) })) return code;
    }
    throw new HttpException('Could not allocate a device user code; retry', HttpStatus.SERVICE_UNAVAILABLE);
  }

  private isPending(record: OAuthDeviceCode | null): record is OAuthDeviceCode {
    return !!record && record.status === 'pending' && record.expiresAt.getTime() > Date.now();
  }

  private invalidUserCode() {
    return new NotFoundException('Invalid, expired or already used user code');
  }
}
