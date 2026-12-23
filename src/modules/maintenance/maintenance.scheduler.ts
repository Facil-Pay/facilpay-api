import { Injectable } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';
import { MaintenanceService } from './maintenance.service';
import { AppLogger } from '../logger/logger.service';
import { CronLockService } from '../cron-lock/cron-lock.service';
import { SingletonCron } from '../cron-lock/singleton-cron.decorator';

@Injectable()
export class MaintenanceScheduler {
  constructor(
    private readonly maintenanceService: MaintenanceService,
    private readonly appLogger: AppLogger,
    readonly cronLockService: CronLockService,
  ) {}

  /**
   * Run data retention job daily at 2:00 AM UTC.
   *
   * @SingletonCron ensures only one replica executes this per tick.
   */
  @SingletonCron('0 2 * * *', {
    name: 'dataRetention',
    timeZone: 'UTC',
  })
  async handleDataRetention() {
    const logger = this.appLogger.child({
      module: 'MaintenanceScheduler',
      task: 'dataRetention',
    });

    try {
      logger.info('Starting scheduled data retention job');
      await this.maintenanceService.purgeOldData();
    } catch (error) {
      logger.error({ err: error }, 'Scheduled data retention job failed');
    }
  }
}
