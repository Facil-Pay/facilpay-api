import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { PaymentLinksService } from './payment-links.service';
import { PaymentLink } from './entities/payment-link.entity';
import { PaymentLinkEvent } from './entities/payment-link-event.entity';
import { PaymentLinkEventType } from './enums/payment-link-event-type.enum';
import { PaymentLinkStatus } from './enums/payment-link-status.enum';
import { LocaleService } from '../notifications/i18n/locale.service';

const UTM_MAX_LENGTH = 100;

const createMockRepository = () => ({
  findOne: jest.fn(),
  find: jest.fn(),
  save: jest.fn(),
  create: jest.fn(),
  createQueryBuilder: jest.fn(),
  update: jest.fn(),
  delete: jest.fn(),
});

describe('PaymentLinksService', () => {
  let service: PaymentLinksService;
  let paymentLinkRepository: ReturnType<typeof createMockRepository>;
  let eventRepository: ReturnType<typeof createMockRepository>;
  let localeService: { resolveLocale: jest.Mock };

  const baseLink = (overrides: Partial<PaymentLink> = {}): PaymentLink =>
    ({
      id: 'link-1',
      merchantId: 'merchant-1',
      slug: 'my-link',
      title: 'Test link',
      amount: 1000,
      currency: 'USD',
      status: PaymentLinkStatus.ACTIVE,
      locale: 'en',
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
      updatedAt: new Date('2024-01-01T00:00:00.000Z'),
      ...overrides,
    }) as PaymentLink;

  beforeEach(async () => {
    paymentLinkRepository = createMockRepository();
    eventRepository = createMockRepository();
    localeService = { resolveLocale: jest.fn().mockReturnValue('en') };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentLinksService,
        { provide: getRepositoryToken(PaymentLink), useValue: paymentLinkRepository },
        { provide: getRepositoryToken(PaymentLinkEvent), useValue: eventRepository },
        { provide: LocaleService, useValue: localeService },
      ],
    }).compile();

    service = module.get<PaymentLinksService>(PaymentLinksService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('UTM / referral sanitisation', () => {
    it('trims whitespace from utm and ref values', async () => {
      const link = baseLink();
      paymentLinkRepository.findOne.mockResolvedValue(link);
      eventRepository.create.mockImplementation((dto) => dto);
      eventRepository.save.mockImplementation(async (dto) => dto);

      await service.recordView(link.slug, {
        utmSource: '  newsletter  ',
        utmMedium: '\temail\n',
        utmCampaign: ' spring-sale ',
        ref: '  partner-site  ',
      });

      expect(eventRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          utmSource: 'newsletter',
          utmMedium: 'email',
          utmCampaign: 'spring-sale',
          ref: 'partner-site',
        }),
      );
    });

    it('length-limits utm and ref values to the maximum allowed length', async () => {
      const link = baseLink();
      paymentLinkRepository.findOne.mockResolvedValue(link);
      eventRepository.create.mockImplementation((dto) => dto);
      eventRepository.save.mockImplementation(async (dto) => dto);

      const longValue = 'a'.repeat(UTM_MAX_LENGTH + 50);

      await service.recordView(link.slug, {
        utmSource: longValue,
        utmMedium: longValue,
        utmCampaign: longValue,
        ref: longValue,
      });

      const created = eventRepository.create.mock.calls[0][0];
      expect(created.utmSource).toHaveLength(UTM_MAX_LENGTH);
      expect(created.utmMedium).toHaveLength(UTM_MAX_LENGTH);
      expect(created.utmCampaign).toHaveLength(UTM_MAX_LENGTH);
      expect(created.ref).toHaveLength(UTM_MAX_LENGTH);
    });

    it('trims before applying the length limit', async () => {
      const link = baseLink();
      paymentLinkRepository.findOne.mockResolvedValue(link);
      eventRepository.create.mockImplementation((dto) => dto);
      eventRepository.save.mockImplementation(async (dto) => dto);

      const padded = `   ${'b'.repeat(UTM_MAX_LENGTH)}   `;

      await service.recordView(link.slug, { utmSource: padded });

      const created = eventRepository.create.mock.calls[0][0];
      expect(created.utmSource).toBe('b'.repeat(UTM_MAX_LENGTH));
    });

    it('normalises empty or whitespace-only values to null', async () => {
      const link = baseLink();
      paymentLinkRepository.findOne.mockResolvedValue(link);
      eventRepository.create.mockImplementation((dto) => dto);
      eventRepository.save.mockImplementation(async (dto) => dto);

      await service.recordView(link.slug, {
        utmSource: '   ',
        utmMedium: '',
        utmCampaign: undefined,
        ref: '\n\t',
      });

      const created = eventRepository.create.mock.calls[0][0];
      expect(created.utmSource).toBeNull();
      expect(created.utmMedium).toBeNull();
      expect(created.utmCampaign).toBeNull();
      expect(created.ref).toBeNull();
    });

    it('handles missing attribution data without throwing', async () => {
      const link = baseLink();
      paymentLinkRepository.findOne.mockResolvedValue(link);
      eventRepository.create.mockImplementation((dto) => dto);
      eventRepository.save.mockImplementation(async (dto) => dto);

      await service.recordView(link.slug);

      const created = eventRepository.create.mock.calls[0][0];
      expect(created.utmSource).toBeNull();
      expect(created.utmMedium).toBeNull();
      expect(created.utmCampaign).toBeNull();
      expect(created.ref).toBeNull();
    });
  });

  describe('recordView', () => {
    it('persists a VIEW event with sanitised attribution', async () => {
      const link = baseLink();
      paymentLinkRepository.findOne.mockResolvedValue(link);
      eventRepository.create.mockImplementation((dto) => dto);
      eventRepository.save.mockImplementation(async (dto) => dto);

      await service.recordView(link.slug, {
        utmSource: ' twitter ',
        utmMedium: 'social',
        utmCampaign: 'launch',
        ref: 'influencer',
      });

      expect(eventRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentLinkId: link.id,
          type: PaymentLinkEventType.VIEW,
          utmSource: 'twitter',
          utmMedium: 'social',
          utmCampaign: 'launch',
          ref: 'influencer',
        }),
      );
      expect(eventRepository.save).toHaveBeenCalledTimes(1);
    });

    it('throws NotFoundException when the link does not exist', async () => {
      paymentLinkRepository.findOne.mockResolvedValue(null);

      await expect(service.recordView('missing-slug')).rejects.toThrow(NotFoundException);
      expect(eventRepository.save).not.toHaveBeenCalled();
    });
  });

  describe('recordCompletion', () => {
    it('persists a COMPLETION event with sanitised attribution and amount', async () => {
      const link = baseLink({ amount: 2500 });
      paymentLinkRepository.findOne.mockResolvedValue(link);
      eventRepository.create.mockImplementation((dto) => dto);
      eventRepository.save.mockImplementation(async (dto) => dto);

      await service.recordCompletion(link.slug, {
        amount: 2500,
        currency: 'USD',
        utmSource: '  google  ',
        utmMedium: 'cpc',
        utmCampaign: ' q4 ',
        ref: ' ad-1 ',
      });

      expect(eventRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentLinkId: link.id,
          type: PaymentLinkEventType.COMPLETION,
          amount: 2500,
          currency: 'USD',
          utmSource: 'google',
          utmMedium: 'cpc',
          utmCampaign: 'q4',
          ref: 'ad-1',
        }),
      );
      expect(eventRepository.save).toHaveBeenCalledTimes(1);
    });

    it('length-limits attribution on completion events', async () => {
      const link = baseLink();
      paymentLinkRepository.findOne.mockResolvedValue(link);
      eventRepository.create.mockImplementation((dto) => dto);
      eventRepository.save.mockImplementation(async (dto) => dto);

      const longValue = 'c'.repeat(UTM_MAX_LENGTH + 10);

      await service.recordCompletion(link.slug, {
        amount: 1000,
        currency: 'USD',
        utmSource: longValue,
        ref: longValue,
      });

      const created = eventRepository.create.mock.calls[0][0];
      expect(created.utmSource).toHaveLength(UTM_MAX_LENGTH);
      expect(created.ref).toHaveLength(UTM_MAX_LENGTH);
    });

    it('throws NotFoundException when the link does not exist', async () => {
      paymentLinkRepository.findOne.mockResolvedValue(null);

      await expect(
        service.recordCompletion('missing-slug', { amount: 1000, currency: 'USD' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('getAnalytics', () => {
    const mockQueryBuilder = (rows: any[]) => {
      const qb: any = {
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        addGroupBy: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue(rows),
      };
      return qb;
    };

    it('aggregates views, completions and revenue per source', async () => {
      const link = baseLink();
      paymentLinkRepository.findOne.mockResolvedValue(link);

      const rows = [
        {
          source: 'newsletter',
          views: '10',
          completions: '3',
          revenue: '3000',
        },
        {
          source: 'twitter',
          views: '5',
          completions: '1',
          revenue: '1000',
        },
      ];
      eventRepository.createQueryBuilder.mockReturnValue(mockQueryBuilder(rows));

      const result = await service.getAnalytics(link.id, link.merchantId);

      expect(result.bySource).toEqual([
        { source: 'newsletter', views: 10, completions: 3, revenue: 3000 },
        { source: 'twitter', views: 5, completions: 1, revenue: 1000 },
      ]);
    });

    it('groups events without UTM data under "direct"', async () => {
      const link = baseLink();
      paymentLinkRepository.findOne.mockResolvedValue(link);

      const rows = [
        { source: null, views: '7', completions: '2', revenue: '2000' },
        { source: '   ', views: '1', completions: '0', revenue: '0' },
        { source: 'email', views: '4', completions: '1', revenue: '500' },
      ];
      eventRepository.createQueryBuilder.mockReturnValue(mockQueryBuilder(rows));

      const result = await service.getAnalytics(link.id, link.merchantId);

      const direct = result.bySource.find((s) => s.source === 'direct');
      expect(direct).toEqual({ source: 'direct', views: 8, completions: 2, revenue: 2000 });
      expect(result.bySource.find((s) => s.source === 'email')).toEqual({
        source: 'email',
        views: 4,
        completions: 1,
        revenue: 500,
      });
    });

    it('returns an empty breakdown when there are no events', async () => {
      const link = baseLink();
      paymentLinkRepository.findOne.mockResolvedValue(link);
      eventRepository.createQueryBuilder.mockReturnValue(mockQueryBuilder([]));

      const result = await service.getAnalytics(link.id, link.merchantId);

      expect(result.bySource).toEqual([]);
    });

    it('throws NotFoundException when the link does not belong to the merchant', async () => {
      paymentLinkRepository.findOne.mockResolvedValue(null);

      await expect(service.getAnalytics('link-1', 'other-merchant')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('locale resolution', () => {
    it('returns the link locale when a supported locale is configured', async () => {
      const link = baseLink({ locale: 'fr' });
      paymentLinkRepository.findOne.mockResolvedValue(link);
      localeService.resolveLocale.mockReturnValue('fr');

      const result = await service.resolveLinkLocale(link.slug);

      expect(result).toBe('fr');
      expect(localeService.resolveLocale).toHaveBeenCalledWith('fr', undefined);
    });

    it('falls back to English for unsupported locales', async () => {
      const link = baseLink({ locale: 'xx' });
      paymentLinkRepository.findOne.mockResolvedValue(link);
      localeService.resolveLocale.mockReturnValue('en');

      const result = await service.resolveLinkLocale(link.slug);

      expect(result).toBe('en');
    });

    it('uses Accept-Language when the link locale is "auto"', async () => {
      const link = baseLink({ locale: 'auto' });
      paymentLinkRepository.findOne.mockResolvedValue(link);
      localeService.resolveLocale.mockReturnValue('de');

      const result = await service.resolveLinkLocale(link.slug, 'de-DE,de;q=0.9,en;q=0.8');

      expect(result).toBe('de');
      expect(localeService.resolveLocale).toHaveBeenCalledWith('auto', 'de-DE,de;q=0.9,en;q=0.8');
    });

    it('throws NotFoundException when resolving locale for a missing link', async () => {
      paymentLinkRepository.findOne.mockResolvedValue(null);

      await expect(service.resolveLinkLocale('missing-slug')).rejects.toThrow(NotFoundException);
    });
  });

  describe('create', () => {
    it('rejects an unsupported locale', async () => {
      localeService.resolveLocale.mockReturnValue('en');

      await expect(
        service.create('merchant-1', {
          title: 'Test',
          amount: 1000,
          currency: 'USD',
          locale: 'zz',
        } as any),
      ).rejects.toThrow(BadRequestException);
    });
  });
});