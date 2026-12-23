import {
  Injectable,
  CanActivate,
  ExecutionContext,
  BadRequestException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CaptchaService } from '../captcha.service';
import { Request } from 'express';

export const SKIP_CAPTCHA_KEY = 'skipCaptcha';

/**
 * Guard that validates CAPTCHA tokens on protected endpoints
 * Extracts the captchaToken from the request body and validates it
 */
@Injectable()
export class CaptchaGuard implements CanActivate {
  constructor(
    private readonly captchaService: CaptchaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Check if CAPTCHA validation should be skipped for this endpoint
    const skipCaptcha = this.reflector.getAllAndOverride<boolean>(
      SKIP_CAPTCHA_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (skipCaptcha) {
      return true;
    }

    // If CAPTCHA is not enabled globally, allow the request
    if (!this.captchaService.isEnabled()) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const captchaToken = request.body?.captchaToken;

    // Validate CAPTCHA token presence
    if (!captchaToken || typeof captchaToken !== 'string') {
      throw new BadRequestException(
        'CAPTCHA token is required. Please complete the CAPTCHA verification.',
      );
    }

    // Extract IP address for verification
    const ipAddress = this.extractIpAddress(request);

    // Validate the CAPTCHA token
    await this.captchaService.validateOrThrow(captchaToken, ipAddress);

    return true;
  }

  /**
   * Extract IP address from request, considering X-Forwarded-For header
   */
  private extractIpAddress(request: Request): string | undefined {
    // Try to get IP from X-Forwarded-For header (if behind proxy)
    const forwardedFor = request.headers['x-forwarded-for'];
    if (forwardedFor) {
      const ips = Array.isArray(forwardedFor)
        ? forwardedFor[0]
        : forwardedFor.split(',')[0];
      return ips?.trim();
    }

    // Fall back to direct connection IP
    return request.ip || request.socket?.remoteAddress;
  }
}
