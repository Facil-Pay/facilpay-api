import { Injectable, OnModuleDestroy, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

/**
 * Thin wrapper around an ioredis client used for HTTP response caching.
 *
 * The service creates its own dedicated connection so it does not share the
 * BullMQ connection and can be torn down independently.
 *
 * All public methods are safe to call when Redis is unavailable: they catch
 * errors, log a warning, and return a neutral value so the application
 * continues to serve traffic from the database.
 */
@Injectable()
export class CacheService implements OnModuleDestroy {
  private readonly client: Redis;
  private readonly logger = new Logger(CacheService.name);

  constructor(private readonly configService: ConfigService) {
    this.client = new Redis({
      host: this.configService.get<string>('REDIS_HOST', 'localhost'),
      port: this.configService.get<number>('REDIS_PORT', 6379),
      // Disable auto-reconnect retries on initial connection failure so the
      // app does not hang during startup when Redis is absent.
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: true,
    });

    this.client.on('error', (err: Error) => {
      this.logger.warn(`Redis cache connection error: ${err.message}`);
    });

    // Attempt a background connection; failures are non-fatal.
    this.client.connect().catch((err: Error) => {
      this.logger.warn(`Redis cache could not connect: ${err.message}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.quit().catch(() => {
      // Ignore errors on graceful shutdown.
    });
  }

  /**
   * Returns the cached string value for `key`, or `null` on miss / error.
   */
  async get(key: string): Promise<string | null> {
    try {
      return await this.client.get(key);
    } catch (err: unknown) {
      this.logger.warn(`Cache GET failed for key "${key}": ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Stores `value` under `key` with an expiry of `ttlSeconds`.
   * Silently swallows errors so a Redis outage never breaks writes.
   */
  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    try {
      await this.client.set(key, value, 'EX', ttlSeconds);
    } catch (err: unknown) {
      this.logger.warn(`Cache SET failed for key "${key}": ${(err as Error).message}`);
    }
  }

  /**
   * Removes a single key.
   */
  async del(key: string): Promise<void> {
    try {
      await this.client.del(key);
    } catch (err: unknown) {
      this.logger.warn(`Cache DEL failed for key "${key}": ${(err as Error).message}`);
    }
  }

  /**
   * Removes all keys matching `pattern` using SCAN + DEL in batches of 100.
   * Uses non-blocking SCAN instead of KEYS to avoid stalling Redis under load.
   */
  async delByPattern(pattern: string): Promise<void> {
    try {
      let cursor = '0';
      do {
        const [nextCursor, keys] = await this.client.scan(
          cursor,
          'MATCH',
          pattern,
          'COUNT',
          100,
        );
        cursor = nextCursor;
        if (keys.length > 0) {
          await this.client.del(...keys);
        }
      } while (cursor !== '0');
    } catch (err: unknown) {
      this.logger.warn(`Cache SCAN/DEL failed for pattern "${pattern}": ${(err as Error).message}`);
    }
  }
}
