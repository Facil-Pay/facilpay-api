import {
  Injectable,
  NotFoundException,
  BadRequestException,
  GoneException,
  UnprocessableEntityException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CronExpression } from '@nestjs/schedule';
import { randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { CheckoutSession, CheckoutSessionStatus, LineItem } from './entities/checkout-session.entity';
import { CreateCheckoutSessionDto, LineItemDto } from './dto/create-checkout-session.dto';
import { MerchantsService } from '../merchants/merchants.service';
import { StorefrontsService } from '../merchants/storefronts.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { PaymentsService } from '../payments/payments.service';
import { ProductsService } from '../products/products.service';
import { Payment, PaymentStatus } from '../payments/payment.entity';
import { CouponsService, calculateCouponDiscount } from '../coupons/coupons.service';
import { AppLogger } from '../logger/logger.service';
import type { Logger } from 'pino';
import { SingletonCron } from '../cron/singleton-cron.decorator';

export const DEFAULT_LOCALE = 'en';
export const SUPPORTED_LOCALES = ['en', 'fr', 'es', 'pt'] as const;

const UI_STRINGS: Record<string, Record<string, string>> = {
  en: {
    payNow: 'Pay now',
    total: 'Total',
    subtotal: 'Subtotal',
    discount: 'Discount',
    tax: 'Tax',
    applyCoupon: 'Apply coupon',
    couponCode: 'Coupon code',
    quantity: 'Quantity',
    addToOrder: 'Add to order',
    suggestedProducts: 'You may also like',
    sessionExpired: 'This checkout session has expired',
    email: 'Email',
  },
  fr: {
    payNow: 'Payer maintenant',
    total: 'Total',
    subtotal: 'Sous-total',
    discount: 'Remise',
    tax: 'Taxe',
    applyCoupon: 'Appliquer le coupon',
    couponCode: 'Code promo',
    quantity: 'Quantité',
    addToOrder: 'Ajouter à la commande',
    suggestedProducts: 'Vous aimerez aussi',
    sessionExpired: 'Cette session de paiement a expiré',
    email: 'E-mail',
  },
  es: {
    payNow: 'Pagar ahora',
    total: 'Total',
    subtotal: 'Subtotal',
    discount: 'Descuento',
    tax: 'Impuesto',
    applyCoupon: 'Aplicar cupón',
    couponCode: 'Código de cupón',
    quantity: 'Cantidad',
    addToOrder: 'Añadir al pedido',
    suggestedProducts: 'También te puede gustar',
    sessionExpired: 'Esta sesión de pago ha expirado',
    email: 'Correo electrónico',
  },
  pt: {
    payNow: 'Pagar agora',
    total: 'Total',
    subtotal: 'Subtotal',
    discount: 'Desconto',
    tax: 'Imposto',
    applyCoupon: 'Aplicar cupom',
    couponCode: 'Código do cupom',
    quantity: 'Quantidade',
    addToOrder: 'Adicionar ao pedido',
    suggestedProducts: 'Você também pode gostar',
    sessionExpired: 'Esta sessão de checkout expirou',
    email: 'E-mail',
  },
};

export interface CrossSellProductSuggestion {
  productId: string;
  name: string;
  description: string | null;
  unitAmount: number;
  currency: string;
}

export interface PublicSessionResponse {
  session: CheckoutSession;
  branding: {
    displayName: string;
    logo: string | null;
    primaryColor: string;
    supportEmail: string | null;
    supportUrl: string | null;
  };
  crossSellProducts: CrossSellProductSuggestion[];
  locale: string;
  uiStrings: Record<string, string>;
}

@Injectable()
export class CheckoutSessionsService {
  private readonly logger: Logger;
  private readonly baseUrl: string;

  constructor(
    @InjectRepository(CheckoutSession)
    private readonly sessionRepo: Repository<CheckoutSession>,
    private readonly merchantsService: MerchantsService,
    private readonly webhooksService: WebhooksService,
    private readonly paymentsService: PaymentsService,
    private readonly productsService: ProductsService,
    private readonly configService: ConfigService,
    appLogger: AppLogger,
    private readonly couponsService: CouponsService,
    @Optional()
    private readonly storefrontsService?: StorefrontsService,
  ) {
    this.logger = appLogger.child({ module: CheckoutSessionsService.name });
    this.baseUrl = this.configService.get('CHECKOUT_BASE_URL', 'https://checkout.facilpay.com');
  }

  /**
   * Create a new checkout session
   */
  async create(
    merchantId: string,
    dto: CreateCheckoutSessionDto,
    acceptLanguage?: string,
  ): Promise<CheckoutSession> {
    // Validate line items
    if (!dto.lineItems || dto.lineItems.length === 0) {
      throw new BadRequestException('At least one line item is required');
    }
    if (dto.storefrontId && !this.storefrontsService) {
      throw new BadRequestException('Storefront selection is unavailable');
    }

    const currency = dto.currency.toUpperCase();
    const storefrontId = this.storefrontsService
      ? await this.storefrontsService.resolveStorefrontId(merchantId, dto.storefrontId)
      : null;

    const resolvedLineItems = await Promise.all(
      dto.lineItems.map(async (item) => {
        const hasProductId = typeof item.productId === 'string' && item.productId.trim().length > 0;
        if (hasProductId) {
          const product = await this.productsService.validateAndGetProduct(
            merchantId,
            item.productId!,
            dto.currency,
          );
          return {
            productId: item.productId,
            name: item.name ?? product.name,
            description: item.description ?? product.description ?? undefined,
            quantity: item.quantity,
            unitAmount: item.unitAmount ?? Math.round(Number(product.unitAmount) * 100),
            adjustableQuantity: item.adjustableQuantity ?? null,
          };
        }

        if (!item.name || item.unitAmount === undefined) {
          throw new BadRequestException('Line items must provide productId or both name and unitAmount');
        }

        return {
          productId: null,
          name: item.name,
          description: item.description,
          quantity: item.quantity,
          unitAmount: item.unitAmount,
          adjustableQuantity: item.adjustableQuantity ?? null,
        };
      }),
    );

    // Validate cross-sell suggestions (active, same merchant, matching currency)
    const crossSellProductIds = await this.validateCrossSellProducts(
      merchantId,
      dto.crossSellProductIds,
      currency,
    );

    // Calculate total from line items (server-side)
    const subtotal = this.calculateTotal(resolvedLineItems);

    // Generate public ID (URL-safe, 24 chars)
    const publicId = this.generatePublicId();

    // Calculate expiry
    const expiresInMinutes = dto.expiresInMinutes || 30;
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + expiresInMinutes);

    const locale = this.resolveLocale(dto.locale, acceptLanguage);

    const session = this.sessionRepo.create({
      publicId,
      merchantId,
      storefrontId,
      lineItems: resolvedLineItems as LineItem[],
      currency,
      subtotal,
      total: subtotal,
      discountAmount: 0,
      couponId: null,
      couponCode: null,
      customerId: dto.customerId || null,
      customerEmail: dto.customerEmail || null,
      successUrl: dto.successUrl,
      cancelUrl: dto.cancelUrl,
      expiresAt,
      status: CheckoutSessionStatus.OPEN,
      consentCollection: dto.consentCollection ?? null,
      termsUrl: dto.termsUrl ?? null,
      consentGivenAt: null,
      consentIp: null,
    });

    if (dto.couponCode) {
      await this.applyCouponToSession(session, dto.couponCode);
    }

    const saved = await this.sessionRepo.save(session);

    this.logger.info(
      { sessionId: saved.id, publicId, merchantId, total: saved.total, couponId: saved.couponId },
      'Checkout session created',
    );

    return saved;
  }

  /**
   * Get a checkout session by ID (merchant's own session only)
   */
  async findById(id: string, merchantId: string): Promise<CheckoutSession> {
    const session = await this.sessionRepo.findOne({
      where: { id, merchantId },
    });

    if (!session) {
      throw new NotFoundException(`Checkout session ${id} not found`);
    }

    return session;
  }

  /**
   * Get checkout session by public ID (public endpoint)
   */
  async findByPublicId(publicId: string): Promise<CheckoutSession> {
    const session = await this.sessionRepo.findOne({
      where: { publicId },
    });

    if (!session) {
      throw new NotFoundException('Checkout session not found');
    }

    return session;
  }

  /**
   * Get public checkout session with branding
   */
  async getPublicSession(publicId: string): Promise<PublicSessionResponse> {
    const session = await this.findByPublicId(publicId);

    // Check if expired
    const isExpired = session.status === CheckoutSessionStatus.EXPIRED || 
                      (session.status === CheckoutSessionStatus.OPEN && new Date() > session.expiresAt);

    if (isExpired && session.status !== CheckoutSessionStatus.COMPLETE) {
      throw new GoneException('This checkout session has expired');
    }

    const branding = await this.merchantsService.getBrandingWithDefaults(
      session.merchantId,
      session.storefrontId,
    );
    const crossSellProducts = await this.resolveCrossSellProducts(session);
    const locale = this.normalizeLocale(session.locale);
    const uiStrings = this.getUiStrings(locale);

    return { session, branding, crossSellProducts, locale, uiStrings };
  }

  /**
   * Add a cross-sell suggested product as a new line item on an open session.
   */
  async addLineItem(publicId: string, dto: LineItemDto): Promise<CheckoutSession> {
    const session = await this.findByPublicId(publicId);

    if (session.status === CheckoutSessionStatus.COMPLETE) {
      throw new BadRequestException('Cannot add items to a completed session');
    }
    if (
      session.status === CheckoutSessionStatus.EXPIRED ||
      (session.status === CheckoutSessionStatus.OPEN && new Date() > session.expiresAt)
    ) {
      throw new GoneException('This checkout session has expired');
    }
    if (session.status !== CheckoutSessionStatus.OPEN) {
      throw new BadRequestException(`Session is not open (status: ${session.status})`);
    }

    if (!dto.productId) {
      throw new BadRequestException('productId is required to add a suggested product');
    }

    const allowedIds = session.crossSellProductIds ?? [];
    if (!allowedIds.includes(dto.productId)) {
      throw new UnprocessableEntityException('Product is not an allowed cross-sell suggestion for this session');
    }

    const product = await this.productsService.validateAndGetProduct(
      session.merchantId,
      dto.productId,
      session.currency,
    );

    const quantity = dto.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new UnprocessableEntityException('Quantity must be a positive integer');
    }

    const lineItems = [...(session.lineItems ?? [])];
    const existingIndex = lineItems.findIndex(
      (item) => item.productId === dto.productId && !item.adjustableQuantity,
    );

    if (existingIndex >= 0) {
      lineItems[existingIndex] = {
        ...lineItems[existingIndex],
        quantity: lineItems[existingIndex].quantity + quantity,
      };
    } else {
      lineItems.push({
        productId: dto.productId,
        name: dto.name ?? product.name,
        description: dto.description ?? product.description ?? undefined,
        quantity,
        unitAmount: dto.unitAmount ?? Math.round(Number(product.unitAmount) * 100),
        adjustableQuantity: dto.adjustableQuantity ?? null,
      } as LineItem);
    }

    session.lineItems = lineItems;
    await this.recalculateSession(session);
    return this.sessionRepo.save(session);
  }

  /**
   * Adjust the quantity of an adjustable line item on an open session.
   */
  async updateLineItemQuantity(
    publicId: string,
    itemId: string,
    quantity: number,
  ): Promise<CheckoutSession> {
    const session = await this.findByPublicId(publicId);

    if (session.status === CheckoutSessionStatus.COMPLETE) {
      throw new BadRequestException('Cannot modify a completed session');
    }
    if (
      session.status === CheckoutSessionStatus.EXPIRED ||
      (session.status === CheckoutSessionStatus.OPEN && new Date() > session.expiresAt)
    ) {
      throw new GoneException('This checkout session has expired');
    }
    if (session.status !== CheckoutSessionStatus.OPEN) {
      throw new BadRequestException(`Session is not open (status: ${session.status})`);
    }

    const lineItems = [...(session.lineItems ?? [])];
    const index = lineItems.findIndex(
      (item, idx) => (item as LineItem & { id?: string }).id === itemId || String(idx) === itemId,
    );
    if (index < 0) {
      throw new NotFoundException(`Line item ${itemId} not found`);
    }

    const item = lineItems[index];
    const adjustable = item.adjustableQuantity;
    if (!adjustable || !adjustable.enabled) {
      throw new UnprocessableEntityException('This line item is not adjustable');
    }

    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new UnprocessableEntityException('Quantity must be a positive integer');
    }
    if (adjustable.min !== undefined && adjustable.min !== null && quantity < adjustable.min) {
      throw new UnprocessableEntityException(`Quantity must be at least ${adjustable.min}`);
    }
    if (adjustable.max !== undefined && adjustable.max !== null && quantity > adjustable.max) {
      throw new UnprocessableEntityException(`Quantity must be at most ${adjustable.max}`);
    }

    if (item.productId) {
      const product = await this.productsService.validateAndGetProduct(
        session.merchantId,
        item.productId,
        session.currency,
      );
      const inventory = (product as unknown as { inventory?: number | null; stock?: number | null });
      const limit = inventory.inventory ?? inventory.stock ?? null;
      if (limit !== null && limit !== undefined && quantity > limit) {
        throw new UnprocessableEntityException(`Only ${limit} units available`);
      }
    }

    lineItems[index] = { ...item, quantity };
    session.lineItems = lineItems;
    await this.recalculateSession(session);
    return this.sessionRepo.save(session);
  }

  /**
   * Build the hosted checkout URL for a session, using the merchant's verified
   * custom domain when available and falling back to the default host.
   */
  async getHostedUrl(publicId: string): Promise<string> {
    const session = await this.findByPublicId(publicId);
    const host = await this.resolveHostedHost(session.merchantId, session.storefrontId);
    return `${host}/checkout/${session.publicId}`;
  }

  private async resolveHostedHost(merchantId: string, storefrontId?: string | null): Promise<string> {
    const customHost = await this.merchantsService.resolveHostedHost(merchantId, storefrontId);
    if (customHost) {
      return customHost.startsWith('http') ? customHost : `https://${customHost}`;
    }
    return this.baseUrl;
  }

  /**
   * Apply a coupon to an open session from the payer-facing page.
   * Redemption is only counted when the session completes.
   */
  async applyCoupon(publicId: string, couponCode: string): Promise<CheckoutSession> {
    const session = await this.getOpenPublicSession(publicId);
    await this.applyCouponToSession(session, couponCode);
    return this.sessionRepo.save(session);
  }

  /**
   * Remove a previously applied coupon and restore the undiscounted total.
   */
  async removeCoupon(publicId: string): Promise<CheckoutSession> {
    const session = await this.getOpenPublicSession(publicId);
    session.total = this.getSubtotal(session);
    session.discountAmount = 0;
    session.couponId = null;
    session.couponCode = null;
    return this.sessionRepo.save(session);
  }

  /**
   * Expire a checkout session manually
   */
  async expire(id: string, merchantId: string): Promise<CheckoutSession> {
    const session = await this.findById(id, merchantId);

    if (session.status !== CheckoutSessionStatus.OPEN) {
      throw new BadRequestException('Only OPEN sessions can be expired');
    }

    session.status = CheckoutSessionStatus.EXPIRED;
    const updated = await this.sessionRepo.save(session);

    // Emit webhook
    await this.webhooksService.dispatchEventToMerchant(
      merchantId,
      'checkout.session.expired',
      {
        sessionId: session.id,
        publicId: session.publicId,
        expiredAt: updated.updatedAt,
      },
    );

    this.logger.info({ sessionId: session.id }, 'Checkout session expired manually');

    return updated;
  }

  /**
   * Complete a checkout session by creating a payment
   */
  async completeSession(
    publicId: string,
    payerEmail: string,
    metadata?: Record<string, string>,
    consent?: { given?: boolean; ip?: string },
  ): Promise<{ session: CheckoutSession; payment: Payment }> {
    const { session, branding } = await this.getPublicSession(publicId);

    if (session.status !== CheckoutSessionStatus.OPEN) {
      throw new BadRequestException(`Session is not open (status: ${session.status})`);
    }

    const requiresConsent = session.consentCollection?.termsOfService === 'required';
    if (requiresConsent && !consent?.given) {
      throw new UnprocessableEntityException(
        'Terms of service consent is required to complete this checkout session',
      );
    }

    if (requiresConsent && consent?.given) {
      session.consentGivenAt = new Date();
      session.consentIp = consent.ip ?? null;
    }

    // Count the coupon redemption first: it re-checks validity atomically, so
    // a coupon that expired or ran out since it was applied is rejected here.
    if (session.couponId) {
      await this.couponsService.redeem(session.couponId);
    }

    // Create payment using PaymentsService
    let payment: Payment;
    try {
      payment = await this.paymentsService.create(
        {
          amount: Number(session.total) / 100, // Convert from cents
          currency: session.currency,
          merchantId: session.merchantId,
          storefrontId: session.storefrontId ?? undefined,
          description: session.lineItems.map(item => `${item.quantity}x ${item.name}`).join(', '),
          payerEmail,
          customerId: session.customerId ?? undefined,
          metadata: {
            ...metadata,
            checkoutSessionId: session.id,
            checkoutPublicId: session.publicId,
            ...(session.couponId
              ? {
                  couponId: session.couponId,
                  couponCode: session.couponCode ?? '',
                  discountAmount: String(session.discountAmount),
                }
              : {}),
          },
        },
      );
    } catch (error) {
      if (session.couponId) {
        await this.couponsService.releaseRedemption(session.couponId);
      }
      throw error;
    }

    // Update session with payment ID and mark as complete
    session.paymentId = payment.id;
    session.status = CheckoutSessionStatus.COMPLETE;
    await this.sessionRepo.save(session);

    // Emit webhook
    await this.webhooksService.dispatchEventToMerchant(
      session.merchantId,
      'checkout.session.completed',
      {
        sessionId: session.id,
        publicId: session.publicId,
        paymentId: payment.id,
        completedAt: new Date().toISOString(),
        customerEmail: payerEmail,
      },
    );

    this.logger.info(
      { sessionId: session.id, paymentId: payment.id },
      'Checkout session completed',
    );

    return { session, payment };
  }

  /**
   * List checkout sessions for a merchant
   */
  async findAll(
    merchantId: string,
    options: { limit?: number; offset?: number } = {},
  ): Promise<{ sessions: CheckoutSession[]; total: number }> {
    const { limit = 20, offset = 0 } = options;

    const [sessions, total] = await this.sessionRepo.findAndCount({
      where: { merchantId },
      order: { createdAt: 'DESC' },
      take: limit,
      skip: offset,
    });

    return { sessions, total };
  }

  /**
   * Validate a coupon against the session's currency and amount, then
   * recompute subtotal, discount and total on the session (not saved).
   */
  private async applyCouponToSession(session: CheckoutSession, couponCode: string): Promise<void> {
    const coupon = await this.couponsService.validateForCheckoutSession(
      session.merchantId,
      couponCode,
      session.currency,
    );

    const subtotal = this.getSubtotal(session);
    // Coupon values are in major units; session amounts are in minor units.
    const discountAmount = Math.round(calculateCouponDiscount(subtotal / 100, coupon) * 100);
    if (discountAmount >= subtotal) {
      throw new UnprocessableEntityException('Coupon discount cannot cover the full session amount');
    }

    session.subtotal = subtotal;
    session.discountAmount = discountAmount;
    session.total = subtotal - discountAmount;
    session.couponId = coupon.id;
    session.couponCode = coupon.code;
  }

  private getSubtotal(session: CheckoutSession): number {
    return Number(session.subtotal ?? this.calculateTotal(session.lineItems));
  }

  /**
   * Recalculate subtotal, tax, coupon discount and total for a session.
   */
  private async recalculateSession(session: CheckoutSession): Promise<void> {
    const subtotal = this.calculateTotal(session.lineItems ?? []);
    const taxAmount = Number(session.taxAmount ?? 0);
    const taxableBase = Math.max(subtotal - taxAmount, 0);

    session.subtotal = subtotal;

    if (session.couponCode) {
      const coupon = await this.couponsService.validateForCheckoutSession(
        session.merchantId,
        session.couponCode,
        session.currency,
      );
      const discountAmount = Math.round(calculateCouponDiscount(taxableBase / 100, coupon) * 100);
      if (discountAmount >= subtotal) {
        throw new UnprocessableEntityException('Coupon discount cannot cover the full session amount');
      }
      session.discountAmount = discountAmount;
      session.couponId = coupon.id;
      session.total = subtotal - discountAmount + taxAmount;
    } else {
      session.discountAmount = 0;
      session.total = subtotal + taxAmount;
    }
  }

  /**
   * Validate cross-sell product IDs: must be active products of the same
   * merchant and match the session currency.
   */
  private async validateCrossSellProducts(
    merchantId: string,
    productIds: string[] | undefined,
    currency: string,
  ): Promise<string[]> {
    if (!productIds || productIds.length === 0) {
      return [];
    }

    const unique = Array.from(new Set(productIds));
    const validated: string[] = [];

    for (const productId of unique) {
      const product = await this.productsService.validateAndGetProduct(
        merchantId,
        productId,
        currency,
      );
      const active = (product as unknown as { active?: boolean; isActive?: boolean });
      const isActive = active.active ?? active.isActive ?? true;
      if (!isActive) {
        throw new UnprocessableEntityException(`Product ${productId} is not active`);
      }
      validated.push(productId);
    }

    return validated;
  }

  /**
   * Resolve cross-sell suggestions for a session, skipping any that are no
   * longer available.
   */
  private async resolveCrossSellProducts(
    session: CheckoutSession,
  ): Promise<CrossSellProductSuggestion[]> {
    const ids = session.crossSellProductIds ?? [];
    if (ids.length === 0) {
      return [];
    }

    const suggestions: CrossSellProductSuggestion[] = [];
    for (const productId of ids) {
      try {
        const product = await this.productsService.validateAndGetProduct(
          session.merchantId,
          productId,
          session.currency,
        );
        const active = (product as unknown as { active?: boolean; isActive?: boolean });
        const isActive = active.active ?? active.isActive ?? true;
        if (!isActive) {
          continue;
        }
        suggestions.push({
          productId,
          name: product.name,
          description: product.description ?? null,
          unitAmount: Math.round(Number(product.unitAmount) * 100),
          currency: session.currency,
        });
      } catch {
        // Skip products that are no longer valid for this merchant/currency
      }
    }

    return suggestions;
  }

  /**
   * Resolve the effective locale for a session. `auto` (or missing) uses the
   * Accept-Language header; unsupported locales fall back to English.
   */
  private resolveLocale(locale: string | undefined, acceptLanguage?: string): string {
    if (!locale || locale.toLowerCase() === 'auto') {
      return this.detectLocaleFromHeader(acceptLanguage);
    }
    return this.normalizeLocale(locale);
  }

  private detectLocaleFromHeader(acceptLanguage?: string): string {
    if (!acceptLanguage) {
      return DEFAULT_LOCALE;
    }
    const candidates = acceptLanguage
      .split(',')
      .map((part) => part.split(';')[0].trim().toLowerCase())
      .filter(Boolean);

    for (const candidate of candidates) {
      const base = candidate.split('-')[0];
      if ((SUPPORTED_LOCALES as readonly string[]).includes(base)) {
        return base;
      }
    }
    return DEFAULT_LOCALE;
  }

  private normalizeLocale(locale: string | undefined | null): string {
    if (!locale) {
      return DEFAULT_LOCALE;
    }
    const base = locale.toLowerCase().split('-')[0];
    return (SUPPORTED_LOCALES as readonly string[]).includes(base) ? base : DEFAULT_LOCALE;
  }

  private getUiStrings(locale: string): Record<string, string> {
    return UI_STRINGS[locale] ?? UI_STRINGS[DEFAULT_LOCALE];
  }

  private async getOpenPublicSession(publicId: string): Promise<CheckoutSession> {
    const { session } = await this.getPublicSession(publicId);
    if (session.status !== CheckoutSessionStatus.OPEN) {
      throw new BadRequestException(`Session is not open (status: ${session.status})`);
    }
    return session;
  }

  /**
   * Calculate total from line items (server-side)
   */
  private calculateTotal(lineItems: Array<{ quantity: number; unitAmount: number }>): number {
    return lineItems.reduce((sum, item) => {
      return sum + item.quantity * item.unitAmount;
    }, 0);
  }

  /**
   * Generate a URL-safe public ID
   */
  private generatePublicId(): string {
    // Generate 24 character alphanumeric string
    return randomBytes(16).toString('base64url');
  }

  /**
   * Cron job to expire stale sessions
   */
  @SingletonCron(CronExpression.EVERY_10_MINUTES)
  async handleCron(): Promise<void> {
    await this.expireStaleSessions();
  }

  /**
   * Check and expire stale sessions (called by cron)
   */
  async expireStaleSessions(): Promise<number> {
    // First get expired sessions to send webhooks
    const expiredSessions = await this.sessionRepo.find({
      where: {
        status: CheckoutSessionStatus.OPEN,
      },
    });

    const now = new Date();
    const staleSessions = expiredSessions.filter(s => new Date(s.expiresAt) < now);

    // Update status
    const result = await this.sessionRepo
      .createQueryBuilder()
      .update(CheckoutSession)
      .set({ status: CheckoutSessionStatus.EXPIRED })
      .where('status = :status', { status: CheckoutSessionStatus.OPEN })
      .andWhere('expiresAt < :now', { now })
      .execute();

    const affected = result.affected || 0;
    if (affected > 0) {
      this.logger.info({ count: affected }, 'Expired stale checkout sessions');

      // Send webhooks for expired sessions
      for (const session of staleSessions) {
        try {
          await this.webhooksService.dispatchEventToMerchant(
            session.merchantId,
            'checkout.session.expired',
            {
              sessionId: session.id,
              publicId: session.publicId,
              expiredAt: now,
            },
          );
        } catch (error) {
          this.logger.error({ error, sessionId: session.id }, 'Failed to send expiration webhook');
        }
      }
    }
    return affected;
  }
}
