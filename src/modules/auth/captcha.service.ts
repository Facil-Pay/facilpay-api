import { Injectable, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { AppLogger } from '../logger/logger.service';
import { Logger } from 'pino';
import { firstValueFrom } from 'rxjs';

export interface CaptchaVerificationResult {
  success: boolean;
  score?: number;
  action?: string;
  challenge_ts?: string;
  hostname?: string;
  'error-codes'?: string[];
}

@Injectable()
export class CaptchaService {
  private readonly logger: Logger;
  private readonly recaptchaSecretKey: string;
  private readonly recaptchaEnabled: boolean;
  private readonly recaptchaMinScore: number;
  private readonly recaptchaVerifyUrl = 'https://www.google.com/recaptcha/api/siteverify';

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
    appLogger: AppLogger,
  ) {
    this.logger = appLogger.child({ module: CaptchaService.name });
    this.recaptchaSecretKey = this.configService.get<string>('RECAPTCHA_SECRET_KEY', '');
    this.recaptchaEnabled = this.configService.get<string>('RECAPTCHA_ENABLED', 'false') === 'true';
    this.recaptchaMinScore = this.configService.get<number>('RECAPTCHA_MIN_SCORE', 0.5);

    if (this.recaptchaEnabled && !this.recaptchaSecretKey) {
      this.logger.warn('RECAPTCHA_ENABLED is true but RECAPTCHA_SECRET_KEY is not configured');
    }
  }

  /**
   * Verify a reCAPTCHA token with Google's API
   * @param token - The reCAPTCHA token from the client
   * @param remoteIp - Optional IP address of the user
   * @returns Promise<CaptchaVerificationResult>
   */
  async verifyToken(token: string, remoteIp?: string): Promise<CaptchaVerificationResult> {
    // If CAPTCHA is disabled, return success
    if (!this.recaptchaEnabled) {
      this.logger.debug('CAPTCHA verification skipped (disabled in configuration)');
      return { success: true, score: 1.0 };
    }

    // If no secret key is configured, fail safe (allow)
    if (!this.recaptchaSecretKey) {
      this.logger.warn('CAPTCHA verification skipped (no secret key configured)');
      return { success: true, score: 1.0 };
    }

    // Validate token format
    if (!token || typeof token !== 'string' || token.trim().length === 0) {
      this.logger.warn('Invalid CAPTCHA token format');
      throw new BadRequestException('Invalid CAPTCHA token');
    }

    try {
      // Prepare request body
      const params = new URLSearchParams({
        secret: this.recaptchaSecretKey,
        response: token,
      });

      if (remoteIp) {
        params.append('remoteip', remoteIp);
      }

      // Make request to Google's verification API
      const response = await firstValueFrom(
        this.httpService.post<CaptchaVerificationResult>(
          this.recaptchaVerifyUrl,
          params.toString(),
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            timeout: 5000, // 5 second timeout
          },
        ),
      );

      const result = response.data;

      // Log verification result
      this.logger.info({
        msg: 'CAPTCHA verification result',
        success: result.success,
        score: result.score,
        action: result.action,
        errorCodes: result['error-codes'],
      });

      // Check if verification was successful
      if (!result.success) {
        this.logger.warn({
          msg: 'CAPTCHA verification failed',
          errorCodes: result['error-codes'],
        });
        return result;
      }

      // For reCAPTCHA v3, check the score
      if (result.score !== undefined && result.score < this.recaptchaMinScore) {
        this.logger.warn({
          msg: 'CAPTCHA score below threshold',
          score: result.score,
          threshold: this.recaptchaMinScore,
        });
        return { ...result, success: false };
      }

      return result;
    } catch (error) {
      // Log error but fail open for availability
      this.logger.error({
        msg: 'CAPTCHA verification error',
        error: error.message,
        stack: error.stack,
      });

      // In production, you might want to fail closed (throw error)
      // For now, we fail open to prevent service disruption
      const failOpen = this.configService.get<string>('RECAPTCHA_FAIL_OPEN', 'true') === 'true';
      
      if (failOpen) {
        this.logger.warn('CAPTCHA verification failed, allowing request (fail-open mode)');
        return { success: true, score: 0.5 };
      } else {
        throw new BadRequestException('CAPTCHA verification service unavailable');
      }
    }
  }

  /**
   * Validate a CAPTCHA token and throw if invalid
   * @param token - The reCAPTCHA token from the client
   * @param remoteIp - Optional IP address of the user
   * @throws BadRequestException if CAPTCHA verification fails
   */
  async validateOrThrow(token: string, remoteIp?: string): Promise<void> {
    const result = await this.verifyToken(token, remoteIp);

    if (!result.success) {
      throw new BadRequestException(
        'CAPTCHA verification failed. Please try again.',
      );
    }
  }

  /**
   * Check if CAPTCHA is enabled
   * @returns boolean indicating if CAPTCHA verification is enabled
   */
  isEnabled(): boolean {
    return this.recaptchaEnabled && !!this.recaptchaSecretKey;
  }
}
