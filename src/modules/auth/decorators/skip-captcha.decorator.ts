import { SetMetadata } from '@nestjs/common';
import { SKIP_CAPTCHA_KEY } from '../guards/captcha.guard';

/**
 * Decorator to skip CAPTCHA validation for specific endpoints
 * Use this when you want to conditionally disable CAPTCHA on certain routes
 * 
 * @example
 * ```typescript
 * @Post('internal-endpoint')
 * @SkipCaptcha()
 * async internalEndpoint() {
 *   // This endpoint will not require CAPTCHA verification
 * }
 * ```
 */
export const SkipCaptcha = () => SetMetadata(SKIP_CAPTCHA_KEY, true);
