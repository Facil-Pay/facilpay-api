import {
  defaultMarketingConsent,
  recordMarketingConsentChange,
} from './customer-marketing-consent.util';

describe('customer-marketing-consent.util', () => {
  it('defaults marketing consent to unknown', () => {
    expect(defaultMarketingConsent()).toEqual({
      status: 'unknown',
      source: null,
      updatedAt: null,
    });
  });

  it('records consent changes with history entry', () => {
    const now = new Date('2026-12-20T12:00:00Z');
    const { state, historyEntry } = recordMarketingConsentChange(
      'c1',
      'm1',
      'granted',
      'checkout_session',
      now,
    );
    expect(state).toEqual({
      status: 'granted',
      source: 'checkout_session',
      updatedAt: '2026-12-20T12:00:00.000Z',
    });
    expect(historyEntry).toEqual({
      customerId: 'c1',
      merchantId: 'm1',
      status: 'granted',
      source: 'checkout_session',
      createdAt: now,
    });
  });
});
