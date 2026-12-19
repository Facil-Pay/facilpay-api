import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
jest.mock('../src/modules/stellar/stellar.service', () => ({
  StellarService: class StellarService {},
}));
jest.mock('../src/modules/stellar/stellar-horizon-client.service', () => ({
  StellarHorizonClientService: class StellarHorizonClientService {},
}));

import { StellarService } from '../src/modules/stellar/stellar.service';
import { StellarController } from '../src/modules/stellar/stellar.controller';
import { StellarHorizonClientService } from '../src/modules/stellar/stellar-horizon-client.service';
import { Sep41TokenService } from '../src/modules/stellar/sep41-token.service';

describe('SEP-41 token endpoints (e2e)', () => {
  let app: INestApplication<App>;
  const merchantId = '00000000-0000-4000-8000-000000000001';
  const token = {
    id: '00000000-0000-4000-8000-000000000002',
    merchantId,
    contractId: 'CCJZ5DGASBWQXR5MPFCJXMBI333XE5U3FSJTNQU7RIKE3P5GN2K2WYD5',
    symbol: 'TOK',
    decimals: 6,
    isEnabled: true,
  };
  const sep41TokenService = {
    listTokens: jest.fn().mockResolvedValue([token]),
    enableToken: jest.fn().mockResolvedValue(token),
    disableToken: jest.fn().mockResolvedValue(undefined),
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      controllers: [StellarController],
      providers: [
        { provide: StellarService, useValue: {} },
        { provide: StellarHorizonClientService, useValue: {} },
        { provide: Sep41TokenService, useValue: sep41TokenService },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: any) => {
          context.switchToHttp().getRequest().user = { id: merchantId };
          return true;
        },
      })
      .overrideProvider(Sep41TokenService)
      .useValue(sep41TokenService)
      .compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => jest.clearAllMocks());

  it('enables a contract and exposes it in the authenticated merchant token list', async () => {
    await request(app.getHttpServer())
      .post('/v1/stellar/tokens')
      .send({ contractId: token.contractId })
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          contractId: token.contractId,
          symbol: 'TOK',
          decimals: 6,
        });
      });
    expect(sep41TokenService.enableToken).toHaveBeenCalledWith(
      merchantId,
      token.contractId,
    );

    await request(app.getHttpServer())
      .get('/v1/stellar/tokens')
      .expect(200)
      .expect(({ body }) => {
        expect(body).toHaveLength(1);
        expect(body[0].contractId).toBe(token.contractId);
      });
    expect(sep41TokenService.listTokens).toHaveBeenCalledWith(merchantId);
  });

  it('rejects malformed contract IDs and disables a configured token', async () => {
    await request(app.getHttpServer())
      .post('/v1/stellar/tokens')
      .send({ contractId: 'not-a-contract' })
      .expect(400);

    await request(app.getHttpServer())
      .delete(`/v1/stellar/tokens/${token.contractId}`)
      .expect(204);
    expect(sep41TokenService.disableToken).toHaveBeenCalledWith(
      merchantId,
      token.contractId,
    );
  });
});
