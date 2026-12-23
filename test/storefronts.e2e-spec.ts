import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
import { StorefrontsController } from '../src/modules/merchants/storefronts.controller';
import { StorefrontsService } from '../src/modules/merchants/storefronts.service';

describe('Storefronts endpoint (e2e)', () => {
  let app: INestApplication<App>;
  const storefrontsService = {
    create: jest.fn(),
    findAll: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [StorefrontsController],
      providers: [{ provide: StorefrontsService, useValue: storefrontsService }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp: () => { getRequest: () => { user: unknown } };
        }) => {
          context.switchToHttp().getRequest().user = { id: 'merchant-1' };
          return true;
        },
      })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  it('creates a storefront for the authenticated merchant', async () => {
    storefrontsService.create.mockResolvedValue({
      id: 'store-1',
      merchantId: 'merchant-1',
      name: 'Second Brand',
      isDefault: false,
      customDomain: null,
    });

    await request(app.getHttpServer())
      .post('/v1/storefronts')
      .send({ name: 'Second Brand', supportEmail: 'help@example.com' })
      .expect(201)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          id: 'store-1',
          merchantId: 'merchant-1',
          name: 'Second Brand',
        });
      });

    expect(storefrontsService.create).toHaveBeenCalledWith(
      'merchant-1',
      expect.objectContaining({
        name: 'Second Brand',
        supportEmail: 'help@example.com',
      }),
    );
  });
});
