import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { MerchantDomain } from './entities/merchant-domain.entity';
import { Storefront } from './entities/storefront.entity';
import { CreateStorefrontDto, UpdateStorefrontDto } from './dto/storefront.dto';

export interface StorefrontBranding {
  displayName: string;
  logo: string | null;
  primaryColor: string;
  supportEmail: string | null;
  supportUrl: string | null;
  receiptFooter?: string | null;
  invoiceFooter?: string | null;
  taxId?: string | null;
}

@Injectable()
export class StorefrontsService {
  private readonly defaultHostedHost =
    process.env.DEFAULT_HOSTED_CHECKOUT_HOST || 'pay.stellarpay.io';

  constructor(
    @InjectRepository(Storefront)
    private readonly storefrontRepository: Repository<Storefront>,
    @InjectRepository(MerchantDomain)
    private readonly domainRepository: Repository<MerchantDomain>,
    private readonly dataSource: DataSource,
  ) {}

  async create(merchantId: string, dto: CreateStorefrontDto) {
    await this.getDefaultStorefront(merchantId);
    const storefront = this.storefrontRepository.create({
      merchantId,
      name: dto.name.trim(),
      isDefault: false,
      displayName: dto.displayName?.trim() ?? null,
      logo: dto.logo ?? null,
      primaryColor: dto.primaryColor ?? '#1a1a2e',
      supportEmail: dto.supportEmail?.trim() ?? null,
      supportUrl: dto.supportUrl ?? null,
      receiptFooter: dto.receiptFooter ?? null,
      invoiceFooter: dto.invoiceFooter ?? null,
      taxId: dto.taxId?.trim() ?? null,
    });
    const saved = await this.storefrontRepository.save(storefront);
    if (dto.customDomain) {
      try {
        await this.setCustomDomain(merchantId, saved.id, dto.customDomain);
      } catch (error) {
        await this.storefrontRepository.remove(saved);
        throw error;
      }
    }
    return this.toResponse(saved);
  }

  async findAll(merchantId: string) {
    await this.getDefaultStorefront(merchantId);
    const storefronts = await this.storefrontRepository.find({
      where: { merchantId },
      order: { isDefault: 'DESC', createdAt: 'ASC' },
    });
    return Promise.all(storefronts.map((storefront) => this.toResponse(storefront)));
  }

  async findOne(merchantId: string, id: string) {
    return this.toResponse(await this.getOwnedStorefront(merchantId, id));
  }

  async update(merchantId: string, id: string, dto: UpdateStorefrontDto) {
    const storefront = await this.getOwnedStorefront(merchantId, id);
    if (dto.name !== undefined) storefront.name = dto.name.trim();
    if (dto.displayName !== undefined) storefront.displayName = dto.displayName?.trim() ?? null;
    if (dto.logo !== undefined) storefront.logo = dto.logo;
    if (dto.primaryColor !== undefined) storefront.primaryColor = dto.primaryColor;
    if (dto.supportEmail !== undefined) storefront.supportEmail = dto.supportEmail?.trim() ?? null;
    if (dto.supportUrl !== undefined) storefront.supportUrl = dto.supportUrl;
    if (dto.receiptFooter !== undefined) storefront.receiptFooter = dto.receiptFooter;
    if (dto.invoiceFooter !== undefined) storefront.invoiceFooter = dto.invoiceFooter;
    if (dto.taxId !== undefined) storefront.taxId = dto.taxId?.trim() ?? null;

    const saved = await this.storefrontRepository.save(storefront);
    if (dto.customDomain !== undefined) {
      await this.setCustomDomain(merchantId, saved.id, dto.customDomain);
    }
    return this.toResponse(saved);
  }

  async remove(merchantId: string, id: string): Promise<{ removed: true; id: string }> {
    const storefront = await this.getOwnedStorefront(merchantId, id);
    if (storefront.isDefault) {
      throw new BadRequestException('The default storefront cannot be deleted');
    }
    const defaultStorefront = await this.getDefaultStorefront(merchantId);

    await this.dataSource.transaction(async (manager) => {
      for (const table of ['payments', 'payment_links', 'invoices', 'checkout_sessions']) {
        await manager.query(
          `UPDATE "${table}" SET "storefrontId" = $1 WHERE "merchantId" = $2 AND "storefrontId" = $3`,
          [defaultStorefront.id, merchantId, id],
        );
      }
      await manager.delete(MerchantDomain, { merchantId, storefrontId: id });
      await manager.delete(Storefront, { merchantId, id });
    });

    return { removed: true, id };
  }

  async resolveStorefrontId(merchantId: string, storefrontId?: string | null): Promise<string> {
    if (storefrontId) {
      return (await this.getOwnedStorefront(merchantId, storefrontId)).id;
    }
    return (await this.getDefaultStorefront(merchantId)).id;
  }

  async updateDefaultBranding(merchantId: string, dto: UpdateStorefrontDto) {
    const storefront = await this.getDefaultStorefront(merchantId);
    return this.update(merchantId, storefront.id, dto);
  }

  async getBranding(
    merchantId: string,
    storefrontId?: string | null,
  ): Promise<StorefrontBranding> {
    const storefront = storefrontId
      ? await this.getOwnedStorefront(merchantId, storefrontId)
      : await this.getDefaultStorefront(merchantId);
    return {
      displayName: storefront.displayName || storefront.name || 'FacilPay',
      logo: storefront.logo,
      primaryColor: storefront.primaryColor || '#1a1a2e',
      supportEmail: storefront.supportEmail,
      supportUrl: storefront.supportUrl,
      receiptFooter: storefront.receiptFooter,
      invoiceFooter: storefront.invoiceFooter,
      taxId: storefront.taxId,
    };
  }

  async resolveHostedHost(merchantId: string, storefrontId?: string | null): Promise<string> {
    const id = await this.resolveStorefrontId(merchantId, storefrontId);
    const verified = await this.domainRepository.findOne({
      where: { merchantId, storefrontId: id, verified: true },
      order: { createdAt: 'ASC' },
    });
    return verified?.domain ?? this.defaultHostedHost;
  }

  private async getOwnedStorefront(merchantId: string, id: string): Promise<Storefront> {
    const storefront = await this.storefrontRepository.findOneBy({ id, merchantId });
    if (!storefront) {
      throw new NotFoundException(`Storefront with ID ${id} not found`);
    }
    return storefront;
  }

  private async getDefaultStorefront(merchantId: string): Promise<Storefront> {
    let storefront = await this.storefrontRepository.findOneBy({ merchantId, isDefault: true });
    if (!storefront) {
      await this.dataSource.query(
        `INSERT INTO "storefronts" ("merchantId", "name", "isDefault")
         VALUES ($1, 'Default', true)
         ON CONFLICT DO NOTHING`,
        [merchantId],
      );
      storefront = await this.storefrontRepository.findOneBy({ merchantId, isDefault: true });
    }
    if (!storefront) {
      throw new NotFoundException(`Default storefront for merchant ${merchantId} not found`);
    }
    return storefront;
  }

  private async setCustomDomain(
    merchantId: string,
    storefrontId: string,
    domain: string | null,
  ): Promise<void> {
    const normalized = domain?.trim().toLowerCase() || null;
    const current = await this.domainRepository.findOneBy({ merchantId, storefrontId });
    if (current?.domain === normalized) return;

    const existing = normalized
      ? await this.domainRepository.findOneBy({ domain: normalized })
      : null;
    if (
      existing &&
      existing.id !== current?.id &&
      (existing.merchantId !== merchantId || existing.storefrontId !== null)
    ) {
      throw new ConflictException(`Domain ${normalized} is already registered`);
    }

    if (current) await this.domainRepository.remove(current);
    if (!normalized) return;

    if (existing) {
      existing.storefrontId = storefrontId;
      await this.domainRepository.save(existing);
      return;
    }

    const verificationToken = `stellarpay-verify-${randomBytes(18).toString('hex')}`;
    await this.domainRepository.save(
      this.domainRepository.create({
        merchantId,
        storefrontId,
        domain: normalized,
        verificationToken,
        verified: false,
      }),
    );
  }

  private async toResponse(storefront: Storefront) {
    const domain = await this.domainRepository.findOneBy({
      merchantId: storefront.merchantId,
      storefrontId: storefront.id,
    });
    return {
      ...storefront,
      customDomain: domain?.domain ?? null,
      customDomainVerified: domain?.verified ?? false,
      domainVerificationRecord:
        domain && !domain.verified
          ? {
              type: 'TXT',
              name: `_stellarpay-verification.${domain.domain}`,
              value: domain.verificationToken,
            }
          : null,
    };
  }
}
