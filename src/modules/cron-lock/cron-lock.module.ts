import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CronLockService } from './cron-lock.service';

@Module({
  imports: [ConfigModule],
  providers: [CronLockService],
  exports: [CronLockService],
})
export class CronLockModule {}
