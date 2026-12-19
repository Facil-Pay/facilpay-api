import { NotFoundException } from '@nestjs/common';
import { CustomersService } from './customers.service';
import { Customer } from './customer.entity';

describe('Customer erasure', () => {
  let manager: any;
  let audit: any;
  let service: CustomersService;
  beforeEach(() => {
    manager = { findOne: jest.fn().mockResolvedValue({ id: 'customer', email: 'person@example.com' }), query: jest.fn().mockResolvedValue([]), delete: jest.fn(), update: jest.fn() };
    audit = { record: jest.fn() };
    service = new CustomersService({} as any, {} as any, {} as any, { transaction: fn => fn(manager) } as any, audit);
  });
  it('removes PII and records the actor inside the transaction', async () => {
    await service.erase('customer', 'merchant', 'actor');
    expect(manager.update).toHaveBeenCalledWith(Customer, { id: 'customer', merchantId: 'merchant' }, expect.objectContaining({ name: 'Erased customer', phone: null, metadata: null, tags: [], erasedAt: expect.any(Date) }));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'actor', action: 'customer.erased' }), manager);
    const sql = manager.query.mock.calls.map(c => c[0]).join(' ');
    expect(sql).toContain('UPDATE "email_logs"');
    expect(sql).toContain('DELETE FROM "invoice_attachments"');
    expect(sql).not.toMatch(/SET "amount"|SET "txHash"/);
  });
  it('does not erase customers outside the merchant', async () => {
    manager.findOne.mockResolvedValue(null);
    await expect(service.erase('customer', 'other', 'actor')).rejects.toThrow(NotFoundException);
    expect(manager.query).not.toHaveBeenCalled();
  });
  it('is idempotent and propagates audit failures', async () => {
    manager.findOne.mockResolvedValueOnce({ erasedAt: new Date() });
    await service.erase('customer', 'merchant', 'actor');
    expect(manager.query).not.toHaveBeenCalled();
    audit.record.mockRejectedValue(new Error('audit failure'));
    await expect(service.erase('customer', 'merchant', 'actor')).rejects.toThrow('audit failure');
  });
});
