import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { Observable } from 'rxjs';
import {
  DEPRECATED_KEY,
  DeprecationInfo,
} from '../../common/decorators/deprecated.decorator';
import { DeprecationsService } from './deprecations.service';

type AuthenticatedRequest = Request & {
  apiKey?: { id: string; userId: string };
  user?: { id?: string };
  route?: { path?: unknown };
};

/** Adds deprecation headers to `@Deprecated()` handlers and records who calls them. */
@Injectable()
export class DeprecationInterceptor implements NestInterceptor {
  private readonly logger = new Logger(DeprecationInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly deprecations: DeprecationsService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const info = this.reflector.get<DeprecationInfo | undefined>(
      DEPRECATED_KEY,
      context.getHandler(),
    );
    if (!info) return next.handle();

    const http = context.switchToHttp();
    const request = http.getRequest<AuthenticatedRequest>();
    const response = http.getResponse<Response>();
    // Set before the handler runs so error responses carry them too.
    response.setHeader('Deprecation', info.headers.Deprecation);
    response.setHeader('Sunset', info.headers.Sunset);
    response.append('Link', info.headers.Link);

    const merchantId = request.apiKey?.userId ?? request.user?.id;
    if (merchantId) {
      const path = (request.route as { path?: unknown } | undefined)?.path;
      // Recording must never slow down or fail the request.
      this.deprecations
        .recordCall({
          merchantId,
          apiKeyId: request.apiKey?.id,
          method: request.method,
          route: typeof path === 'string' ? path : '[unmatched]',
          info,
        })
        .catch((error: unknown) =>
          this.logger.error(
            `Failed to record deprecated endpoint usage: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    }
    return next.handle();
  }
}
