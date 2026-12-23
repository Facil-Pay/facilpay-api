import { Cron } from '@nestjs/schedule';
import { LeaderLockOptions, LeaderLockService } from './leader-lock.service';

type AsyncJob = (this: unknown, ...args: unknown[]) => Promise<unknown>;

/**
 * Drop-in replacement for `@Cron` that runs the job on only one instance per tick.
 * The lock is taken through the registered LeaderLockService (Redis, TTL-based).
 */
export function SingletonCron(
  cronTime: string | Date,
  options: Parameters<typeof Cron>[1] = {},
  lockOptions: LeaderLockOptions = {},
): MethodDecorator {
  return (target, propertyKey, descriptor: PropertyDescriptor) => {
    const original = descriptor.value as AsyncJob;
    const lockName = `${target.constructor.name}.${String(propertyKey)}`;

    const invoke = (self: unknown, args: unknown[]): Promise<unknown> =>
      original.apply(self, args) as Promise<unknown>;

    const wrapped: AsyncJob = async function (
      this: unknown,
      ...args: unknown[]
    ) {
      const lock = LeaderLockService.current();
      if (!lock) {
        // No lock service in this process (for example a unit test). Run the job directly.
        return invoke(this, args);
      }
      await lock.runExclusive(lockName, () => invoke(this, args), lockOptions);
      return undefined;
    };
    descriptor.value = wrapped;

    Cron(cronTime, options)(target, propertyKey, descriptor);
  };
}
