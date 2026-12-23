import {
  applyPaymentCompletionToLtv,
  applyRefundToLtv,
  type CustomerLtvStats,
} from './customer-ltv.util';

describe('customer-ltv.util', () => {
  it('increments lifetimeValue per currency, paymentCount, and payment timestamps', () => {
    const initial: CustomerLtvStats = {
      lifetimeValue: {},
      paymentCount: 0,
      firstPaymentAt: null,
      lastPaymentAt: null,
    };
    const t1 = new Date('2026-12-01T10:00:00Z');
    const t2 = new Date('2026-12-02T10:00:00Z');

    const after1 = applyPaymentCompletionToLtv(initial, 'usdc', 25.5, t1);
    expect(after1.lifetimeValue).toEqual({ USDC: 25.5 });
    expect(after1.paymentCount).toBe(1);
    expect(after1.firstPaymentAt).toEqual(t1);
    expect(after1.lastPaymentAt).toEqual(t1);

    const after2 = applyPaymentCompletionToLtv(after1, 'USDC', 10, t2);
    expect(after2.lifetimeValue).toEqual({ USDC: 35.5 });
    expect(after2.paymentCount).toBe(2);
    expect(after2.firstPaymentAt).toEqual(t1);
    expect(after2.lastPaymentAt).toEqual(t2);
  });

  it('reduces lifetimeValue on refund without going below zero', () => {
    const stats: CustomerLtvStats = {
      lifetimeValue: { USDC: 35.5 },
      paymentCount: 2,
      firstPaymentAt: new Date('2026-12-01T10:00:00Z'),
      lastPaymentAt: new Date('2026-12-02T10:00:00Z'),
    };
    const afterRefund = applyRefundToLtv(stats, 'USDC', 15.5);
    expect(afterRefund.lifetimeValue).toEqual({ USDC: 20 });

    const overRefund = applyRefundToLtv(afterRefund, 'USDC', 50);
    expect(overRefund.lifetimeValue).toEqual({ USDC: 0 });
  });
});
