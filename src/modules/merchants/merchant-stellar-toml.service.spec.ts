import { Keypair, Networks } from '@stellar/stellar-sdk';
import { NotFoundException } from '@nestjs/common';
import { MerchantStellarTomlService } from './merchant-stellar-toml.service';
import { OnboardingStatus } from '../onboarding/merchant-onboarding.entity';
import { buildStellarToml, toE164 } from '../stellar/stellar-toml.builder';
import { lintStellarToml } from '../../../test/support/sep1-lint';

/** Minimal repository honouring the where-clauses the service uses (equality and Not(IsNull())). */
function repo(rows: any[]) {
  const matches = (row: any, where: any) =>
    Object.entries(where).every(([key, value]: [string, any]) => {
      if (value && typeof value === 'object' && value._type === 'not' && value._value?._type === 'isNull') return row[key] != null;
      return row[key] === value;
    });
  return {
    rows,
    find: jest.fn(async ({ where }: any) => rows.filter((row) => matches(row, where))),
    findOneBy: jest.fn(async (where: any) => rows.find((row) => matches(row, where)) ?? null),
  };
}

describe('MerchantStellarTomlService', () => {
  const merchantId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const verifiedAccount = Keypair.random().publicKey();
  const coolingOffAccount = Keypair.random().publicKey();
  const unverifiedAccount = Keypair.random().publicKey();
  const thirdPartyIssuer = Keypair.random().publicKey();
  let domains: ReturnType<typeof repo>;
  let onboardings: ReturnType<typeof repo>;
  let destinations: ReturnType<typeof repo>;
  let assets: ReturnType<typeof repo>;
  let network: string;
  let service: MerchantStellarTomlService;

  beforeEach(() => {
    network = 'PUBLIC';
    domains = repo([
      { merchantId, domain: 'pay.acme.com', verified: true },
      { merchantId, domain: 'shop.acme.com', verified: true },
      { merchantId, domain: 'unverified.acme.com', verified: false },
    ]);
    onboardings = repo([{
      merchantId,
      status: OnboardingStatus.APPROVED,
      requiresReReview: false,
      legalName: 'Acme Corp Ltd',
      businessName: 'Acme',
      businessAddress: '1 Main St, Lagos',
      supportPhone: '+234 (801) 234-5678',
      supportEmail: 'support@acme.com',
      businessEmail: 'legal@pay.acme.com',
    }]);
    destinations = repo([
      { merchantId, stellarAddress: verifiedAccount, verifiedAt: new Date(), coolingOffUntil: new Date(Date.now() - 1000) },
      { merchantId, stellarAddress: coolingOffAccount, verifiedAt: new Date(), coolingOffUntil: new Date(Date.now() + 86_400_000) },
      { merchantId, stellarAddress: unverifiedAccount, verifiedAt: null, coolingOffUntil: null },
    ]);
    assets = repo([
      { merchantId, assetCode: 'ACME', assetIssuer: verifiedAccount, isAccepted: true, trustlineAddedAt: new Date() },
      { merchantId, assetCode: 'USDC', assetIssuer: thirdPartyIssuer, isAccepted: true, trustlineAddedAt: new Date() },
      { merchantId, assetCode: 'PEND', assetIssuer: verifiedAccount, isAccepted: true, trustlineAddedAt: null },
      { merchantId, assetCode: 'OLD', assetIssuer: verifiedAccount, isAccepted: false, trustlineAddedAt: new Date() },
    ]);
    const config = { get: (key: string, fallback?: string) => (key === 'STELLAR_NETWORK' ? network : fallback) };
    service = new MerchantStellarTomlService(domains as any, onboardings as any, destinations as any, assets as any, config as any);
  });

  it('produces a stellar.toml that passes SEP-1 lint and includes only verified data', async () => {
    const text = await service.build(merchantId);
    const { parsed, errors } = lintStellarToml(text);

    expect(errors).toEqual([]);
    expect(parsed.VERSION).toBe('2.7.0');
    expect(parsed.NETWORK_PASSPHRASE).toBe(Networks.PUBLIC);
    expect(parsed.ACCOUNTS).toEqual([verifiedAccount]);
    expect(parsed.DOCUMENTATION).toEqual({
      ORG_NAME: 'Acme Corp Ltd',
      ORG_DBA: 'Acme',
      ORG_URL: 'https://pay.acme.com',
      ORG_PHYSICAL_ADDRESS: '1 Main St, Lagos',
      ORG_PHONE_NUMBER: '+2348012345678',
      ORG_OFFICIAL_EMAIL: 'legal@pay.acme.com',
      ORG_SUPPORT_EMAIL: 'support@acme.com',
    });
    expect(parsed.CURRENCIES).toEqual([{ code: 'ACME', issuer: verifiedAccount, status: 'live' }]);
    for (const excluded of [coolingOffAccount, unverifiedAccount, thirdPartyIssuer, 'unverified.acme.com', 'PEND', 'OLD']) {
      expect(text).not.toContain(excluded);
    }
  });

  it('uses the testnet passphrase and test status off mainnet', async () => {
    network = 'TESTNET';
    const { parsed, errors } = lintStellarToml(await service.build(merchantId));
    expect(errors).toEqual([]);
    expect(parsed.NETWORK_PASSPHRASE).toBe(Networks.TESTNET);
    expect(parsed.CURRENCIES[0].status).toBe('test');
  });

  it('describes a specific verified domain when asked, and refuses unverified ones', async () => {
    const { parsed } = lintStellarToml(await service.build(merchantId, 'SHOP.acme.com'));
    expect(parsed.DOCUMENTATION.ORG_URL).toBe('https://shop.acme.com');
    await expect(service.build(merchantId, 'unverified.acme.com')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns 404 when the merchant has no verified domain', async () => {
    domains.rows.forEach((d) => (d.verified = false));
    await expect(service.build(merchantId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.build('00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([
    ['pending review', { status: OnboardingStatus.PENDING }],
    ['under re-review after a sensitive change', { requiresReReview: true }],
    ['rejected', { status: OnboardingStatus.REJECTED }],
  ])('omits profile fields while onboarding is %s', async (_label, patch) => {
    Object.assign(onboardings.rows[0], patch);
    const { parsed, errors } = lintStellarToml(await service.build(merchantId));
    expect(errors).toEqual([]);
    expect(parsed.DOCUMENTATION).toEqual({ ORG_URL: 'https://pay.acme.com' });
  });

  it.each(['ceo@gmail.com', 'legal@acme.com'])(
    'drops official email %s that is not on the verified domain, and invalid phone numbers',
    async (businessEmail) => {
      // legal@acme.com: verifying pay.acme.com does not prove control of the parent domain.
      Object.assign(onboardings.rows[0], { businessEmail, supportPhone: 'call us' });
      const { parsed, errors } = lintStellarToml(await service.build(merchantId));
      expect(errors).toEqual([]);
      expect(parsed.DOCUMENTATION.ORG_OFFICIAL_EMAIL).toBeUndefined();
      expect(parsed.DOCUMENTATION.ORG_PHONE_NUMBER).toBeUndefined();
    },
  );

  it('escapes hostile profile text so the output stays valid TOML', async () => {
    Object.assign(onboardings.rows[0], { legalName: 'Acme "Quoted" \\ Ltd\nVERSION = "9"', businessName: null });
    const { parsed, errors } = lintStellarToml(await service.build(merchantId));
    expect(errors).toEqual([]);
    expect(parsed.VERSION).toBe('2.7.0');
    expect(parsed.DOCUMENTATION.ORG_NAME).toBe('Acme "Quoted" \\ Ltd VERSION = "9"');
  });
});

describe('stellar-toml builder', () => {
  it('normalises phone numbers to E.164', () => {
    expect(toE164('+1 (415) 555-2671')).toBe('+14155552671');
    expect(toE164('0801 234 5678')).toBeUndefined();
    expect(toE164(null)).toBeUndefined();
  });

  it('drops invalid accounts, currencies and URLs instead of emitting them', () => {
    const issuer = Keypair.random().publicKey();
    const text = buildStellarToml({
      networkPassphrase: Networks.PUBLIC,
      accounts: ['GINVALID', issuer, issuer],
      documentation: { ORG_URL: 'http://insecure.example', ORG_SUPPORT_EMAIL: 'not-an-email' },
      currencies: [{ code: 'WAYTOOLONGCODE1', issuer }, { code: 'OK', issuer: 'GBAD' }, { code: 'OK', issuer }],
    });
    const { parsed, errors } = lintStellarToml(text);
    expect(errors).toEqual([]);
    expect(parsed.ACCOUNTS).toEqual([issuer]);
    expect(parsed.DOCUMENTATION).toBeUndefined();
    expect(parsed.CURRENCIES).toEqual([{ code: 'OK', issuer }]);
  });

  it('rejects unknown network passphrases', () => {
    expect(() => buildStellarToml({ networkPassphrase: 'nope', accounts: [], documentation: {}, currencies: [] })).toThrow('passphrase');
  });
});
