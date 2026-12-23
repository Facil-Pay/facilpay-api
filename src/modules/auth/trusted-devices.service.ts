import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { DataSource, In, Repository } from 'typeorm';
import type { CookieOptions } from 'express';
import { TrustedDevice } from './entities/trusted-device.entity';
import { User } from '../users/user.entity';
import { MerchantMember } from '../team/entities/merchant-member.entity';
import { MerchantSettings } from '../merchants/entities/merchant-settings.entity';

export const TRUSTED_DEVICE_COOKIE = 'fp_trusted_device';
export const TRUSTED_DEVICE_TTL_DAYS = 30;
const TRUSTED_DEVICE_TTL_MS = TRUSTED_DEVICE_TTL_DAYS * 86_400_000;
/** The cookie is only needed by /v1/auth/login and /v1/auth/trusted-devices. */
const COOKIE_PATH = '/v1/auth';

export type TrustableUser = Pick<User, 'id' | 'password' | 'twoFactorEnabled' | 'twoFactorSecret'>;

export interface IssuedTrustedDevice {
  /** Signed cookie value: `<token>.<hmac>`. Never returned in a response body. */
  cookieValue: string;
  expiresAt: Date;
  deviceId: string;
}

export interface TrustedDeviceView {
  id: string;
  label: string | null;
  ipAddress: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date;
  current: boolean;
}

/** Reads one cookie from a raw Cookie header without depending on cookie-parser. */
export function readCookie(header: string | string[] | undefined, name: string): string | undefined {
  const raw = Array.isArray(header) ? header.join('; ') : header;
  if (!raw) return undefined;
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}

/** Short, human-readable label from a User-Agent string, e.g. "Chrome on macOS". */
export function describeUserAgent(userAgent?: string): string | null {
  if (!userAgent) return null;
  const browser =
    /Edg\//.test(userAgent) ? 'Edge'
      : /OPR\/|Opera/.test(userAgent) ? 'Opera'
        : /Firefox\//.test(userAgent) ? 'Firefox'
          : /Chrome\//.test(userAgent) ? 'Chrome'
            : /Safari\//.test(userAgent) ? 'Safari'
              : null;
  const os =
    /iPhone|iPad|iPod/.test(userAgent) ? 'iOS'
      : /Android/.test(userAgent) ? 'Android'
        : /Mac OS X|Macintosh/.test(userAgent) ? 'macOS'
          : /Windows/.test(userAgent) ? 'Windows'
            : /Linux/.test(userAgent) ? 'Linux'
              : null;
  if (browser && os) return `${browser} on ${os}`;
  return (browser ?? os ?? userAgent).slice(0, 255);
}

@Injectable()
export class TrustedDevicesService {
  private readonly secret: string;

  constructor(
    @InjectRepository(TrustedDevice) private readonly devices: Repository<TrustedDevice>,
    private readonly dataSource: DataSource,
    configService: ConfigService,
  ) {
    this.secret =
      configService.get<string>('TRUSTED_DEVICE_SECRET') ||
      configService.get<string>('JWT_SECRET') ||
      'your-secret-key';
  }

  /**
   * Fingerprint of the credentials that authorised the trust. Any password
   * change or 2FA reset (disable, re-enrolment, admin reset) changes it.
   */
  securityStamp(user: TrustableUser): string {
    return createHmac('sha256', this.secret)
      .update(['trusted-device-stamp', user.id, user.password ?? '', String(!!user.twoFactorEnabled), user.twoFactorSecret ?? ''].join('\0'))
      .digest('hex');
  }

  cookieOptions(expiresAt?: Date): CookieOptions {
    const configured = (process.env.TRUSTED_DEVICE_COOKIE_SAMESITE ?? 'strict').toLowerCase();
    const sameSite: CookieOptions['sameSite'] = configured === 'lax' || configured === 'none' ? configured : 'strict';
    return {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production' || sameSite === 'none',
      sameSite,
      path: COOKIE_PATH,
      ...(expiresAt ? { expires: expiresAt } : {}),
    };
  }

  /** True unless the user's own merchant account or a team they belong to disabled trusted devices. */
  async isAllowed(userId: string): Promise<boolean> {
    const memberships = await this.dataSource.getRepository(MerchantMember).findBy({ userId });
    const merchantIds = [userId, ...memberships.map((member) => member.merchantId)];
    return !(await this.dataSource.getRepository(MerchantSettings).existsBy({
      merchantId: In(merchantIds),
      allowTrustedDevices: false,
    }));
  }

  /** Trusts the current device after a successful 2FA check. Returns null when policy forbids it. */
  async issue(
    user: TrustableUser,
    context: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<IssuedTrustedDevice | null> {
    if (!(await this.isAllowed(user.id))) return null;
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + TRUSTED_DEVICE_TTL_MS);
    const device = await this.devices.save(this.devices.create({
      userId: user.id,
      tokenHash: this.hashToken(token),
      securityStamp: this.securityStamp(user),
      label: describeUserAgent(context.userAgent),
      ipAddress: context.ipAddress?.slice(0, 64) ?? null,
      expiresAt,
      lastUsedAt: null,
    }));
    return { cookieValue: `${token}.${this.sign(token)}`, expiresAt, deviceId: device.id };
  }

  /**
   * Returns the trusted device for a cookie when it is validly signed, belongs
   * to the user, has not expired, still matches the user's credentials and is
   * allowed by merchant policy. Stale records are deleted.
   */
  async verify(user: TrustableUser, cookieValue: string | undefined): Promise<TrustedDevice | null> {
    const token = this.unsign(cookieValue);
    if (!token) return null;
    const device = await this.devices.findOneBy({ tokenHash: this.hashToken(token), userId: user.id });
    if (!device) return null;
    if (device.expiresAt.getTime() <= Date.now() || !this.sameStamp(device.securityStamp, this.securityStamp(user))) {
      await this.devices.delete({ id: device.id });
      return null;
    }
    if (!(await this.isAllowed(user.id))) return null;
    device.lastUsedAt = new Date();
    await this.devices.save(device);
    return device;
  }

  /** Lists the user's devices that still skip 2FA, marking the one that sent the cookie. */
  async list(userId: string, cookieValue?: string): Promise<TrustedDeviceView[]> {
    const user = await this.dataSource.getRepository(User).findOneBy({ id: userId });
    if (!user) return [];
    const stamp = this.securityStamp(user);
    const now = Date.now();
    const devices = await this.devices.find({ where: { userId }, order: { createdAt: 'DESC' } });
    const stale = devices.filter((d) => d.expiresAt.getTime() <= now || !this.sameStamp(d.securityStamp, stamp));
    if (stale.length) await this.devices.delete({ id: In(stale.map((d) => d.id)) });

    const token = this.unsign(cookieValue);
    const currentHash = token ? this.hashToken(token) : null;
    return devices
      .filter((d) => !stale.includes(d))
      .map((d) => ({
        id: d.id,
        label: d.label,
        ipAddress: d.ipAddress,
        createdAt: d.createdAt,
        lastUsedAt: d.lastUsedAt,
        expiresAt: d.expiresAt,
        current: d.tokenHash === currentHash,
      }));
  }

  /** Revokes one device; returns whether it was the device that sent the cookie. */
  async revoke(userId: string, id: string, cookieValue?: string): Promise<{ current: boolean }> {
    const device = await this.devices.findOneBy({ id, userId });
    if (!device) throw new NotFoundException('Trusted device not found');
    await this.devices.delete({ id: device.id });
    const token = this.unsign(cookieValue);
    return { current: !!token && this.hashToken(token) === device.tokenHash };
  }

  async revokeAll(userId: string): Promise<number> {
    const result = await this.devices.delete({ userId });
    return result.affected ?? 0;
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private sign(token: string): string {
    return createHmac('sha256', this.secret).update(`trusted-device-cookie\0${token}`).digest('base64url');
  }

  private unsign(cookieValue: string | undefined): string | null {
    if (!cookieValue) return null;
    const index = cookieValue.lastIndexOf('.');
    if (index <= 0) return null;
    const token = cookieValue.slice(0, index);
    const signature = Buffer.from(cookieValue.slice(index + 1));
    const expected = Buffer.from(this.sign(token));
    return signature.length === expected.length && timingSafeEqual(signature, expected) ? token : null;
  }

  private sameStamp(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
  }
}
