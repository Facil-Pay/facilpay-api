export type MarketingConsentStatus = 'unknown' | 'granted' | 'revoked';

export interface MarketingConsentState {
  status: MarketingConsentStatus;
  source: string | null;
  updatedAt: string | null;
}

export interface MarketingConsentHistoryEntry {
  customerId: string;
  merchantId: string;
  status: MarketingConsentStatus;
  source: string | null;
  createdAt: Date;
}

export function defaultMarketingConsent(): MarketingConsentState {
  return { status: 'unknown', source: null, updatedAt: null };
}

export function recordMarketingConsentChange(
  customerId: string,
  merchantId: string,
  status: MarketingConsentStatus,
  source: string | null,
  at: Date = new Date(),
): {
  state: MarketingConsentState;
  historyEntry: MarketingConsentHistoryEntry;
} {
  return {
    state: {
      status,
      source,
      updatedAt: at.toISOString(),
    },
    historyEntry: {
      customerId,
      merchantId,
      status,
      source,
      createdAt: at,
    },
  };
}
