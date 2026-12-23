import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ReportSubscription } from './entities/report-subscription.entity';
import { ReportsService } from './reports.service';
import { ReportsController } from './reports.controller';
import { Payment } from '../payments/payment.entity';
import { Refund } from '../payments/refund.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { S3Uploader } from './destinations/s3.uploader';
import { SftpUploader } from './destinations/sftp.uploader';
import { ReportDeliveryProcessor } from './report-delivery.processor';
import {
  REPORT_DELIVERY_QUEUE,
  ReportDeliveryService,
} from './report-delivery.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([ReportSubscription, Payment, Refund]),
    BullModule.registerQueue({ name: REPORT_DELIVERY_QUEUE }),
    NotificationsModule,
    UsersModule,
  ],
  controllers: [ReportsController],
  providers: [
    ReportsService,
    ReportDeliveryService,
    ReportDeliveryProcessor,
    SftpUploader,
    S3Uploader,
  ],
  exports: [ReportsService],
})
export class ReportsModule {}
