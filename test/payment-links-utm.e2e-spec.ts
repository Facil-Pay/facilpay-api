import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module';
import { PaymentLink } from '../src/modules/payment-links/entities/payment-link.entity';
import { PaymentLinkView } from '../src/modules/payment-links/entities/payment-link-view.entity';
import { PaymentLinkCompletion } from '../src/modules/payment-links/entities/payment-link-completion.entity';

describe('Payment links UTM / referral tracking (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE "payment_link_completions", "payment_link_views", "payment_links" RESTART IDENTITY CASCADE',
    );
  });

  const createPaymentLink = async (overrides: Partial<PaymentLink> = {}) => {
    const repo = dataSource.getRepository(PaymentLink);
    const link = repo.create({
      name: 'Test link',
      slug: `test-link-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      amount: 100,
      currency: 'USD',
      isActive: true,
      ...overrides,
    });
    return repo.save(link);
  };

  describe('POST /payment-links/:slug/view', () => {
    it('captures and trims UTM and referral parameters on a view', async () => {
      const link = await createPaymentLink();

      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/view`)
        .query({
          utm_source: '  twitter  ',
          utm_medium: ' social ',
          utm_campaign: ' spring_sale ',
          ref: '  partner-123  ',
        })
        .expect(201);

      const viewRepo = dataSource.getRepository(PaymentLinkView);
      const views = await viewRepo.find({ where: { paymentLinkId: link.id } });

      expect(views).toHaveLength(1);
      expect(views[0].utmSource).toBe('twitter');
      expect(views[0].utmMedium).toBe('social');
      expect(views[0].utmCampaign).toBe('spring_sale');
      expect(views[0].ref).toBe('partner-123');
    });

    it('length-limits UTM and referral values', async () => {
      const link = await createPaymentLink();
      const longValue = 'a'.repeat(500);

      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/view`)
        .query({
          utm_source: longValue,
          utm_medium: longValue,
          utm_campaign: longValue,
          ref: longValue,
        })
        .expect(201);

      const viewRepo = dataSource.getRepository(PaymentLinkView);
      const views = await viewRepo.find({ where: { paymentLinkId: link.id } });

      expect(views).toHaveLength(1);
      expect(views[0].utmSource.length).toBeLessThanOrEqual(255);
      expect(views[0].utmMedium.length).toBeLessThanOrEqual(255);
      expect(views[0].utmCampaign.length).toBeLessThanOrEqual(255);
      expect(views[0].ref.length).toBeLessThanOrEqual(255);
    });

    it('records a view without UTM data', async () => {
      const link = await createPaymentLink();

      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/view`)
        .expect(201);

      const viewRepo = dataSource.getRepository(PaymentLinkView);
      const views = await viewRepo.find({ where: { paymentLinkId: link.id } });

      expect(views).toHaveLength(1);
      expect(views[0].utmSource).toBeNull();
      expect(views[0].utmMedium).toBeNull();
      expect(views[0].utmCampaign).toBeNull();
      expect(views[0].ref).toBeNull();
    });
  });

  describe('POST /payment-links/:slug/complete', () => {
    it('captures UTM and referral parameters on a completion', async () => {
      const link = await createPaymentLink();

      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/complete`)
        .query({
          utm_source: ' newsletter ',
          utm_medium: ' email ',
          utm_campaign: ' launch ',
          ref: ' blog-post ',
        })
        .send({ amount: 100 })
        .expect(201);

      const completionRepo = dataSource.getRepository(PaymentLinkCompletion);
      const completions = await completionRepo.find({
        where: { paymentLinkId: link.id },
      });

      expect(completions).toHaveLength(1);
      expect(completions[0].utmSource).toBe('newsletter');
      expect(completions[0].utmMedium).toBe('email');
      expect(completions[0].utmCampaign).toBe('launch');
      expect(completions[0].ref).toBe('blog-post');
    });

    it('length-limits UTM and referral values on completion', async () => {
      const link = await createPaymentLink();
      const longValue = 'b'.repeat(500);

      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/complete`)
        .query({
          utm_source: longValue,
          utm_medium: longValue,
          utm_campaign: longValue,
          ref: longValue,
        })
        .send({ amount: 100 })
        .expect(201);

      const completionRepo = dataSource.getRepository(PaymentLinkCompletion);
      const completions = await completionRepo.find({
        where: { paymentLinkId: link.id },
      });

      expect(completions).toHaveLength(1);
      expect(completions[0].utmSource.length).toBeLessThanOrEqual(255);
      expect(completions[0].utmMedium.length).toBeLessThanOrEqual(255);
      expect(completions[0].utmCampaign.length).toBeLessThanOrEqual(255);
      expect(completions[0].ref.length).toBeLessThanOrEqual(255);
    });
  });

  describe('GET /analytics/payment-links/:id/sources', () => {
    it('returns views, completions and revenue per source', async () => {
      const link = await createPaymentLink();

      // twitter: 2 views, 1 completion, revenue 100
      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/view`)
        .query({ utm_source: 'twitter', utm_medium: 'social' })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/view`)
        .query({ utm_source: 'twitter', utm_medium: 'social' })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/complete`)
        .query({ utm_source: 'twitter', utm_medium: 'social' })
        .send({ amount: 100 })
        .expect(201);

      // newsletter: 1 view, 2 completions, revenue 250
      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/view`)
        .query({ utm_source: 'newsletter', utm_medium: 'email' })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/complete`)
        .query({ utm_source: 'newsletter', utm_medium: 'email' })
        .send({ amount: 100 })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/complete`)
        .query({ utm_source: 'newsletter', utm_medium: 'email' })
        .send({ amount: 150 })
        .expect(201);

      // direct: 1 view, 1 completion, revenue 50
      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/view`)
        .expect(201);
      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/complete`)
        .send({ amount: 50 })
        .expect(201);

      const response = await request(app.getHttpServer())
        .get(`/analytics/payment-links/${link.id}/sources`)
        .expect(200);

      const sources = response.body.sources ?? response.body;

      const bySource = (source: string) =>
        sources.find((s: any) => s.source === source);

      const twitter = bySource('twitter');
      expect(twitter).toBeDefined();
      expect(twitter.views).toBe(2);
      expect(twitter.completions).toBe(1);
      expect(Number(twitter.revenue)).toBe(100);

      const newsletter = bySource('newsletter');
      expect(newsletter).toBeDefined();
      expect(newsletter.views).toBe(1);
      expect(newsletter.completions).toBe(2);
      expect(Number(newsletter.revenue)).toBe(250);

      const direct = bySource('direct');
      expect(direct).toBeDefined();
      expect(direct.views).toBe(1);
      expect(direct.completions).toBe(1);
      expect(Number(direct.revenue)).toBe(50);
    });

    it('groups links without UTM data under direct', async () => {
      const link = await createPaymentLink();

      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/view`)
        .expect(201);
      await request(app.getHttpServer())
        .post(`/payment-links/${link.slug}/complete`)
        .send({ amount: 75 })
        .expect(201);

      const response = await request(app.getHttpServer())
        .get(`/analytics/payment-links/${link.id}/sources`)
        .expect(200);

      const sources = response.body.sources ?? response.body;

      expect(sources).toHaveLength(1);
      expect(sources[0].source).toBe('direct');
      expect(sources[0].views).toBe(1);
      expect(sources[0].completions).toBe(1);
      expect(Number(sources[0].revenue)).toBe(75);
    });

    it('returns an empty breakdown when there is no activity', async () => {
      const link = await createPaymentLink();

      const response = await request(app.getHttpServer())
        .get(`/analytics/payment-links/${link.id}/sources`)
        .expect(200);

      const sources = response.body.sources ?? response.body;
      expect(sources).toEqual([]);
    });

    it('returns 404 for an unknown payment link', async () => {
      await request(app.getHttpServer())
        .get('/analytics/payment-links/00000000-0000-0000-0000-000000000000/sources')
        .expect(404);
    });
  });
});