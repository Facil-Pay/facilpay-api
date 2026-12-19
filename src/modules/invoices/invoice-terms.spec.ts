import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Invoice, InvoiceStatus } from './invoice.entity';
import { InvoiceLineItem } from './invoice-line-item.entity';
import { InvoicesService } from './invoices.service';
import { invoicePrice } from './invoice-terms';
import { settleInvoicePayment } from './settle-invoice-payment';
import { Payment, PaymentStatus } from '../payments/payment.entity';
import { AuditLog } from '../audit-logs/audit-log.entity';

const sentAt = new Date('2030-01-01T12:00:00Z');
const deadline = new Date('2030-01-11T12:00:00Z');
const makeInvoice = () => Object.assign(new Invoice(), {
  id: 'invoice', merchantId: 'merchant', draftedBy: 'drafter', number: 1,
  customerEmail: 'buyer@example.com', currency: 'USD', total: '100.00', subtotal: '100.00', taxAmount: '0.00', taxRate: '0.00',
  status: InvoiceStatus.OPEN, sentAt, dueDate: new Date('2030-01-31T12:00:00Z'), lineItems: [],
  earlyPaymentDiscount: { percent: 2, days: 10 },
});

describe('invoice terms and approvals', () => {
  let invoice: Invoice;
  let manager: any;
  let service: InvoicesService;
  let webhook: jest.Mock;
  let runner: any;
  let settings: any;
  let paid: Payment[];

  beforeEach(() => {
    invoice = makeInvoice(); paid = []; settings = null;
    manager = {
      findOne: jest.fn(async (entity) => entity === Invoice ? invoice : null),
      find: jest.fn(async (entity) => entity === Payment ? paid : invoice.lineItems),
      create: jest.fn((entity, data) => Object.assign(new entity(), data)),
      save: jest.fn(async value => {
        if (value instanceof InvoiceLineItem) invoice.lineItems.push(value);
        return value;
      }),
    };
    runner = { manager, connect: jest.fn(), startTransaction: jest.fn(), commitTransaction: jest.fn(), rollbackTransaction: jest.fn(), release: jest.fn() };
    webhook = jest.fn();
    service = new InvoicesService({ find: jest.fn(async () => [invoice]), findOne: jest.fn(async () => invoice) } as any,
      {} as any, { findOne: jest.fn(async () => settings) } as any,
      { transaction: async fn => fn(manager), createQueryRunner: () => runner } as any,
      {} as any, {} as any, {} as any, {} as any, { dispatchEventToMerchant: webhook } as any);
  });

  it.each([
    [new Date(deadline.getTime() - 1), '98.00', '2.00'],
    [deadline, '100.00', '0.00'],
    [new Date(deadline.getTime() + 1), '100.00', '0.00'],
  ] as Array<[Date, string, string]>)('prices the exclusive discount deadline at %s', (now, amountDue, discountAmount) => {
    expect(invoicePrice(invoice, now)).toMatchObject({ amountDue, discountAmount, discountDeadline: deadline });
    expect(invoice.total).toBe('100.00');
  });

  it('settles a timely discounted receipt and preserves its discount for the paid PDF', async () => {
    const payment = Object.assign(new Payment(), { id: 'payment', invoiceId: invoice.id, merchantId: invoice.merchantId, currency: 'USD', status: PaymentStatus.COMPLETED, amount: 98 });
    paid.push(payment);
    await settleInvoicePayment(manager, payment, new Date(deadline.getTime() - 1));
    expect(invoice).toMatchObject({ status: InvoiceStatus.PAID, amountPaid: '98.00', discountApplied: '2.00' });
    expect(invoicePrice(invoice, new Date('2031-01-01'))).toMatchObject({ amountDue: '0.00', discountAmount: '2.00' });
  });

  it('leaves a balance for discounted funds received exactly at the deadline and accepts a top-up', async () => {
    const payment = Object.assign(new Payment(), { id: 'payment', invoiceId: invoice.id, merchantId: invoice.merchantId, currency: 'USD', status: PaymentStatus.COMPLETED, amount: 98 });
    paid.push(payment);
    await settleInvoicePayment(manager, payment, deadline);
    expect(invoice.status).toBe(InvoiceStatus.OPEN);
    expect(invoicePrice(invoice, deadline).amountDue).toBe('2.00');
    const topUp = Object.assign(new Payment(), { ...payment, id: 'top-up', amount: 2 });
    paid.push(topUp);
    await settleInvoicePayment(manager, topUp, deadline);
    expect(invoice.status).toBe(InvoiceStatus.PAID);
    expect(invoice.discountApplied).toBe('0.00');
  });

  it.each(['fixed', 'percentage'] as const)('applies a %s fee once and emits invoice.updated', async type => {
    invoice.lateFee = { type, amount: 5, graceDays: 2 };
    const now = new Date('2030-02-03T12:00:00Z');
    await service.applyLateFee(invoice.id, now);
    await service.applyLateFee(invoice.id, now);
    expect(invoice.total).toBe('105.00');
    expect(invoice.lineItems).toHaveLength(1);
    expect(invoice.lineItems[0]).toMatchObject({ type: 'late_fee', amount: '5.00' });
    expect(webhook).toHaveBeenCalledTimes(1);
    expect(webhook).toHaveBeenCalledWith('merchant', 'invoice.updated', expect.objectContaining({ total: '105.00' }));
  });

  it('does not apply a fee during the grace period, including its exact end', async () => {
    invoice.lateFee = { type: 'fixed', amount: 5, graceDays: 2 };
    expect(await service.applyLateFee(invoice.id, new Date('2030-02-02T12:00:00Z'))).toBeNull();
    expect(manager.save).not.toHaveBeenCalled();
  });

  it.each([InvoiceStatus.PAID, InvoiceStatus.VOID, InvoiceStatus.UNCOLLECTIBLE, InvoiceStatus.DRAFT, InvoiceStatus.PENDING_APPROVAL])('skips late fees for %s', async status => {
    invoice.status = status;
    invoice.lateFee = { type: 'fixed', amount: 5, graceDays: 0 };
    expect(await service.applyLateFee(invoice.id, new Date('2031-01-01'))).toBeNull();
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('forbids self approval', async () => {
    invoice.status = InvoiceStatus.PENDING_APPROVAL;
    await expect(service.review('merchant', invoice.id, 'drafter', true)).rejects.toThrow(ForbiddenException);
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('forbids the last editor from approving a different author’s invoice', async () => {
    invoice.status = InvoiceStatus.PENDING_APPROVAL;
    invoice.lastEditedBy = 'finance';
    await expect(service.review('merchant', invoice.id, 'finance', true)).rejects.toThrow(ForbiddenException);
    expect(manager.save).not.toHaveBeenCalled();
  });

  it.each([true, false])('records the review decision %s in the transaction audit log', async approved => {
    invoice.status = InvoiceStatus.PENDING_APPROVAL;
    await service.review('merchant', invoice.id, 'finance', approved);
    expect(invoice.approvedBy).toBe(approved ? 'finance' : null);
    expect(invoice.status).toBe(InvoiceStatus.DRAFT);
    expect(manager.save).toHaveBeenCalledWith(expect.objectContaining({
      action: approved ? 'invoice.approved' : 'invoice.rejected', actorId: 'finance', resourceId: invoice.id,
    }));
    expect(manager.create).toHaveBeenCalledWith(AuditLog, expect.any(Object));
  });

  it('returns conflict when sending an unapproved draft above the merchant threshold', async () => {
    invoice.status = InvoiceStatus.DRAFT;
    settings = { invoiceApprovalRequired: true, invoiceApprovalThreshold: '50.00' };
    await expect(service.send('merchant', invoice.id)).rejects.toThrow(ConflictException);
    expect(runner.rollbackTransaction).toHaveBeenCalled();
  });


  it('includes saved recipients and the late fee in the next scheduled reminder', async () => {
    const now = new Date('2030-02-01T12:00:00Z');
    invoice.status = InvoiceStatus.OVERDUE;
    invoice.dueDate = now;
    invoice.total = '105.00';
    invoice.ccEmails = ['ap@example.com'];
    invoice.bccEmails = ['audit@example.com'];
    invoice.lineItems = [Object.assign(new InvoiceLineItem(), { type: 'late_fee', amount: '5.00' })];
    settings = { remindersEnabled: true, reminderOffsets: [0] };
    jest.spyOn(service, 'applyLateFee').mockResolvedValue(invoice);
    const send = jest.fn();
    (service as any).emailNotificationService = { sendInvoiceCreated: send };
    (service as any).configService = { get: () => 'https://example.com' };
    const builder: any = {};
    for (const method of ['update', 'set', 'where', 'andWhere']) builder[method] = jest.fn(() => builder);
    builder.execute = jest.fn();
    (service as any).invoiceRepository.createQueryBuilder = () => builder;
    await service.processInvoiceTerms(now);
    expect(send).toHaveBeenCalledWith('buyer@example.com', expect.objectContaining({
      ccEmails: ['ap@example.com'], bccEmails: ['audit@example.com'], lateFeeAmount: '5.00', amount: '105.00',
    }), expect.any(String));
  });

  it('uses a strict approval threshold', () => {
    const required = (service as any).requiresApproval.bind(service);
    expect(required({ invoiceApprovalRequired: true, invoiceApprovalThreshold: '100.00' }, '100.00')).toBe(false);
    expect(required({ invoiceApprovalRequired: true, invoiceApprovalThreshold: '100.00' }, '100.01')).toBe(true);
    expect(required({ invoiceApprovalRequired: true, invoiceApprovalThreshold: null }, '1.00')).toBe(true);
  });
});
