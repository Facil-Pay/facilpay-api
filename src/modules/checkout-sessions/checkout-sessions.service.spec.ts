import { BadRequestException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { CheckoutSessionsService } from './checkout-sessions.service';
import { CheckoutSession } from './entities/checkout-session.entity';
import { CheckoutSessionLineItem } from './entities/checkout-session-line-item.entity';
import { Product } from '../products/entities/product.entity';
import { CouponsService } from '../coupons/coupons.service';
import { InventoryService } from '../inventory/inventory.service';
import { CheckoutI18nService } from './checkout-i18n.service';
import { CheckoutSessionStatus } from './enums/checkout-session-status.enum';

describe('CheckoutSessionsService', () => {
  let service: CheckoutSessionsService;

  const sessionRepository = {
    findOne: jest.fn(),
    save: jest.fn(),
    create: jest.fn(),
    find: jest.fn(),
  };

  const lineItemRepository = {
    findOne: jest.fn(),
    save: jest.fn(),
    create: jest.fn(),
    delete: jest.fn(),
    find: jest.fn(),
  };

  const productRepository = {
    find: jest.fn(),
    findOne: jest.fn(),
  };

  const couponsService = {
    validateAndCalculateDiscount: jest.fn(),
  };

  const inventoryService = {
    getAvailableQuantity: jest.fn(),
  };

  const checkoutI18nService = {
    getStrings: jest.fn(),
    resolveLocale: jest.fn(),
  };

  const merchantId = 'merchant-1';
  const sessionId = 'session-1';

  const buildSession = (overrides: Partial<CheckoutSession> = {}): CheckoutSession =>
    ({
      id: sessionId,
      merchantId,
      status: CheckoutSessionStatus.OPEN,
      currency: 'USD',
      locale: 'en',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      lineItems: [],
      subtotal: 0,
      taxTotal: 0,
      discountTotal: 0,
      total: 0,
      couponCode: null,
      crossSellProductIds: [],
      ...overrides,
    }) as CheckoutSession;

  const buildLineItem = (
    overrides: Partial<CheckoutSessionLineItem> = {},
  ): CheckoutSessionLineItem =>
    ({
      id: 'item-1',
      checkoutSessionId: sessionId,
      productId: 'product-1',
      quantity: 1,
      unitPrice: 1000,
      taxRate: 0.1,
      adjustableQuantity: { enabled: true, min: 1, max: 5 },
      ...overrides,
    }) as CheckoutSessionLineItem;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CheckoutSessionsService,
        { provide: getRepositoryToken(CheckoutSession), useValue: sessionRepository },
        { provide: getRepositoryToken(CheckoutSessionLineItem), useValue: lineItemRepository },
        { provide: getRepositoryToken(Product), useValue: productRepository },
        { provide: CouponsService, useValue: couponsService },
        { provide: InventoryService, useValue: inventoryService },
        { provide: CheckoutI18nService, useValue: checkoutI18nService },
      ],
    }).compile();

    service = module.get<CheckoutSessionsService>(CheckoutSessionsService);
  });

  describe('cross-sell validation', () => {
    it('accepts active products belonging to the same merchant', async () => {
      const products = [
        { id: 'p1', merchantId, active: true, currency: 'USD' },
        { id: 'p2', merchantId, active: true, currency: 'USD' },
      ];
      productRepository.find.mockResolvedValue(products);

      const result = await service.validateCrossSellProducts(merchantId, ['p1', 'p2'], 'USD');

      expect(result).toHaveLength(2);
      expect(productRepository.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ merchantId, active: true }),
        }),
      );
    });

    it('rejects inactive products', async () => {
      productRepository.find.mockResolvedValue([
        { id: 'p1', merchantId, active: false, currency: 'USD' },
      ]);

      await expect(
        service.validateCrossSellProducts(merchantId, ['p1'], 'USD'),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects products from another merchant', async () => {
      productRepository.find.mockResolvedValue([
        { id: 'p1', merchantId: 'other-merchant', active: true, currency: 'USD' },
      ]);

      await expect(
        service.validateCrossSellProducts(merchantId, ['p1'], 'USD'),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects products with a mismatched currency', async () => {
      productRepository.find.mockResolvedValue([
        { id: 'p1', merchantId, active: true, currency: 'EUR' },
      ]);

      await expect(
        service.validateCrossSellProducts(merchantId, ['p1'], 'USD'),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects when a requested product does not exist', async () => {
      productRepository.find.mockResolvedValue([]);

      await expect(
        service.validateCrossSellProducts(merchantId, ['missing'], 'USD'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('addSuggestedLineItem', () => {
    it('adds a suggested product and recalculates totals and discounts', async () => {
      const session = buildSession({
        lineItems: [buildLineItem({ id: 'existing', productId: 'p0', quantity: 1, unitPrice: 1000 })],
        crossSellProductIds: ['p1'],
        couponCode: 'SAVE10',
      });
      const product = {
        id: 'p1',
        merchantId,
        active: true,
        currency: 'USD',
        price: 2000,
        taxRate: 0.1,
      };

      sessionRepository.findOne.mockResolvedValue(session);
      productRepository.findOne.mockResolvedValue(product);
      lineItemRepository.create.mockImplementation((data) => ({ ...data }));
      lineItemRepository.save.mockImplementation(async (item) => item);
      couponsService.validateAndCalculateDiscount.mockResolvedValue({
        discountTotal: 300,
      });
      sessionRepository.save.mockImplementation(async (s) => s);

      const result = await service.addSuggestedLineItem(sessionId, 'p1', 1);

      expect(lineItemRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ productId: 'p1', quantity: 1, unitPrice: 2000 }),
      );
      expect(couponsService.validateAndCalculateDiscount).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'SAVE10' }),
      );
      expect(result.subtotal).toBe(3000);
      expect(result.taxTotal).toBe(300);
      expect(result.discountTotal).toBe(300);
      expect(result.total).toBe(3000);
    });

    it('rejects adding an item that is not a cross-sell suggestion', async () => {
      const session = buildSession({ crossSellProductIds: ['p1'] });
      sessionRepository.findOne.mockResolvedValue(session);

      await expect(service.addSuggestedLineItem(sessionId, 'p2', 1)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('rejects adding an item to a completed session', async () => {
      const session = buildSession({ status: CheckoutSessionStatus.COMPLETED });
      sessionRepository.findOne.mockResolvedValue(session);

      await expect(service.addSuggestedLineItem(sessionId, 'p1', 1)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('rejects adding an item to an expired session', async () => {
      const session = buildSession({
        status: CheckoutSessionStatus.OPEN,
        expiresAt: new Date(Date.now() - 1000),
      });
      sessionRepository.findOne.mockResolvedValue(session);

      await expect(service.addSuggestedLineItem(sessionId, 'p1', 1)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('throws NotFoundException when the session does not exist', async () => {
      sessionRepository.findOne.mockResolvedValue(null);

      await expect(service.addSuggestedLineItem(sessionId, 'p1', 1)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('locale resolution', () => {
    it('uses the explicit locale when supported', async () => {
      checkoutI18nService.resolveLocale.mockReturnValue('fr');
      checkoutI18nService.getStrings.mockReturnValue({ pay: 'Payer' });

      const session = buildSession({ locale: 'fr' });
      sessionRepository.findOne.mockResolvedValue(session);

      const result = await service.getPublicSession(sessionId);

      expect(checkoutI18nService.resolveLocale).toHaveBeenCalledWith('fr', undefined);
      expect(result.uiStrings).toEqual({ pay: 'Payer' });
    });

    it('resolves auto locale from Accept-Language header', async () => {
      checkoutI18nService.resolveLocale.mockReturnValue('de');
      checkoutI18nService.getStrings.mockReturnValue({ pay: 'Zahlen' });

      const session = buildSession({ locale: 'auto' });
      sessionRepository.findOne.mockResolvedValue(session);

      const result = await service.getPublicSession(sessionId, 'de-DE,de;q=0.9,en;q=0.8');

      expect(checkoutI18nService.resolveLocale).toHaveBeenCalledWith('auto', 'de-DE,de;q=0.9,en;q=0.8');
      expect(result.uiStrings).toEqual({ pay: 'Zahlen' });
    });

    it('falls back to English for unsupported locales', async () => {
      checkoutI18nService.resolveLocale.mockReturnValue('en');
      checkoutI18nService.getStrings.mockReturnValue({ pay: 'Pay' });

      const session = buildSession({ locale: 'xx' });
      sessionRepository.findOne.mockResolvedValue(session);

      const result = await service.getPublicSession(sessionId);

      expect(result.locale).toBe('en');
      expect(result.uiStrings).toEqual({ pay: 'Pay' });
    });
  });

  describe('adjustLineItemQuantity', () => {
    it('updates quantity and recalculates totals, tax and discounts', async () => {
      const lineItem = buildLineItem({
        id: 'item-1',
        productId: 'p1',
        quantity: 1,
        unitPrice: 1000,
        taxRate: 0.1,
        adjustableQuantity: { enabled: true, min: 1, max: 5 },
      });
      const session = buildSession({
        lineItems: [lineItem],
        couponCode: 'SAVE10',
      });

      sessionRepository.findOne.mockResolvedValue(session);
      lineItemRepository.findOne.mockResolvedValue(lineItem);
      lineItemRepository.save.mockImplementation(async (item) => item);
      inventoryService.getAvailableQuantity.mockResolvedValue(10);
      couponsService.validateAndCalculateDiscount.mockResolvedValue({ discountTotal: 500 });
      sessionRepository.save.mockImplementation(async (s) => s);

      const result = await service.adjustLineItemQuantity(sessionId, 'item-1', 3);

      expect(lineItem.quantity).toBe(3);
      expect(result.subtotal).toBe(3000);
      expect(result.taxTotal).toBe(300);
      expect(result.discountTotal).toBe(500);
      expect(result.total).toBe(2800);
    });

    it('returns 422 when quantity is below the minimum', async () => {
      const lineItem = buildLineItem({
        adjustableQuantity: { enabled: true, min: 2, max: 5 },
      });
      const session = buildSession({ lineItems: [lineItem] });

      sessionRepository.findOne.mockResolvedValue(session);
      lineItemRepository.findOne.mockResolvedValue(lineItem);

      await expect(service.adjustLineItemQuantity(sessionId, 'item-1', 1)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('returns 422 when quantity exceeds the maximum', async () => {
      const lineItem = buildLineItem({
        adjustableQuantity: { enabled: true, min: 1, max: 5 },
      });
      const session = buildSession({ lineItems: [lineItem] });

      sessionRepository.findOne.mockResolvedValue(session);
      lineItemRepository.findOne.mockResolvedValue(lineItem);

      await expect(service.adjustLineItemQuantity(sessionId, 'item-1', 6)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('returns 422 when quantity adjustment is disabled', async () => {
      const lineItem = buildLineItem({
        adjustableQuantity: { enabled: false, min: 1, max: 5 },
      });
      const session = buildSession({ lineItems: [lineItem] });

      sessionRepository.findOne.mockResolvedValue(session);
      lineItemRepository.findOne.mockResolvedValue(lineItem);

      await expect(service.adjustLineItemQuantity(sessionId, 'item-1', 2)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('respects inventory limits', async () => {
      const lineItem = buildLineItem({
        productId: 'p1',
        adjustableQuantity: { enabled: true, min: 1, max: 10 },
      });
      const session = buildSession({ lineItems: [lineItem] });

      sessionRepository.findOne.mockResolvedValue(session);
      lineItemRepository.findOne.mockResolvedValue(lineItem);
      inventoryService.getAvailableQuantity.mockResolvedValue(4);

      await expect(service.adjustLineItemQuantity(sessionId, 'item-1', 5)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('rejects adjustment on a completed session', async () => {
      const session = buildSession({ status: CheckoutSessionStatus.COMPLETED });
      sessionRepository.findOne.mockResolvedValue(session);

      await expect(service.adjustLineItemQuantity(sessionId, 'item-1', 2)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('rejects adjustment on an expired session', async () => {
      const session = buildSession({
        expiresAt: new Date(Date.now() - 1000),
      });
      sessionRepository.findOne.mockResolvedValue(session);

      await expect(service.adjustLineItemQuantity(sessionId, 'item-1', 2)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('throws NotFoundException when the line item does not exist', async () => {
      const session = buildSession();
      sessionRepository.findOne.mockResolvedValue(session);
      lineItemRepository.findOne.mockResolvedValue(null);

      await expect(service.adjustLineItemQuantity(sessionId, 'missing', 2)).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});