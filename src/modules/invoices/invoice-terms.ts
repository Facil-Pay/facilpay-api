export interface EarlyPaymentDiscount { percent: number; days: number }
export interface LateFee { type: 'fixed' | 'percentage'; amount: number; graceDays: number }

export const normalizeEmails = (emails: string[] | null = []): string[] =>
  [...new Set((emails ?? []).map(email => email.trim().toLowerCase()))];

export function invoicePrice(invoice: {
  total: string | number; earlyPaymentDiscount?: EarlyPaymentDiscount | null;
  amountPaid?: string | number; sentAt?: Date | null; status?: string; discountApplied?: string | number;
}, now = new Date()) {
  const terms = invoice.earlyPaymentDiscount;
  const deadline = terms && invoice.sentAt
    ? new Date(new Date(invoice.sentAt).getTime() + terms.days * 86400000) : null;
  // The deadline is exclusive: receipt at the exact deadline owes the full total.
  const eligible = deadline && now.getTime() < deadline.getTime() &&
    ['OPEN', 'OVERDUE', 'UNCOLLECTIBLE'].includes(invoice.status ?? '');
  const discount = invoice.status === 'PAID' ? Number(invoice.discountApplied ?? 0)
    : eligible ? Math.round(Number(invoice.total) * terms!.percent) / 100 : 0;
  return { discountDeadline: deadline, discountAmount: discount.toFixed(2),
    amountDue: invoice.status === 'PAID' ? '0.00' : (Math.max(0, Math.round((Number(invoice.total) - discount - Number(invoice.amountPaid ?? 0)) * 100) / 100)).toFixed(2) };
}
