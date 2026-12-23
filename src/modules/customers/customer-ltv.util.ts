export interface CustomerLtvStats {
  lifetimeValue: Record<string, number>;
  paymentCount: number;
  firstPaymentAt: Date | null;
  lastPaymentAt: Date | null;
}

export function applyPaymentCompletionToLtv(
  stats: CustomerLtvStats,
  currency: string,
  amount: number,
  paidAt: Date,
): CustomerLtvStats {
  const key = currency.trim().toUpperCase();
  const nextLtv = { ...stats.lifetimeValue };
  nextLtv[key] = Number(((nextLtv[key] ?? 0) + amount).toFixed(8));

  return {
    lifetimeValue: nextLtv,
    paymentCount: stats.paymentCount + 1,
    firstPaymentAt:
      stats.firstPaymentAt && stats.firstPaymentAt <= paidAt
        ? stats.firstPaymentAt
        : paidAt,
    lastPaymentAt:
      stats.lastPaymentAt && stats.lastPaymentAt >= paidAt
        ? stats.lastPaymentAt
        : paidAt,
  };
}

export function applyRefundToLtv(
  stats: CustomerLtvStats,
  currency: string,
  refundAmount: number,
): CustomerLtvStats {
  const key = currency.trim().toUpperCase();
  const nextLtv = { ...stats.lifetimeValue };
  const current = nextLtv[key] ?? 0;
  nextLtv[key] = Math.max(0, Number((current - refundAmount).toFixed(8)));

  return {
    ...stats,
    lifetimeValue: nextLtv,
  };
}
