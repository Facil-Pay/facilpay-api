import { MerchantSecurityModule } from './merchant-security.module';
import { MerchantSettings } from './entities/merchant-settings.entity';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { MulterModule } from '@nestjs/platform-express';
import { MerchantsService } from './merchants.service';
import { MerchantsController } from './merchants.controller';
import { MerchantGeoRestriction } from './entities/merchant-geo-restriction.entity';
import { MerchantIpAllowlist } from './entities/merchant-ip-allowlist.entity';
import { MerchantOnboarding } from '../onboarding/merchant-onboarding.entity';
import { GeoLookupService } from './geo-lookup.service';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { MerchantLimit } from './entities/merchant-limit.entity';
import { MerchantLimitsService } from './merchant-limits.service';
import { Payment } from '../payments/payment.entity';
import { MerchantDomain } from './entities/merchant-domain.entity';
import { MerchantBranding } from './entities/merchant-branding.entity';
import { Storefront } from './entities/storefront.entity';
import { StorefrontsController } from './storefronts.controller';
import { StorefrontsService } from './storefronts.service';

@Module({
  imports: [
    ConfigModule,
    MerchantSecurityModule,
    TypeOrmModule.forFeature([
      MerchantGeoRestriction,
      MerchantIpAllowlist,
      MerchantOnboarding,
      MerchantLimit,
      Payment,
      MerchantSettings,
      MerchantDomain,
      MerchantBranding,
      Storefront,
    ]),
    AuditLogsModule,
  ],
  controllers: [MerchantsController, StorefrontsController],
  providers: [MerchantsService, GeoLookupService, MerchantLimitsService, StorefrontsService],
  exports: [MerchantsService, GeoLookupService, MerchantLimitsService, StorefrontsService],
})
export class MerchantsModule { }
