import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

const LOCK_KEY_PREFIX = 'cron:lock:';

@Injectable()
export class CronLockService implements OnModuleInit, OnModuleDestroy {
  private client: Redis;

  constructor(private readonly configService: ConfigService) {}

  onModuleInit(): void {
    this.client = new Redis({
      host: this.configService.get<string>('REDIS_HOST', 'localhost'),
      port: this.configService.get<number>('REDIS_PORT', 6379),
      lazyConnect: true,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.quit();
  }

  /**
   * Attempt to acquire a distributed lock for a cron job.
   *
   * Uses SET NX PX (atomic single-node lock). Returns true when this instance
   * obtained the lock, false when another instance already holds it.
   *
   * @param jobName  Unique identifier for the job (used as part of the Redis key).
   * @param ttlMs    Lock time-to-live in milliseconds. The lock expires
   *                 automatically if the holder crashes before calling releaseLock.
   */
  async acquireLock(jobName: string, ttlMs: number): Promise<boolean> {
    const key = `${LOCK_KEY_PREFIX}${jobName}`;
    const result = await this.client.set(key, '1', 'NX', 'PX', ttlMs);
    return result === 'OK';
  }

  /**
   * Release the lock for a cron job.
   *
   * Deletes the Redis key. This is a best-effort call; if the key has already
   * expired the DEL is a harmless no-op.
   *
   * @param jobName  Same identifier passed to acquireLock.
   */
  async releaseLock(jobName: string): Promise<void> {
    const key = `${LOCK_KEY_PREFIX}${jobName}`;
    await this.client.del(key);
  }
}
