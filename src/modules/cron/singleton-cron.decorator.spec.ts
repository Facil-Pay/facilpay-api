import { Reflector } from '@nestjs/core';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { LeaderLockService } from './leader-lock.service';
import { SingletonCron } from './singleton-cron.decorator';

class Sample {
  calls = 0;

  @SingletonCron('0 0 * * *', { timeZone: 'UTC' })
  nightly(): Promise<string> {
    this.calls += 1;
    return Promise.resolve('done');
  }
}

describe('SingletonCron', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('registers the method as a cron job with the given schedule', () => {
    const reflector = new Reflector();
    const options: unknown = reflector.get(
      SCHEDULE_CRON_OPTIONS,
      Sample.prototype.nightly,
    );

    expect(options).toMatchObject({ cronTime: '0 0 * * *', timeZone: 'UTC' });
  });

  it('runs the method directly when no lock service is registered', async () => {
    jest.spyOn(LeaderLockService, 'current').mockReturnValue(undefined);
    const sample = new Sample();

    await expect(sample.nightly()).resolves.toBe('done');
    expect(sample.calls).toBe(1);
  });

  it('runs the method through the lock named after the class and method', async () => {
    const runExclusive = jest.fn(
      async (_name: string, job: () => Promise<unknown>) => {
        await job();
        return true;
      },
    );
    jest
      .spyOn(LeaderLockService, 'current')
      .mockReturnValue({ runExclusive } as unknown as LeaderLockService);
    const sample = new Sample();

    await sample.nightly();

    expect(runExclusive).toHaveBeenCalledWith(
      'Sample.nightly',
      expect.any(Function),
      {},
    );
    expect(sample.calls).toBe(1);
  });

  it('does not run the method when another instance holds the lock', async () => {
    const runExclusive = jest.fn().mockResolvedValue(false);
    jest
      .spyOn(LeaderLockService, 'current')
      .mockReturnValue({ runExclusive } as unknown as LeaderLockService);
    const sample = new Sample();

    await sample.nightly();

    expect(sample.calls).toBe(0);
  });
});
