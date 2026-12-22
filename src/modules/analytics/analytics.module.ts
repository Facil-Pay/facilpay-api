import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MerchantSettings } from '../merchants/entities/merchant-settings.entity';
import { AnalyticsService } from './analytics.service';
import { AnalyticsController } from './analytics.controller';
import { GeographyAnalyticsController } from './geography-analytics.controller';
import { GeographyAnalyticsService } from './geography-analytics.service';

@Module({
  imports: [TypeOrmModule.forFeature([MerchantSettings])],
  controllers: [AnalyticsController, GeographyAnalyticsController],
  providers: [AnalyticsService, GeographyAnalyticsService],
  exports: [AnalyticsService, GeographyAnalyticsService],
})
export class AnalyticsModule {}
