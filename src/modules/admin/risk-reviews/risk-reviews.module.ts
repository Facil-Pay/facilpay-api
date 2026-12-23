import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLogsModule } from '../../audit-logs/audit-logs.module';
import { MerchantRiskReview } from './merchant-risk-review.entity';
import { RiskReviewsController } from './risk-reviews.controller';
import { RiskReviewsService } from './risk-reviews.service';

@Module({
  imports: [TypeOrmModule.forFeature([MerchantRiskReview]), AuditLogsModule],
  controllers: [RiskReviewsController],
  providers: [RiskReviewsService],
  exports: [RiskReviewsService],
})
export class RiskReviewsModule {}
