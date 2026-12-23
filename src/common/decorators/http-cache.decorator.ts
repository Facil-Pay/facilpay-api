import { SetMetadata, applyDecorators } from '@nestjs/common';

export const CACHE_TTL_KEY = 'cache:ttl';
export const CACHE_PREFIX_KEY = 'cache:prefix';

/**
 * Marks a GET handler for Redis-backed HTTP response caching.
 *
 * @param ttlSeconds - How long the cached response is considered fresh (seconds).
 * @param keyPrefix  - Short label used in the Redis key, e.g. `'currencies'`.
 *
 * @example
 * ```ts
 * @Get()
 * @HttpCache(300, 'currencies')
 * getCurrencies() { ... }
 * ```
 */
export function HttpCache(ttlSeconds: number, keyPrefix: string) {
  return applyDecorators(
    SetMetadata(CACHE_TTL_KEY, ttlSeconds),
    SetMetadata(CACHE_PREFIX_KEY, keyPrefix),
  );
}
