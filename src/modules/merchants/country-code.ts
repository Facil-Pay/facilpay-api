/** Label used in analytics for payments whose payer country could not be resolved. */
export const UNKNOWN_COUNTRY = 'unknown';

/**
 * Normalises a geo-lookup result to an ISO 3166-1 alpha-2 code (e.g. `NG`).
 * Anything else (null, empty, malformed) becomes `null` so it is reported as
 * {@link UNKNOWN_COUNTRY}.
 */
export function normalizeCountryCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

/**
 * Resolves the payer country for a new payment from the request IP. Lookup
 * failures never block payment creation; they simply yield `null`.
 */
export function resolvePayerCountry(
  lookup: { lookupCountry(ip: string): string | null } | null | undefined,
  ip: string | null | undefined,
): string | null {
  if (!lookup || !ip) return null;
  try {
    return normalizeCountryCode(lookup.lookupCountry(ip));
  } catch {
    return null;
  }
}
