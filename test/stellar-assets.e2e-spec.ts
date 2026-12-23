import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { StellarController } from '../src/modules/stellar/stellar.controller';
import { StellarService } from '../src/modules/stellar/stellar.service';
import { StellarHorizonClientService } from '../src/modules/stellar/stellar-horizon-client.service';
import { Sep41TokenService } from '../src/modules/stellar/sep41-token.service';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';

describe('Stellar asset verification endpoint (e2e)', () => {
  let app: INestApplication<App>;
  const asset = {
    id: 'asset-id',
    merchantId: 'merchant-id',
    assetCode: 'USDC',
    assetIssuer: `G${'A'.repeat(55)}`,
    isAccepted: true,
    isVerified: false,
    issuerHomeDomain: 'issuer.example',
    verificationCheckedAt: '2026-12-21T00:00:00.000Z',
  };
  const addTrustline = jest.fn().mockResolvedValue(asset);

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [StellarController],
      providers: [
        { provide: StellarService, useValue: { addTrustline } },
        { provide: StellarHorizonClientService, useValue: {} },
        { provide: Sep41TokenService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: { switchToHttp: () => { getRequest: () => { user: unknown } } }) => {
          context.switchToHttp().getRequest().user = { id: 'merchant-id' };
          return true;
        },
      })
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts explicit confirmation and returns issuer verification status', async () => {
    await request(app.getHttpServer())
      .post('/v1/stellar/assets/trustline')
      .send({
        assetCode: 'USDC',
        assetIssuer: `G${'A'.repeat(55)}`,
        confirmUnverified: true,
      })
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          isVerified: false,
          issuerHomeDomain: 'issuer.example',
        });
      });

    expect(addTrustline).toHaveBeenCalledWith(
      expect.objectContaining({ confirmUnverified: true }),
      'merchant-id',
    );
  });
});
