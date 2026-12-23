import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as httpsRequest, Agent } from 'node:https';

const STELLAR_TOML_TIMEOUT_MS = 5_000;
const STELLAR_TOML_MAX_BYTES = 256 * 1024;
const DENIED_IPV4_CIDRS = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
];
const DENIED_IPV6_CIDRS: Array<[string, number]> = [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2001:2::', 48],
  ['2002::', 16],
];

function isInCidr(address: bigint, network: bigint, prefix: number, bits: number): boolean {
  const mask = ((1n << BigInt(prefix)) - 1n) << BigInt(bits - prefix);
  return (address & mask) === (network & mask);
}

function ipv4ToBigInt(address: string): bigint {
  return address.split('.').reduce((value, part) => (value << 8n) | BigInt(part), 0n);
}

function ipv6ToBigInt(address: string): bigint {
  const halves = address.toLowerCase().split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const groups = halves.length === 2
    ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
    : left;
  return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group || '0'}`), 0n);
}

function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const value = ipv4ToBigInt(address);
    return !DENIED_IPV4_CIDRS.some((cidr) => {
      const [network, prefix] = cidr.split('/');
      return isInCidr(value, ipv4ToBigInt(network), Number(prefix), 32);
    });
  }
  if (family !== 6) return false;

  const value = ipv6ToBigInt(address);
  if (!isInCidr(value, ipv6ToBigInt('2000::'), 3, 128)) return false;
  return !DENIED_IPV6_CIDRS.some(([network, prefix]) =>
    isInCidr(value, ipv6ToBigInt(network), prefix, 128),
  );
}

function normalizeHomeDomain(homeDomain: string): string {
  const domain = homeDomain.trim().toLowerCase().replace(/\.$/, '');
  const labels = domain.split('.');
  if (
    isIP(domain) ||
    labels.length < 2 ||
    labels.some((label) => !/^(?!-)[a-z0-9-]{1,63}(?<!-)$/.test(label)) ||
    /\.(localhost|local|internal|onion)$/.test(domain)
  ) {
    throw new Error('Issuer home domain is not a valid public hostname');
  }
  return domain;
}

export async function fetchIssuerStellarToml(homeDomain: string): Promise<string> {
  const domain = normalizeHomeDomain(homeDomain);
  let dnsTimeout: ReturnType<typeof setTimeout> | undefined;
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await Promise.race([
      lookup(domain, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        dnsTimeout = setTimeout(
          () => reject(new Error('Issuer DNS lookup timed out')),
          STELLAR_TOML_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (dnsTimeout) clearTimeout(dnsTimeout);
  }
  if (addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error('Issuer home domain resolves to an unsafe network address');
  }

  const selectedAddress = addresses.find(({ family }) => family === 4) ?? addresses[0];
  const agent = new Agent({
    lookup: (_hostname, options, callback) => {
      if (options?.all) {
        callback(null, [selectedAddress]);
      } else {
        callback(null, selectedAddress.address, selectedAddress.family);
      }
    },
  });
  const url = new URL(`https://${domain}/.well-known/stellar.toml`);

  try {
    return await new Promise<string>((resolve, reject) => {
      let settled = false;
      let totalBytes = 0;
      const chunks: Buffer[] = [];
      const finish = (error?: Error, body?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        agent.destroy();
        if (error) reject(error);
        else resolve(body ?? '');
      };
      const timeout = setTimeout(
        () => request.destroy(new Error('Issuer stellar.toml request timed out')),
        STELLAR_TOML_TIMEOUT_MS,
      );
      const request = httpsRequest(
        url,
        {
          method: 'GET',
          agent,
          headers: { Accept: 'text/plain' },
        },
        (response) => {
          if (response.statusCode !== 200) {
            response.destroy();
            finish(new Error(`Issuer stellar.toml returned HTTP ${response.statusCode ?? 'unknown'}`));
            return;
          }
          response.on('data', (chunk: Buffer | string) => {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buffer.length;
            if (totalBytes > STELLAR_TOML_MAX_BYTES) {
              response.destroy();
              request.destroy(new Error('Issuer stellar.toml exceeds the size limit'));
              return;
            }
            chunks.push(buffer);
          });
          response.on('end', () => finish(undefined, Buffer.concat(chunks).toString('utf8')));
          response.on('error', (error) => finish(error));
        },
      );
      request.on('error', (error) => finish(error));
      request.end();
    });
  } finally {
    agent.destroy();
  }
}

export function stellarTomlListsAsset(
  toml: string,
  assetCode: string,
  assetIssuer: string,
): boolean {
  let inCurrency = false;
  let code: string | undefined;
  let issuer: string | undefined;
  const matches = () => inCurrency && code === assetCode && issuer === assetIssuer;

  for (const line of toml.split(/\r?\n/)) {
    const section = line.match(/^\s*\[\[([A-Za-z0-9_]+)\]\]\s*(?:#.*)?$/);
    if (section) {
      if (matches()) return true;
      inCurrency = section[1] === 'CURRENCIES';
      code = undefined;
      issuer = undefined;
      continue;
    }
    if (!inCurrency) continue;

    const field = line.match(/^\s*(code|issuer)\s*=\s*["']([^"']*)["']\s*(?:#.*)?$/);
    if (field?.[1] === 'code') code = field[2];
    if (field?.[1] === 'issuer') issuer = field[2];
  }

  return matches();
}
