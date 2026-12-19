import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { attachmentMime, MAX_ATTACHMENT_SIZE } from './attachment-content';
import { InvoiceStatus } from './invoice.entity';
import { InvoicesService } from './invoices.service';
import { CreateInvoiceDto } from './dto/invoice.dto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

const pdf = Buffer.from('%PDF-1.7\ncontent\n%%EOF');
describe('Invoice documents', () => {
  let service: InvoicesService;
  let manager: any;
  beforeEach(() => {
    manager = {
      findOne: jest.fn().mockResolvedValue({ id: 'invoice', merchantId: 'merchant', status: InvoiceStatus.DRAFT }),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((_entity, data) => data),
      save: jest.fn(async value => ({ id: 'attachment', ...value })),
    };
    service = new InvoicesService({} as any, {} as any, {} as any,
      { transaction: fn => fn(manager) } as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  });
  it('detects bytes independently of supplied filename', async () => {
    const result = await service.addAttachment('merchant', 'invoice', { originalname: 'image.jpg', buffer: pdf });
    expect(result.mimeType).toBe('application/pdf');
    expect(result).not.toHaveProperty('content');
    expect(manager.findOne).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ where: { id: 'invoice', merchantId: 'merchant' }, lock: { mode: 'pessimistic_write' } }));
  });
  it('rejects forged file types and oversized files', () => {
    expect(() => attachmentMime(Buffer.from('pretend.pdf'))).toThrow(BadRequestException);
    expect(() => attachmentMime(Buffer.alloc(MAX_ATTACHMENT_SIZE + 1))).toThrow(BadRequestException);
  });
  it('enforces total invoice size under the lock', async () => {
    manager.find.mockResolvedValue([{ size: 10 * 1024 * 1024 }]);
    await expect(service.addAttachment('merchant', 'invoice', { originalname: 'a.pdf', buffer: pdf })).rejects.toThrow(BadRequestException);
    expect(manager.save).not.toHaveBeenCalled();
  });
  it('rejects another merchant and non-draft invoices', async () => {
    manager.findOne.mockResolvedValueOnce(null);
    await expect(service.addAttachment('other', 'invoice', { originalname: 'a.pdf', buffer: pdf })).rejects.toThrow(NotFoundException);
    manager.findOne.mockResolvedValue({ status: InvoiceStatus.PAID });
    await expect(service.addAttachment('merchant', 'invoice', { originalname: 'a.pdf', buffer: pdf })).rejects.toThrow(ConflictException);
  });
  it('persists PO numbers and custom fields in a draft update', async () => {
    const invoice: any = { id: 'invoice', merchantId: 'merchant', status: InvoiceStatus.DRAFT };
    const repository: any = { findOne: jest.fn().mockResolvedValue(invoice), save: jest.fn(async value => value) };
    (service as any).invoiceRepository = repository;
    await service.update('merchant', 'invoice', { poNumber: 'PO-1', customFields: [{ label: 'Project', value: 'Orion' }] });
    expect(repository.save).toHaveBeenCalledWith(expect.objectContaining({ poNumber: 'PO-1', customFields: [{ label: 'Project', value: 'Orion' }] }));
  });
  it('removes attachment bytes when a draft is deleted', async () => {
    const invoice: any = { id: 'invoice', merchantId: 'merchant', status: InvoiceStatus.DRAFT };
    (service as any).invoiceRepository = { findOne: jest.fn().mockResolvedValue(invoice) };
    (service as any).webhooksService = { dispatchEventToMerchant: jest.fn() };
    manager.findOne.mockResolvedValue({ ...invoice });
    manager.delete = jest.fn();
    await service.remove('merchant', 'invoice');
    expect(manager.delete).toHaveBeenCalledWith(expect.anything(), { invoiceId: 'invoice' });
  });
  it('filters invoice lists by PO and searches custom fields', async () => {
    const query: any = {};
    for (const method of ['leftJoinAndSelect', 'where', 'andWhere', 'orderBy']) query[method] = jest.fn(() => query);
    query.getMany = jest.fn().mockResolvedValue([]);
    (service as any).invoiceRepository = { createQueryBuilder: () => query };
    await service.findAll('merchant', { poNumber: 'PO-42', search: 'Orion' });
    expect(query.where).toHaveBeenCalledWith('invoice.merchantId = :merchantId', { merchantId: 'merchant' });
    expect(query.andWhere).toHaveBeenCalledWith('invoice.poNumber = :poNumber', { poNumber: 'PO-42' });
    expect(query.andWhere).toHaveBeenCalledWith(expect.anything(), { search: '%Orion%' });
  });
  it('validates PO and nested custom field limits', async () => {
    const dto = plainToInstance(CreateInvoiceDto, { customerEmail: 'a@example.com', currency: 'USD', dueDate: '2030-01-01', lineItems: [{ description: 'Service', quantity: 1, unitPrice: 10 }], poNumber: 'x'.repeat(101), customFields: Array.from({ length: 11 }, () => ({ label: 'x'.repeat(101), value: 'x'.repeat(501) })) });
    const errors = await validate(dto);
    expect(errors.map(e => e.property)).toEqual(expect.arrayContaining(['poNumber', 'customFields']));
  });
});
