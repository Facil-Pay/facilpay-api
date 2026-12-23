import { InvoiceAccessGuard } from './invoice-access.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Role } from '../auth/entities/role.entity';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentsModule } from '../payments/payments.module';
import { ProductsModule } from '../products/products.module';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { InvoiceAttachment } from './invoice-attachment.entity';
import { Invoice } from './invoice.entity';
import { MerchantsModule } from '../merchants/merchants.module';
import { InvoiceLineItem } from './invoice-line-item.entity';
import { InvoiceSequence } from './entities/invoice-sequence.entity';
import { MerchantSettings } from '../merchants/entities/merchant-settings.entity';
import { InvoicesController } from './invoices.controller';
import { PublicInvoicesController } from './public-invoices.controller';
import { InvoicesService } from './invoices.service';

@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forFeature([Invoice, InvoiceLineItem, InvoiceSequence, MerchantSettings, Role]),
    NotificationsModule,
    PaymentsModule,
    ProductsModule,
    WebhooksModule,
    MerchantsModule,
  ],
  controllers: [InvoicesController, PublicInvoicesController],
  providers: [InvoicesService, InvoiceAccessGuard, PermissionsGuard],
  exports: [InvoicesService],
})
export class InvoicesModule {}
