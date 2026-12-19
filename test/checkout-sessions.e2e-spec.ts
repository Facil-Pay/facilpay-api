import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module';
import { CheckoutSessionStatus } from '../src/modules/checkout-sessions/entities/checkout-session.entity';
import { ProductStatus } from '../src/modules/products/entities/product.entity';

describe('Public checkout sessions (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;

  let merchantId: string;
  let otherMerchantId: string;
  let apiKey: string;
  let otherApiKey: string;

  let activeProductId: string;
  let secondActiveProductId: string;
  let inactiveProductId: string;
  let otherMerchantProductId: string;

  const auth = (key: string) => ({ Authorization: `Bearer ${key}` });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();

    dataSource = app.get(DataSource);

    // Clean up any leftover data from previous runs.
    await dataSource.query(
      'TRUNCATE TABLE "checkout_session_line_items", "checkout_sessions", "products", "merchants" RESTART IDENTITY CASCADE',
    );

    const [merchant] = await dataSource.query(
      `INSERT INTO "merchants" ("name", "email", "api_key")
       VALUES ('Test Merchant', 'merchant@example.com', 'test_api_key_1')
       RETURNING "id"`,
    );
    merchantId = merchant.id;
    apiKey = 'test_api_key_1';

    const [otherMerchant] = await dataSource.query(
      `INSERT INTO "merchants" ("name", "email", "api_key")
       VALUES ('Other Merchant', 'other@example.com', 'test_api_key_2')
       RETURNING "id"`,
    );
    otherMerchantId = otherMerchant.id;
    otherApiKey = 'test_api_key_2';

    const [activeProduct] = await dataSource.query(
      `INSERT INTO "products" ("merchant_id", "name", "price", "currency", "status", "inventory_quantity")
       VALUES ($1, 'Active Product', 1000, 'USD', $2, 50)
       RETURNING "id"`,
      [merchantId, ProductStatus.ACTIVE],
    );
    activeProductId = activeProduct.id;

    const [secondActiveProduct] = await dataSource.query(
      `INSERT INTO "products" ("merchant_id", "name", "price", "currency", "status", "inventory_quantity")
       VALUES ($1, 'Second Active Product', 2500, 'USD', $2, 10)
       RETURNING "id"`,
      [merchantId, ProductStatus.ACTIVE],
    );
    secondActiveProductId = secondActiveProduct.id;

    const [inactiveProduct] = await dataSource.query(
      `INSERT INTO "products" ("merchant_id", "name", "price", "currency", "status", "inventory_quantity")
       VALUES ($1, 'Inactive Product', 500, 'USD', $2, 5)
       RETURNING "id"`,
      [merchantId, ProductStatus.INACTIVE],
    );
    inactiveProductId = inactiveProduct.id;

    const [otherProduct] = await dataSource.query(
      `INSERT INTO "products" ("merchant_id", "name", "price", "currency", "status", "inventory_quantity")
       VALUES ($1, 'Other Merchant Product', 1500, 'USD', $2, 20)
       RETURNING "id"`,
      [otherMerchantId, ProductStatus.ACTIVE],
    );
    otherMerchantProductId = otherProduct.id;
  });

  afterAll(async () => {
    await dataSource.query(
      'TRUNCATE TABLE "checkout_session_line_items", "checkout_sessions", "products", "merchants" RESTART IDENTITY CASCADE',
    );
    await app.close();
  });

  describe('POST /v1/checkout-sessions (cross-sell + locale)', () => {
    it('creates a session with cross-sell suggestions and a locale', async () => {
      const res = await request(app.getHttpServer())
        .post('/v1/checkout-sessions')
        .set(auth(apiKey))
        .send({
          currency: 'USD',
          locale: 'fr',
          crossSellProductIds: [secondActiveProductId],
          lineItems: [
            {
              productId: activeProductId,
              quantity: 1,
              adjustableQuantity: { enabled: true, min: 1, max: 5 },
            },
          ],
        })
        .expect(201);

      expect(res.body).toMatchObject({
        id: expect.any(String),
        status: CheckoutSessionStatus.OPEN,
        currency: 'USD',
        locale: 'fr',
        crossSellProductIds: [secondActiveProductId],
      });
      expect(res.body.lineItems).toHaveLength(1);
      expect(res.body.lineItems[0]).toMatchObject({
        productId: activeProductId,
        quantity: 1,
        adjustableQuantity: { enabled: true, min: 1, max: 5 },
      });
    });

    it('rejects cross-sell suggestions that are inactive', async () => {
      await request(app.getHttpServer())
        .post('/v1/checkout-sessions')
        .set(auth(apiKey))
        .send({
          currency: 'USD',
          crossSellProductIds: [inactiveProductId],
          lineItems: [{ productId: activeProductId, quantity: 1 }],
        })
        .expect(422);
    });

    it('rejects cross-sell suggestions belonging to another merchant', async () => {
      await request(app.getHttpServer())
        .post('/v1/checkout-sessions')
        .set(auth(apiKey))
        .send({
          currency: 'USD',
          crossSellProductIds: [otherMerchantProductId],
          lineItems: [{ productId: activeProductId, quantity: 1 }],
        })
        .expect(422);
    });

    it('falls back to English for unsupported locales', async () => {
      const res = await request(app.getHttpServer())
        .post('/v1/checkout-sessions')
        .set(auth(apiKey))
        .send({
          currency: 'USD',
          locale: 'xx-unsupported',
          lineItems: [{ productId: activeProductId, quantity: 1 }],
        })
        .expect(201);

      expect(res.body.locale).toBe('en');
    });
  });

  describe('GET /v1/public/checkout-sessions/:id', () => {
    let sessionId: string;

    beforeEach(async () => {
      const res = await request(app.getHttpServer())
        .post('/v1/checkout-sessions')
        .set(auth(apiKey))
        .send({
          currency: 'USD',
          locale: 'fr',
          crossSellProductIds: [secondActiveProductId],
          lineItems: [
            {
              productId: activeProductId,
              quantity: 1,
              adjustableQuantity: { enabled: true, min: 1, max: 5 },
            },
          ],
        })
        .expect(201);

      sessionId = res.body.id;
    });

    it('returns suggested products with prices and localised UI strings', async () => {
      const res = await request(app.getHttpServer())
        .get(`/v1/public/checkout-sessions/${sessionId}`)
        .expect(200);

      expect(res.body).toMatchObject({
        id: sessionId,
        currency: 'USD',
        locale: 'fr',
      });

      expect(res.body.crossSellProducts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: secondActiveProductId,
            name: 'Second Active Product',
            price: 2500,
            currency: 'USD',
          }),
        ]),
      );

      expect(res.body.uiStrings).toBeDefined();
      expect(typeof res.body.uiStrings).toBe('object');
      // French bundle should differ from English for at least one key.
      expect(res.body.uiStrings['checkout.pay']).toBeDefined();
      expect(res.body.uiStrings['checkout.pay']).not.toBe('Pay');
    });

    it('uses Accept-Language when locale is auto', async () => {
      const created = await request(app.getHttpServer())
        .post('/v1/checkout-sessions')
        .set(auth(apiKey))
        .send({
          currency: 'USD',
          locale: 'auto',
          lineItems: [{ productId: activeProductId, quantity: 1 }],
        })
        .expect(201);

      const res = await request(app.getHttpServer())
        .get(`/v1/public/checkout-sessions/${created.body.id}`)
        .set('Accept-Language', 'de-DE,de;q=0.9,en;q=0.8')
        .expect(200);

      expect(res.body.locale).toBe('de');
      expect(res.body.uiStrings).toBeDefined();
    });

    it('falls back to English when Accept-Language is unsupported', async () => {
      const created = await request(app.getHttpServer())
        .post('/v1/checkout-sessions')
        .set(auth(apiKey))
        .send({
          currency: 'USD',
          locale: 'auto',
          lineItems: [{ productId: activeProductId, quantity: 1 }],
        })
        .expect(201);

      const res = await request(app.getHttpServer())
        .get(`/v1/public/checkout-sessions/${created.body.id}`)
        .set('Accept-Language', 'zz-ZZ')
        .expect(200);

      expect(res.body.locale).toBe('en');
    });
  });

  describe('POST /v1/public/checkout-sessions/:id/line-items', () => {
    let sessionId: string;

    beforeEach(async () => {
      const res = await request(app.getHttpServer())
        .post('/v1/checkout-sessions')
        .set(auth(apiKey))
        .send({
          currency: 'USD',
          crossSellProductIds: [secondActiveProductId],
          lineItems: [{ productId: activeProductId, quantity: 1 }],
        })
        .expect(201);

      sessionId = res.body.id;
    });

    it('adds a suggested product and recalculates totals', async () => {
      const before = await request(app.getHttpServer())
        .get(`/v1/public/checkout-sessions/${sessionId}`)
        .expect(200);

      const res = await request(app.getHttpServer())
        .post(`/v1/public/checkout-sessions/${sessionId}/line-items`)
        .send({ productId: secondActiveProductId, quantity: 2 })
        .expect(201);

      expect(res.body.lineItems).toHaveLength(2);
      expect(res.body.lineItems).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ productId: secondActiveProductId, quantity: 2 }),
        ]),
      );
      expect(res.body.subtotal).toBe(before.body.subtotal + 2500 * 2);
      expect(res.body.total).toBe(before.body.total + 2500 * 2);
    });

    it('rejects products that are not part of the suggestions', async () => {
      await request(app.getHttpServer())
        .post(`/v1/public/checkout-sessions/${sessionId}/line-items`)
        .send({ productId: otherMerchantProductId, quantity: 1 })
        .expect(422);
    });

    it('rejects adding items to a completed session', async () => {
      await dataSource.query(
        `UPDATE "checkout_sessions" SET "status" = $1 WHERE "id" = $2`,
        [CheckoutSessionStatus.COMPLETED, sessionId],
      );

      await request(app.getHttpServer())
        .post(`/v1/public/checkout-sessions/${sessionId}/line-items`)
        .send({ productId: secondActiveProductId, quantity: 1 })
        .expect(422);
    });

    it('rejects adding items to an expired session', async () => {
      await dataSource.query(
        `UPDATE "checkout_sessions" SET "status" = $1, "expires_at" = NOW() - INTERVAL '1 hour' WHERE "id" = $2`,
        [CheckoutSessionStatus.EXPIRED, sessionId],
      );

      await request(app.getHttpServer())
        .post(`/v1/public/checkout-sessions/${sessionId}/line-items`)
        .send({ productId: secondActiveProductId, quantity: 1 })
        .expect(422);
    });
  });

  describe('PATCH /v1/public/checkout-sessions/:id/line-items/:itemId', () => {
    let sessionId: string;
    let itemId: string;

    beforeEach(async () => {
      const res = await request(app.getHttpServer())
        .post('/v1/checkout-sessions')
        .set(auth(apiKey))
        .send({
          currency: 'USD',
          lineItems: [
            {
              productId: activeProductId,
              quantity: 1,
              adjustableQuantity: { enabled: true, min: 1, max: 5 },
            },
          ],
        })
        .expect(201);

      sessionId = res.body.id;
      itemId = res.body.lineItems[0].id;
    });

    it('updates the quantity and recalculates totals', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/v1/public/checkout-sessions/${sessionId}/line-items/${itemId}`)
        .send({ quantity: 3 })
        .expect(200);

      expect(res.body.lineItems[0]).toMatchObject({
        id: itemId,
        quantity: 3,
      });
      expect(res.body.subtotal).toBe(1000 * 3);
      expect(res.body.total).toBe(1000 * 3);
    });

    it('returns 422 when quantity is below the minimum', async () => {
      await request(app.getHttpServer())
        .patch(`/v1/public/checkout-sessions/${sessionId}/line-items/${itemId}`)
        .send({ quantity: 0 })
        .expect(422);
    });

    it('returns 422 when quantity exceeds the maximum', async () => {
      await request(app.getHttpServer())
        .patch(`/v1/public/checkout-sessions/${sessionId}/line-items/${itemId}`)
        .send({ quantity: 6 })
        .expect(422);
    });

    it('returns 422 when quantity exceeds available inventory', async () => {
      // Second product has inventory of 10; set max above it to isolate inventory check.
      const created = await request(app.getHttpServer())
        .post('/v1/checkout-sessions')
        .set(auth(apiKey))
        .send({
          currency: 'USD',
          lineItems: [
            {
              productId: secondActiveProductId,
              quantity: 1,
              adjustableQuantity: { enabled: true, min: 1, max: 100 },
            },
          ],
        })
        .expect(201);

      await request(app.getHttpServer())
        .patch(
          `/v1/public/checkout-sessions/${created.body.id}/line-items/${created.body.lineItems[0].id}`,
        )
        .send({ quantity: 11 })
        .expect(422);
    });

    it('returns 422 when the line item is not adjustable', async () => {
      const created = await request(app.getHttpServer())
        .post('/v1/checkout-sessions')
        .set(auth(apiKey))
        .send({
          currency: 'USD',
          lineItems: [{ productId: activeProductId, quantity: 1 }],
        })
        .expect(201);

      await request(app.getHttpServer())
        .patch(
          `/v1/public/checkout-sessions/${created.body.id}/line-items/${created.body.lineItems[0].id}`,
        )
        .send({ quantity: 2 })
        .expect(422);
    });

    it('returns 404 for an unknown line item', async () => {
      await request(app.getHttpServer())
        .patch(
          `/v1/public/checkout-sessions/${sessionId}/line-items/00000000-0000-0000-0000-000000000000`,
        )
        .send({ quantity: 2 })
        .expect(404);
    });

    it('returns 422 when the session is completed', async () => {
      await dataSource.query(
        `UPDATE "checkout_sessions" SET "status" = $1 WHERE "id" = $2`,
        [CheckoutSessionStatus.COMPLETED, sessionId],
      );

      await request(app.getHttpServer())
        .patch(`/v1/public/checkout-sessions/${sessionId}/line-items/${itemId}`)
        .send({ quantity: 2 })
        .expect(422);
    });
  });
});