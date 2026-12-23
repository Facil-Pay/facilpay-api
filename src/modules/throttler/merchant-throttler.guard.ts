import { Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
} from '@nestjs/throttler';
import type {
  ThrottlerModuleOptions,
  ThrottlerRequest,
  ThrottlerStorage,
} from '@nestjs/throttler';
import { UsersService } from '../users/users.service';
import { AppLogger } from '../logger/logger.service';
import { BATCH_THROTTLE_KEY, countBatchRequests } from '../../common/batch/batch-context';

interface RateLimitOverride {
  limit: number;
  ttl: number;
}

@Injectable()
export class MerchantThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    private readonly usersService: UsersService,
    private readonly logger: AppLogger,
  ) {
    super(options, storageService, reflector);
  }

  protected async handleRequest(
    requestProps: ThrottlerRequest,
  ): Promise<boolean> {
    // Overrides only apply to the general-purpose 'default' throttler bucket;
    // dedicated buckets (auth, webhook, bulk) keep their fixed limits.
    if (requestProps.throttler.name === 'default') {
      const { req } = this.getRequestResponse(requestProps.context);
      const override = await this.resolveRateLimitOverride(req);
      const props = override
        ? { ...requestProps, limit: override.limit, ttl: override.ttl }
        : requestProps;
      await this.chargeBatch(props, req);
      return super.handleRequest(props);
    }

    return super.handleRequest(requestProps);
  }

  /** A batch of N counts as N requests; super.handleRequest charges the last one. */
  private async chargeBatch(props: ThrottlerRequest, req: any): Promise<void> {
    if (!this.reflector.get<boolean>(BATCH_THROTTLE_KEY, props.context.getHandler())) return;
    const extra = countBatchRequests(req.body) - 1;
    if (extra <= 0) return;
    const { context, throttler, ttl, limit, blockDuration } = props;
    const key = props.generateKey(
      context,
      await props.getTracker(req, context),
      throttler.name!,
    );
    for (let i = 0; i < extra; i++) {
      await this.storageService.increment(key, ttl, limit, blockDuration, throttler.name!);
    }
  }

  private async resolveRateLimitOverride(
    req: any,
  ): Promise<RateLimitOverride | null> {
    // A per-API-key rate limit override takes precedence over everything else.
    if (req.apiKey?.rateLimitLimit) {
      return {
        limit: req.apiKey.rateLimitLimit,
        ttl: req.apiKey.rateLimitTtl || this.getDefaultTtl(),
      };
    }

    const userId = req.apiKey?.userId ?? req.user?.id;
    if (!userId) {
      return null;
    }

    try {
      const user = await this.usersService.findOne(userId);
      if (user?.rateLimitEnabled && user.rateLimitLimit && user.rateLimitTtl) {
        return { limit: user.rateLimitLimit, ttl: user.rateLimitTtl };
      }
    } catch (error) {
      // If we can't fetch user config, fall back to global defaults
      this.logger.warn(
        `Failed to fetch rate limit config for user ${userId}: ${error instanceof Error ? error.message : String(error)}`,
        'MerchantThrottlerGuard',
      );
    }

    return null;
  }

  private getDefaultTtl(): number {
    const defaultThrottler = this.throttlers.find((t) => t.name === 'default');
    return Number(defaultThrottler?.ttl ?? 60000);
  }
}
