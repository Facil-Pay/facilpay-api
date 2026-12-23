import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { StellarService } from './stellar.service';
import { StellarHorizonStreamService } from './stellar-horizon-stream.service';
import { StellarHorizonClientService } from './stellar-horizon-client.service';
import { Payment } from '../payments/payment.entity';
import { MultiSigTransaction } from './entities/multi-sig-transaction.entity';
import { StellarAsset } from './entities/stellar-asset.entity';
import { Sep41Token } from './entities/sep41-token.entity';
import { StellarController } from './stellar.controller';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { AuthModule } from '../auth/auth.module';
import { UnmatchedTransactionsModule } from '../unmatched-transactions/unmatched-transactions.module';
import { StellarTransactionLookupService } from './stellar-transaction-lookup.service';
import { Sep41TokenService } from './sep41-token.service';

@Module({
  imports: [ConfigModule, TypeOrmModule.forFeature([Payment, MultiSigTransaction, StellarAsset, Sep41Token]), forwardRef(() => WebhooksModule), AuthModule, UnmatchedTransactionsModule],
  controllers: [StellarController],
  providers: [StellarService, StellarHorizonStreamService, StellarHorizonClientService, StellarTransactionLookupService, Sep41TokenService],
  exports: [StellarService, StellarHorizonStreamService, StellarHorizonClientService, StellarTransactionLookupService, Sep41TokenService],
})
export class StellarModule {}
