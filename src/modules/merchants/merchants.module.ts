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
import { PayoutDestination } from '../settlements/entities/payout-destination.entity';
import { StellarAsset } from '../stellar/entities/stellar-asset.entity';
import { MerchantStellarTomlService } from './merchant-stellar-toml.service';
import { PublicMerchantsController } from './public-merchants.controller';

@Module({
  imports: [
    ConfigModule,
    MerchantSecurityModule,
    TypeOrmModule.forFeature([MerchantGeoRestriction, MerchantIpAllowlist, MerchantOnboarding, MerchantLimit, Payment, MerchantSettings, MerchantDomain, PayoutDestination, StellarAsset]),
    AuditLogsModule,
  ],
  controllers: [MerchantsController, PublicMerchantsController],
  providers: [MerchantsService, GeoLookupService, MerchantLimitsService, MerchantStellarTomlService],
  exports: [MerchantsService, GeoLookupService, MerchantLimitsService],
})
export class MerchantsModule { }
