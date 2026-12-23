import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Networks } from '@stellar/stellar-sdk';
import { IsNull, Not, Repository } from 'typeorm';
import { MerchantDomain } from './entities/merchant-domain.entity';
import { MerchantOnboarding, OnboardingStatus } from '../onboarding/merchant-onboarding.entity';
import { PayoutDestination } from '../settlements/entities/payout-destination.entity';
import { StellarAsset } from '../stellar/entities/stellar-asset.entity';
import {
  StellarTomlDocumentation,
  buildStellarToml,
  isSameOrSubdomain,
  isStellarAccountId,
  toE164,
} from '../stellar/stellar-toml.builder';

/**
 * Builds a SEP-1 stellar.toml for a merchant from verified data only:
 * - requires a DNS-verified custom domain (ORG_URL);
 * - ACCOUNTS: payout destinations that passed email verification and the cooling-off period;
 * - [DOCUMENTATION] profile fields: only when KYB onboarding is approved and not awaiting re-review;
 * - [[CURRENCIES]]: accepted assets with a confirmed trustline whose issuer is one of ACCOUNTS
 *   (third-party assets such as USDC are attributed by their own issuer's home domain).
 */
@Injectable()
export class MerchantStellarTomlService {
  constructor(
    @InjectRepository(MerchantDomain) private readonly domains: Repository<MerchantDomain>,
    @InjectRepository(MerchantOnboarding) private readonly onboardings: Repository<MerchantOnboarding>,
    @InjectRepository(PayoutDestination) private readonly payoutDestinations: Repository<PayoutDestination>,
    @InjectRepository(StellarAsset) private readonly assets: Repository<StellarAsset>,
    private readonly configService: ConfigService,
  ) {}

  async build(merchantId: string, requestedDomain?: string): Promise<string> {
    const domain = await this.resolveDomain(merchantId, requestedDomain);
    const isPublic = this.configService.get<string>('STELLAR_NETWORK', 'TESTNET') === 'PUBLIC';
    const now = Date.now();

    const destinations = await this.payoutDestinations.find({
      where: { merchantId, verifiedAt: Not(IsNull()) },
      order: { createdAt: 'ASC' },
    });
    const accounts = destinations
      .filter((d) => !d.coolingOffUntil || d.coolingOffUntil.getTime() <= now)
      .map((d) => d.stellarAddress)
      .filter(isStellarAccountId);
    const accountSet = new Set(accounts);

    const assets = await this.assets.find({
      where: { merchantId, isAccepted: true, trustlineAddedAt: Not(IsNull()) },
      order: { createdAt: 'ASC' },
    });
    const currencies = assets
      .filter((a) => accountSet.has(a.assetIssuer))
      .map((a) => ({ code: a.assetCode, issuer: a.assetIssuer, status: isPublic ? ('live' as const) : ('test' as const) }));

    return buildStellarToml({
      networkPassphrase: isPublic ? Networks.PUBLIC : Networks.TESTNET,
      accounts,
      documentation: await this.documentation(merchantId, domain),
      currencies,
    });
  }

  private async resolveDomain(merchantId: string, requested?: string): Promise<string> {
    const verified = await this.domains.find({
      where: { merchantId, verified: true },
      order: { createdAt: 'ASC' },
    });
    const wanted = requested?.trim().toLowerCase();
    const match = wanted ? verified.find((d) => d.domain === wanted) : verified[0];
    if (!match) throw new NotFoundException('No verified domain found for this merchant');
    return match.domain;
  }

  private async documentation(merchantId: string, domain: string): Promise<StellarTomlDocumentation> {
    const doc: StellarTomlDocumentation = { ORG_URL: `https://${domain}` };
    const profile = await this.onboardings.findOneBy({ merchantId });
    if (!profile || profile.status !== OnboardingStatus.APPROVED || profile.requiresReReview) return doc;

    const legalName = profile.legalName?.trim();
    const businessName = profile.businessName?.trim();
    doc.ORG_NAME = legalName || businessName || undefined;
    if (legalName && businessName && businessName !== legalName) doc.ORG_DBA = businessName;
    doc.ORG_PHYSICAL_ADDRESS = profile.businessAddress ?? undefined;
    doc.ORG_PHONE_NUMBER = toE164(profile.supportPhone);
    doc.ORG_SUPPORT_EMAIL = profile.supportEmail?.trim() || undefined;
    // SEP-1: ORG_OFFICIAL_EMAIL must be hosted at the ORG_URL domain.
    const official = profile.businessEmail?.trim();
    const emailHost = official?.split('@')[1];
    if (official && emailHost && isSameOrSubdomain(emailHost, domain)) doc.ORG_OFFICIAL_EMAIL = official;
    return doc;
  }
}
