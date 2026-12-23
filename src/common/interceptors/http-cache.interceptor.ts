import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Optional,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, of } from 'rxjs';
import { tap } from 'rxjs/operators';
import type { Request, Response } from 'express';
import { CacheService } from '../../modules/cache/cache.service';
import { CACHE_TTL_KEY, CACHE_PREFIX_KEY } from '../decorators/http-cache.decorator';

/**
 * Global interceptor that caches GET responses in Redis for endpoints decorated
 * with `@HttpCache(ttlSeconds, keyPrefix)`.
 *
 * Behaviour:
 *  - Skips non-GET requests unconditionally.
 *  - Skips handlers that do not carry `@HttpCache(...)`.
 *  - On a cache **hit**: returns the stored JSON and sets
 *    `Cache-Control: public, max-age=<ttl>` and `X-Cache: HIT`.
 *  - On a cache **miss**: lets the handler run, stores the response body,
 *    sets `Cache-Control: public, max-age=<ttl>` and `X-Cache: MISS`.
 *  - If `CacheService` is not injected (e.g., during unit tests that do not
 *    provide it), the interceptor is a no-op.
 *  - Any Redis error falls back to serving from the database without throwing.
 *
 * Cache key: `http:<prefix>:<normalised_path_and_query>`
 * The query string is sorted alphabetically so `?b=2&a=1` and `?a=1&b=2`
 * resolve to the same key.
 */
@Injectable()
export class HttpCacheInterceptor implements NestInterceptor {
  private readonly logger = new Logger(HttpCacheInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly cacheService: CacheService,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    // If CacheService is not available, skip caching entirely.
    if (!this.cacheService) {
      return next.handle();
    }

    const ttl = this.reflector.getAllAndOverride<number>(CACHE_TTL_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // No @HttpCache decorator → pass through.
    if (!ttl) {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<Request>();

    // Only cache GET requests.
    if (request.method !== 'GET') {
      return next.handle();
    }

    const prefix = this.reflector.getAllAndOverride<string>(CACHE_PREFIX_KEY, [
      context.getHandler(),
      context.getClass(),
    ]) ?? 'default';

    const cacheKey = this.buildCacheKey(prefix, request);

    // --- Cache HIT path ---
    const cached = await this.cacheService.get(cacheKey);
    if (cached !== null) {
      try {
        const body = JSON.parse(cached);
        const response = http.getResponse<Response>();
        response.setHeader('Cache-Control', `public, max-age=${ttl}`);
        response.setHeader('X-Cache', 'HIT');
        return of(body);
      } catch (err: unknown) {
        // Corrupt cached value — fall through to the miss path.
        this.logger.warn(
          `Failed to parse cached value for key "${cacheKey}": ${(err as Error).message}`,
        );
      }
    }

    // --- Cache MISS path ---
    const response = http.getResponse<Response>();
    response.setHeader('Cache-Control', `public, max-age=${ttl}`);
    response.setHeader('X-Cache', 'MISS');

    return next.handle().pipe(
      tap(async (body) => {
        try {
          await this.cacheService.set(cacheKey, JSON.stringify(body), ttl);
        } catch (err: unknown) {
          this.logger.warn(
            `Failed to cache response for key "${cacheKey}": ${(err as Error).message}`,
          );
        }
      }),
    );
  }

  /**
   * Builds a stable cache key from the prefix, URL path, and sorted query
   * parameters so that parameter order does not produce distinct keys.
   *
   * Format: `http:<prefix>:<path>[?<sorted_query>]`
   */
  private buildCacheKey(prefix: string, request: Request): string {
    const { pathname, searchParams } = new URL(
      request.url,
      `http://${request.headers.host ?? 'localhost'}`,
    );

    const sortedParams = new URLSearchParams(
      [...searchParams.entries()].sort(([a], [b]) => a.localeCompare(b)),
    ).toString();

    const pathPart = sortedParams ? `${pathname}?${sortedParams}` : pathname;
    return `http:${prefix}:${pathPart}`;
  }
}
