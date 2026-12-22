import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { LoggerModule } from '../logger/logger.module';
import { PaymentLink } from './payment-link.entity';
import { PaymentLinkEvent } from './entities/payment-link-event.entity';
import { PaymentLinksService } from './payment-links.service';
import { PaymentLinksController } from './payment-links.controller';
import { CouponsModule } from '../coupons/coupons.module';
import { MerchantsModule } from '../merchants/merchants.module';
import { UsersModule } from '../users/users.module';
import { IdempotencyModule } from '../payments/idempotency.module';

@Module({
  imports: [
    ConfigModule,
    CouponsModule,
    IdempotencyModule,
    LoggerModule,
    MerchantsModule,
    TypeOrmModule.forFeature([PaymentLink, PaymentLinkEvent]),
    UsersModule,
  ],
  controllers: [PaymentLinksController],
  providers: [PaymentLinksService],
  exports: [PaymentLinksService],
})
export class PaymentLinksModule {}
