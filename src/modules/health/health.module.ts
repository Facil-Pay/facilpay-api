import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';
import { StellarModule } from '../stellar/stellar.module';
import { DatabaseModule } from '../database/database.module';

@Module({
  imports: [
    StellarModule,
    DatabaseModule,
    BullModule.registerQueue({ name: 'webhooks' }),
  ],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule { }
