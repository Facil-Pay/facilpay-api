import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { LoggerModule } from '../logger/logger.module';
import { LeaderLockService } from './leader-lock.service';

@Global()
@Module({
  imports: [ConfigModule, LoggerModule],
  providers: [LeaderLockService],
  exports: [LeaderLockService],
})
export class CronModule {}
