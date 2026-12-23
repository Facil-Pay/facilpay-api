import { Cron, CronOptions } from '@nestjs/schedule';
import { CronLockService } from './cron-lock.service';

/**
 * Default TTL for a singleton cron lock (55 s).
 *
 * 55 seconds is intentionally shorter than the most common minimum cron
 * interval of 60 seconds so that a lock left behind by a crashed instance
 * expires before the next tick.
 */
const DEFAULT_LOCK_TTL_MS = 55_000;

/**
 * @SingletonCron — a drop-in replacement for @Cron that guarantees only one
 * replica executes the job per tick.
 *
 * The decorator wraps the original method with a Redis SET NX PX lock check.
 * If the current instance acquires the lock it runs the job and then releases
 * the lock. All other replicas that are racing for the same tick see the key
 * already set and skip execution.
 *
 * **Requirement**: any class that uses @SingletonCron must inject
 * `CronLockService` and expose it as `this.cronLockService`. Example:
 *
 * ```ts
 * @Injectable()
 * export class MyScheduler {
 *   constructor(readonly cronLockService: CronLockService) {}
 *
 *   @SingletonCron(CronExpression.EVERY_MINUTE)
 *   async myJob() { ... }
 * }
 * ```
 *
 * @param cronExpression  Standard cron expression or CronExpression enum value.
 * @param options         Optional NestJS CronOptions (name, timeZone, …).
 *                        When `options.name` is omitted the method name is used
 *                        as the job name and as the Redis lock key suffix.
 */
export function SingletonCron(cronExpression: string, options?: CronOptions) {
  return function (target: any, propertyKey: string, descriptor: PropertyDescriptor) {
    // Apply the underlying @Cron decorator so NestJS registers the schedule.
    Cron(cronExpression, { name: options?.name ?? propertyKey, ...options })(
      target,
      propertyKey,
      descriptor,
    );

    const originalMethod = descriptor.value;
    const jobName = options?.name ?? propertyKey;

    descriptor.value = async function (...args: any[]) {
      const lockService: CronLockService = (this as any).cronLockService;

      if (!lockService) {
        throw new Error(
          `@SingletonCron on "${propertyKey}" requires the class to inject CronLockService ` +
            `and expose it as "this.cronLockService".`,
        );
      }

      const acquired = await lockService.acquireLock(jobName, DEFAULT_LOCK_TTL_MS);
      if (!acquired) {
        // Another instance is already running this job; skip silently.
        return;
      }

      try {
        return await originalMethod.apply(this, args);
      } finally {
        await lockService.releaseLock(jobName);
      }
    };

    return descriptor;
  };
}
