import { EntityManager } from 'typeorm';
import { Invoice, InvoiceStatus } from './invoice.entity';
import { Payment, PaymentStatus } from '../payments/payment.entity';
import { invoicePrice } from './invoice-terms';

/** Called in the same transaction that records receipt of a payment. */
export async function settleInvoicePayment(manager: EntityManager, payment: Payment, receivedAt = new Date()): Promise<Invoice | null> {
  if (!payment.invoiceId || payment.status !== PaymentStatus.COMPLETED) return null;
  const invoice = await manager.findOne(Invoice, { where: { id: payment.invoiceId }, lock: { mode: 'pessimistic_write' } });
  if (!invoice || ![InvoiceStatus.OPEN, InvoiceStatus.OVERDUE, InvoiceStatus.UNCOLLECTIBLE].includes(invoice.status)) return null;
  if (invoice.currency !== payment.currency || invoice.merchantId !== payment.merchantId) return null;
  const completed = await manager.find(Payment, { where: { invoiceId: invoice.id, status: PaymentStatus.COMPLETED } });
  const amountPaid = Math.round(completed.filter(p => p.currency === invoice.currency && p.merchantId === invoice.merchantId)
    .reduce((sum, p) => sum + Number(p.amount), 0) * 100) / 100;
  const price = invoicePrice({ ...invoice, amountPaid: 0 }, receivedAt);
  invoice.amountPaid = amountPaid.toFixed(2);
  // A checkout started early does not preserve its discount after the deadline.
  // Late underpayments remain recorded; the public invoice exposes the balance.
  if (amountPaid >= Number(price.amountDue)) {
    invoice.status = InvoiceStatus.PAID;
    invoice.discountApplied = price.discountAmount;
  }
  invoice.paymentId = payment.id;
  return manager.save(invoice);
}
