import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import request from 'supertest';
import { App } from 'supertest/types';
import { PublicMerchantsController } from '../src/modules/merchants/public-merchants.controller';
import { MerchantStellarTomlService } from '../src/modules/merchants/merchant-stellar-toml.service';
import { MerchantDomain } from '../src/modules/merchants/entities/merchant-domain.entity';
import { MerchantOnboarding, OnboardingStatus } from '../src/modules/onboarding/merchant-onboarding.entity';
import { PayoutDestination } from '../src/modules/settlements/entities/payout-destination.entity';
import { StellarAsset } from '../src/modules/stellar/entities/stellar-asset.entity';
import { CorsConfigService } from '../src/modules/cors/cors-config.service';
import { lintStellarToml } from './support/sep1-lint';

function repo(rows: any[]) {
  const matches = (row: any, where: any) =>
    Object.entries(where).every(([key, value]: [string, any]) => {
      if (value && typeof value === 'object' && value._type === 'not' && value._value?._type === 'isNull') return row[key] != null;
      return row[key] === value;
    });
  return {
    find: async ({ where }: any) => rows.filter((row) => matches(row, where)),
    findOneBy: async (where: any) => rows.find((row) => matches(row, where)) ?? null,
  };
}

describe('GET /v1/public/merchants/:id/stellar.toml (e2e)', () => {
  const merchantId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const account = Keypair.random().publicKey();
  const unverified = Keypair.random().publicKey();
  let app: INestApplication<App>;

  beforeAll(async () => {
    process.env.CORS_ALLOWED_ORIGINS = 'https://dashboard.example.com';
    const moduleFixture = await Test.createTestingModule({
      controllers: [PublicMerchantsController],
      providers: [
        MerchantStellarTomlService,
        { provide: ConfigService, useValue: { get: (key: string, fallback?: string) => (key === 'STELLAR_NETWORK' ? 'PUBLIC' : fallback) } },
        { provide: getRepositoryToken(MerchantDomain), useValue: repo([
          { merchantId, domain: 'pay.acme.com', verified: true },
          { merchantId, domain: 'pending.acme.com', verified: false },
        ]) },
        { provide: getRepositoryToken(MerchantOnboarding), useValue: repo([{
          merchantId, status: OnboardingStatus.APPROVED, requiresReReview: false,
          legalName: 'Acme Corp Ltd', supportEmail: 'support@acme.com', supportPhone: '+14155552671',
        }]) },
        { provide: getRepositoryToken(PayoutDestination), useValue: repo([
          { merchantId, stellarAddress: account, verifiedAt: new Date(), coolingOffUntil: null },
          { merchantId, stellarAddress: unverified, verifiedAt: null, coolingOffUntil: null },
        ]) },
        { provide: getRepositoryToken(StellarAsset), useValue: repo([
          { merchantId, assetCode: 'ACME', assetIssuer: account, isAccepted: true, trustlineAddedAt: new Date() },
        ]) },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    // Same global CORS policy as src/main.ts: the route must still answer with ACAO: *.
    app.enableCors(new CorsConfigService().getCorsOptions());
    await app.init();
  });

  afterAll(async () => {
    delete process.env.CORS_ALLOWED_ORIGINS;
    await app.close();
  });

  it('serves a SEP-1 compliant text/plain document with Access-Control-Allow-Origin: *', async () => {
    const res = await request(app.getHttpServer())
      .get(`/v1/public/merchants/${merchantId}/stellar.toml`)
      .set('Origin', 'https://some-wallet.example')
      .expect(200);

    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    const { parsed, errors } = lintStellarToml(res.text);
    expect(errors).toEqual([]);
    expect(parsed).toMatchObject({
      VERSION: '2.7.0',
      NETWORK_PASSPHRASE: Networks.PUBLIC,
      ACCOUNTS: [account],
      DOCUMENTATION: {
        ORG_NAME: 'Acme Corp Ltd',
        ORG_URL: 'https://pay.acme.com',
        ORG_SUPPORT_EMAIL: 'support@acme.com',
        ORG_PHONE_NUMBER: '+14155552671',
      },
      CURRENCIES: [{ code: 'ACME', issuer: account, status: 'live' }],
    });
    expect(res.text).not.toContain(unverified);
    expect(res.text).not.toContain('pending.acme.com');
  });

  it('also sets ACAO: * for origins on the dashboard allowlist and for requests without an Origin', async () => {
    for (const origin of ['https://dashboard.example.com', undefined]) {
      const req = request(app.getHttpServer()).get(`/v1/public/merchants/${merchantId}/stellar.toml`);
      const res = await (origin ? req.set('Origin', origin) : req).expect(200);
      expect(res.headers['access-control-allow-origin']).toBe('*');
    }
  });

  it('returns 404 for an unverified domain or a merchant without a verified domain', async () => {
    await request(app.getHttpServer())
      .get(`/v1/public/merchants/${merchantId}/stellar.toml`)
      .query({ domain: 'pending.acme.com' })
      .expect(404);
    await request(app.getHttpServer())
      .get('/v1/public/merchants/00000000-0000-4000-8000-000000000000/stellar.toml')
      .expect(404);
  });

  it('rejects a non-UUID merchant id', async () => {
    await request(app.getHttpServer()).get('/v1/public/merchants/not-a-uuid/stellar.toml').expect(400);
  });
});
