// eslint-disable-next-line @typescript-eslint/no-require-imports
const toml = require('toml');
import { Networks, StrKey } from '@stellar/stellar-sdk';

const DOCUMENTATION_FIELDS = new Set([
  'ORG_NAME', 'ORG_DBA', 'ORG_URL', 'ORG_LOGO', 'ORG_DESCRIPTION', 'ORG_PHYSICAL_ADDRESS',
  'ORG_PHYSICAL_ADDRESS_ATTESTATION', 'ORG_PHONE_NUMBER', 'ORG_PHONE_NUMBER_ATTESTATION',
  'ORG_KEYBASE', 'ORG_TWITTER', 'ORG_GITHUB', 'ORG_OFFICIAL_EMAIL', 'ORG_SUPPORT_EMAIL',
  'ORG_LICENSING_AUTHORITY', 'ORG_LICENSE_TYPE', 'ORG_LICENSE_NUMBER',
]);
const TOP_LEVEL = new Set([
  'VERSION', 'NETWORK_PASSPHRASE', 'FEDERATION_SERVER', 'AUTH_SERVER', 'TRANSFER_SERVER',
  'TRANSFER_SERVER_SEP0024', 'KYC_SERVER', 'WEB_AUTH_ENDPOINT', 'WEB_AUTH_FOR_CONTRACTS_ENDPOINT',
  'WEB_AUTH_CONTRACT_ID', 'SIGNING_KEY', 'HORIZON_URL', 'ACCOUNTS', 'URI_REQUEST_SIGNING_KEY',
  'DIRECT_PAYMENT_SERVER', 'ANCHOR_QUOTE_SERVER', 'DOCUMENTATION', 'PRINCIPALS', 'CURRENCIES', 'VALIDATORS',
]);

/**
 * Independent SEP-1 (v2.7.0) lint used by tests: parses with the `toml` package
 * that @stellar/stellar-sdk's StellarToml.Resolver uses, then checks field
 * names, types and formats. Returns a list of problems (empty = passes).
 */
export function lintStellarToml(text: string): { parsed: any; errors: string[] } {
  const errors: string[] = [];
  let parsed: any;
  try {
    parsed = toml.parse(text);
  } catch (err) {
    return { parsed: undefined, errors: [`Invalid TOML: ${(err as Error).message}`] };
  }
  if (Buffer.byteLength(text) > 100 * 1024) errors.push('File exceeds 100KB');
  for (const key of Object.keys(parsed)) if (!TOP_LEVEL.has(key)) errors.push(`Unknown top-level field ${key}`);
  if (typeof parsed.VERSION !== 'string' || !/^\d+\.\d+\.\d+$/.test(parsed.VERSION)) errors.push('VERSION must be a semver string');
  if (!Object.values(Networks).includes(parsed.NETWORK_PASSPHRASE)) errors.push('NETWORK_PASSPHRASE is not a known network');
  if (parsed.ACCOUNTS !== undefined) {
    if (!Array.isArray(parsed.ACCOUNTS)) errors.push('ACCOUNTS must be a list');
    else for (const a of parsed.ACCOUNTS) if (!StrKey.isValidEd25519PublicKey(a)) errors.push(`Invalid account ${a}`);
  }
  const doc = parsed.DOCUMENTATION ?? {};
  for (const [key, value] of Object.entries(doc)) {
    if (!DOCUMENTATION_FIELDS.has(key)) errors.push(`Unknown DOCUMENTATION field ${key}`);
    if (typeof value !== 'string') errors.push(`${key} must be a string`);
  }
  let orgHost: string | undefined;
  if (doc.ORG_URL !== undefined) {
    try {
      const url = new URL(doc.ORG_URL);
      if (url.protocol !== 'https:') errors.push('ORG_URL must use https');
      orgHost = url.hostname;
    } catch {
      errors.push('ORG_URL must be a URL');
    }
  }
  if (doc.ORG_PHONE_NUMBER !== undefined && !/^\+[1-9]\d{1,14}$/.test(doc.ORG_PHONE_NUMBER)) errors.push('ORG_PHONE_NUMBER must be E.164');
  for (const key of ['ORG_OFFICIAL_EMAIL', 'ORG_SUPPORT_EMAIL']) {
    if (doc[key] !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(doc[key])) errors.push(`${key} must be an email`);
  }
  if (doc.ORG_OFFICIAL_EMAIL && orgHost) {
    const host = doc.ORG_OFFICIAL_EMAIL.split('@')[1];
    if (host !== orgHost && !host.endsWith(`.${orgHost}`)) {
      errors.push('ORG_OFFICIAL_EMAIL must be hosted at the ORG_URL domain');
    }
  }
  for (const currency of parsed.CURRENCIES ?? []) {
    if (typeof currency.code !== 'string' || !/^[A-Za-z0-9]{1,12}$/.test(currency.code)) errors.push(`Invalid currency code ${currency.code}`);
    if (!StrKey.isValidEd25519PublicKey(currency.issuer)) errors.push(`Invalid currency issuer ${currency.issuer}`);
    if (currency.status !== undefined && !['live', 'dead', 'test', 'private'].includes(currency.status)) errors.push(`Invalid status ${currency.status}`);
  }
  return { parsed, errors };
}
