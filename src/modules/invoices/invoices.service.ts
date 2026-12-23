import { settleInvoicePayment } from './settle-invoice-payment';
import { Customer } from '../customers/customer.entity';
import { AuditLog } from '../audit-logs/audit-log.entity';
import { Payment } from '../payments/payment.entity';
import { invoicePrice, normalizeEmails } from './invoice-terms';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { CronExpression } from '@nestjs/schedule';
import { DataSource, Repository, QueryRunner } from 'typeorm';
import { randomBytes } from 'crypto';
import type { Response } from 'express';
import { InvoiceAttachment } from './invoice-attachment.entity';
import { attachmentMime, MAX_INVOICE_ATTACHMENT_SIZE } from './attachment-content';
import { InvoiceListDto } from './dto/invoice.dto';
import { resolvePdfLocale } from '../notifications/i18n/pdf-locale';
import { Customer } from '../customers/customer.entity';
import { User } from '../users/user.entity';
import { Invoice, InvoiceStatus } from './invoice.entity';
import { InvoiceLineItem } from './invoice-line-item.entity';
import { InvoiceSequence } from './entities/invoice-sequence.entity';
import { CreateInvoiceDto, UpdateInvoiceDto } from './dto/invoice.dto';
import { ProductsService } from '../products/products.service';
import { EmailNotificationService } from '../notifications/email-notification.service';
import { PaymentsService } from '../payments/payments.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { MerchantSettings } from '../merchants/entities/merchant-settings.entity';
import { serializeInvoice } from '../webhooks/payload-serializers/invoice.serializer';
import { generateStandaloneInvoicePdf } from '../payments/export/invoice.generator';
import { StorefrontsService } from '../merchants/storefronts.service';

const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

@Injectable()
export class InvoicesService {
  constructor(
    @InjectRepository(Invoice)
    private readonly invoiceRepository: Repository<Invoice>,
    @InjectRepository(InvoiceSequence)
    private readonly sequenceRepository: Repository<InvoiceSequence>,
    @InjectRepository(MerchantSettings)
    private readonly merchantSettingsRepository: Repository<MerchantSettings>,
    private readonly dataSource: DataSource,
    private readonly productsService: ProductsService,
    private readonly emailNotificationService: EmailNotificationService,
    private readonly paymentsService: PaymentsService,
    private readonly configService: ConfigService,
    private readonly webhooksService: WebhooksService,
    @Optional()
    private readonly storefrontsService?: StorefrontsService,
  ) {}

  async create(merchantId: string, dto: CreateInvoiceDto, actorId = merchantId): Promise<Invoice> {
    if (dto.storefrontId && !this.storefrontsService) {
      throw new BadRequestException('Storefront selection is unavailable');
    }
    const storefrontId = this.storefrontsService
      ? await this.storefrontsService.resolveStorefrontId(merchantId, dto.storefrontId)
      : null;
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      // Lock for the merchant to ensure number sequence consistency
      await runner.query('SELECT pg_advisory_xact_lock(hashtext($1))', [merchantId]);
      
      const result = await runner.query(
        'SELECT COALESCE(MAX("number"), 0) + 1 AS "nextNumber" FROM "invoices" WHERE "merchantId" = $1',
        [merchantId],
      );
      const number = Number(result[0].nextNumber);
      const resolvedItems = await this.resolveLineItems(
        merchantId,
        dto.lineItems,
        dto.currency,
      );
      const totals = this.calculateTotals(resolvedItems, dto.taxRate ?? 0);
      const settings = await this.merchantSettingsRepository.findOne({ where: { merchantId } });
      const customer = await runner.manager.findOne(Customer, { where: { merchantId, email: dto.customerEmail.trim().toLowerCase() } });
      const invoice = runner.manager.create(Invoice, {
        merchantId,
        storefrontId,
        number,
        customerEmail: dto.customerEmail.trim().toLowerCase(),
        ccEmails: normalizeEmails(dto.ccEmails ?? customer?.ccEmails),
        bccEmails: normalizeEmails(dto.bccEmails ?? customer?.bccEmails),
        earlyPaymentDiscount: dto.earlyPaymentDiscount ?? null,
        lateFee: dto.lateFee === undefined ? settings?.lateFee ?? null : dto.lateFee,
        draftedBy: actorId,
        lastEditedBy: actorId,
        customerName: dto.customerName ?? null,
        currency: dto.currency,
        ...totals,
        taxRate: (dto.taxRate ?? 0).toFixed(2),
        dueDate: new Date(dto.dueDate),
        status: this.requiresApproval(settings, totals.total) ? InvoiceStatus.PENDING_APPROVAL : InvoiceStatus.DRAFT,
        publicToken: randomBytes(32).toString('hex'),
        lineItems: this.toLineItems(resolvedItems),
      });
      const saved = await runner.manager.save(invoice);
      await runner.commitTransaction();
      return saved;
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
  }

  async findAll(merchantId: string, filters: InvoiceListDto = {}): Promise<Invoice[]> {
    const query = this.invoiceRepository.createQueryBuilder('invoice')
      .leftJoinAndSelect('invoice.lineItems', 'lineItem')
      .where('invoice.merchantId = :merchantId', { merchantId });
    if (filters.poNumber !== undefined) query.andWhere('invoice.poNumber = :poNumber', { poNumber: filters.poNumber });
    if (filters.search) query.andWhere(new Brackets(q => q
      .where('invoice.poNumber ILIKE :search')
      .orWhere('CAST(invoice.customFields AS text) ILIKE :search')), { search: '%' + filters.search + '%' });
    return query.orderBy('invoice.number', 'DESC').getMany();
  }

  async findOne(merchantId: string, id: string): Promise<Invoice> {
    const invoice = await this.invoiceRepository.findOne({
      where: { id },
      relations: { lineItems: true },
    });
    if (!invoice) throw new NotFoundException('Invoice not found');
    if (invoice.merchantId !== merchantId) throw new ForbiddenException();
    return this.updateOverdueStatus(invoice);
  }

  async update(merchantId: string, id: string, dto: UpdateInvoiceDto, actorId = merchantId): Promise<Invoice> {
    if (dto.storefrontId && !this.storefrontsService) {
      throw new BadRequestException('Storefront selection is unavailable');
    }
    const storefrontId =
      dto.storefrontId !== undefined && this.storefrontsService
        ? await this.storefrontsService.resolveStorefrontId(merchantId, dto.storefrontId)
        : undefined;
    return this.dataSource.transaction(async manager => {
    const invoice = await manager.findOne(Invoice, { where: { id, merchantId }, lock: { mode: 'pessimistic_write' } });
    if (!invoice) throw new NotFoundException('Invoice not found');
    invoice.lineItems = await manager.find(InvoiceLineItem, { where: { invoiceId: id } });
    invoice.draftedBy ??= actorId;
    invoice.lastEditedBy = actorId;
    if (storefrontId !== undefined) invoice.storefrontId = storefrontId;
    this.assertDraft(invoice);
    invoice.approvedBy = null;
    if (dto.earlyPaymentDiscount !== undefined) invoice.earlyPaymentDiscount = dto.earlyPaymentDiscount;
    if (dto.lateFee !== undefined) invoice.lateFee = dto.lateFee;
    if (dto.ccEmails !== undefined) invoice.ccEmails = normalizeEmails(dto.ccEmails);
    if (dto.bccEmails !== undefined) invoice.bccEmails = normalizeEmails(dto.bccEmails);
    if (dto.customerEmail !== undefined) invoice.customerEmail = dto.customerEmail.trim().toLowerCase();
    if (dto.customerName !== undefined) invoice.customerName = dto.customerName ?? null;
    if (dto.currency !== undefined) invoice.currency = dto.currency;
    if (dto.dueDate !== undefined) invoice.dueDate = new Date(dto.dueDate);
    if (dto.taxRate !== undefined) invoice.taxRate = dto.taxRate.toFixed(2);
    if (dto.lineItems !== undefined) {
      const resolvedItems = await this.resolveLineItems(
        merchantId,
        dto.lineItems,
        invoice.currency,
      );
      Object.assign(invoice, this.calculateTotals(resolvedItems, Number(invoice.taxRate)));
      await manager.delete(InvoiceLineItem, { invoiceId: id });
      invoice.lineItems = this.toLineItems(resolvedItems);
    }
    if (dto.taxRate !== undefined && dto.lineItems === undefined) {
      const taxAmount = money(Number(invoice.subtotal) * Number(invoice.taxRate) / 100);
      invoice.taxAmount = taxAmount.toFixed(2);
      invoice.total = money(Number(invoice.subtotal) + taxAmount).toFixed(2);
    }
    return manager.save(invoice);
    });
  }

  async remove(merchantId: string, id: string): Promise<Invoice> {
    return this.transitionInvoice(merchantId, id, [InvoiceStatus.DRAFT], InvoiceStatus.VOID, 'invoice.voided');
  }

  async send(merchantId: string, id: string): Promise<Invoice> {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    let invoice: Invoice;
    try {
    const found = await runner.manager.findOne(Invoice, { where: { id, merchantId }, lock: { mode: 'pessimistic_write' } });
    if (!found) throw new NotFoundException('Invoice not found');
    invoice = found;
    this.assertDraft(invoice);
    const settings = await this.merchantSettingsRepository.findOne({ where: { merchantId } });
    if (this.requiresApproval(settings, invoice.total) && !invoice.approvedBy) {
      throw new ConflictException('Invoice requires approval before sending');
    }
    if (!invoice.customerEmail) throw new BadRequestException('Invoice customer email is required');
    
    // Assign final number when invoice is finalized (sent)
    await this.assignFinalInvoiceNumber(merchantId, invoice, runner);
    
    invoice.status = InvoiceStatus.OPEN;
    invoice.sentAt = new Date();
    await runner.manager.save(invoice);
    await runner.commitTransaction();
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
    const baseUrl = this.configService.get<string>('APP_URL', 'http://localhost:3000');
    const invoiceNumber = await this.formatInvoiceNumber(merchantId, invoice.number);
    await this.emailNotificationService.sendInvoiceCreated(invoice.customerEmail, {
      invoiceNumber,
      invoiceId: invoice.id,
      attachments: await this.emailAttachments(invoice.id),
      customerName: invoice.customerName,
      amount: invoicePrice(invoice).amountDue,
      ccEmails: invoice.ccEmails,
      bccEmails: invoice.bccEmails,
      currency: invoice.currency,
      dueDate: invoice.dueDate.toISOString(),
      payUrl: `${baseUrl.replace(/\/$/, '')}/v1/public/invoices/${invoice.publicToken}`,
      branding: this.storefrontsService
        ? await this.storefrontsService.getBranding(merchantId, invoice.storefrontId)
        : undefined,
    });
    await this.dispatchInvoiceEvent('invoice.sent', invoice);
    return invoice;
  }

  async void(merchantId: string, id: string): Promise<Invoice> {
    return this.transitionInvoice(merchantId, id, [InvoiceStatus.OPEN, InvoiceStatus.OVERDUE], InvoiceStatus.VOID, 'invoice.voided');
  }

  async markUncollectible(merchantId: string, id: string): Promise<Invoice> {
    return this.transitionInvoice(merchantId, id, [InvoiceStatus.OPEN, InvoiceStatus.OVERDUE], InvoiceStatus.UNCOLLECTIBLE, 'invoice.marked_uncollectible');
  }

  private async transitionInvoice(merchantId: string, id: string, allowed: InvoiceStatus[], status: InvoiceStatus, event: string): Promise<Invoice> {
    const saved = await this.dataSource.transaction(async manager => {
      const invoice = await manager.findOne(Invoice, { where: { id, merchantId }, lock: { mode: 'pessimistic_write' } });
      if (!invoice) throw new NotFoundException('Invoice not found');
      if (!allowed.includes(invoice.status)) throw new ConflictException('Invoice cannot change status from ' + invoice.status);
      invoice.status = status;
      await manager.save(invoice);
      invoice.lineItems = await manager.find(InvoiceLineItem, { where: { invoiceId: id } });
      return invoice;
    });
    await this.dispatchInvoiceEvent(event, saved);
    return saved;
  }

  async duplicate(merchantId: string, id: string, actorId = merchantId): Promise<Invoice> {
    const source = await this.findOne(merchantId, id);
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      await runner.query('SELECT pg_advisory_xact_lock(hashtext($1))', [merchantId]);
      const result = await runner.query(
        'SELECT COALESCE(MAX("number"), 0) + 1 AS "nextNumber" FROM "invoices" WHERE "merchantId" = $1',
        [merchantId],
      );
      const number = Number(result[0].nextNumber);
      const settings = await this.merchantSettingsRepository.findOne({ where: { merchantId } });
      const totals = this.calculateTotals(source.lineItems.filter(item => item.type !== 'late_fee').map(item => ({ quantity: Number(item.quantity), unitPrice: Number(item.unitPrice) })), Number(source.taxRate));
      const invoice = runner.manager.create(Invoice, {
        merchantId,
        storefrontId: source.storefrontId ?? null,
        number,
        ccEmails: source.ccEmails,
        bccEmails: source.bccEmails,
        earlyPaymentDiscount: source.earlyPaymentDiscount,
        lateFee: source.lateFee,
        draftedBy: actorId,
        customerEmail: source.customerEmail,
        customerName: source.customerName,
        currency: source.currency,
        subtotal: totals.subtotal,
        taxRate: source.taxRate,
        taxAmount: totals.taxAmount,
        total: totals.total,
        dueDate: source.dueDate,
        status: this.requiresApproval(settings, totals.total) ? InvoiceStatus.PENDING_APPROVAL : InvoiceStatus.DRAFT,
        publicToken: randomBytes(32).toString('hex'),
        lineItems: source.lineItems.filter(item => item.type !== 'late_fee').map((item) => ({
          description: item.description,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          amount: item.amount,
          productId: item.productId,
        }) as InvoiceLineItem),
      });
      const saved = await runner.manager.save(invoice);
      await runner.commitTransaction();
      return saved;
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
  }

  async findPublic(token: string): Promise<Invoice> {
    const invoice = await this.invoiceRepository.findOne({
      where: { publicToken: token },
      relations: { lineItems: true },
    });
    if (!invoice || [InvoiceStatus.DRAFT, InvoiceStatus.PENDING_APPROVAL].includes(invoice.status)) throw new NotFoundException('Invoice not found');
    return this.updateOverdueStatus(invoice);
  }

  async streamPdf(merchantId: string, id: string, response: Response): Promise<void> {
    const invoice = await this.findOne(merchantId, id);
    const invoiceNumber = await this.formatInvoiceNumber(merchantId, invoice.number);
    const document = generateStandaloneInvoicePdf({
      invoice: { ...invoice, ...invoicePrice(invoice) },
      branding: this.storefrontsService
        ? await this.storefrontsService.getBranding(merchantId, invoice.storefrontId)
        : undefined,
    });
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader(
      'Content-Disposition',
      `inline; filename="${invoiceNumber}.pdf"`,
    );
    document.pipe(response);
  }

  async pdfLocale(invoice: Invoice): Promise<string> {
    const customer = await this.dataSource.getRepository(Customer).findOne({ where: { merchantId: invoice.merchantId, email: invoice.customerEmail } });
    const merchant = await this.dataSource.getRepository(User).findOneBy({ id: invoice.merchantId });
    return resolvePdfLocale(customer?.metadata?.locale, merchant?.locale);
  }

  async listAttachments(invoiceId: string) {
    return this.dataSource.getRepository(InvoiceAttachment).find({ where: { invoiceId }, order: { createdAt: 'ASC' } });
  }

  async addAttachment(merchantId: string, id: string, file?: { buffer: Buffer; originalname: string }) {
    if (!file?.buffer) throw new BadRequestException('A file is required');
    const mimeType = attachmentMime(file.buffer);
    return this.dataSource.transaction(async manager => {
      const invoice = await manager.findOne(Invoice, { where: { id, merchantId }, lock: { mode: 'pessimistic_write' } });
      if (!invoice) throw new NotFoundException('Invoice not found');
      this.assertDraft(invoice);
      const attachments = await manager.find(InvoiceAttachment, { where: { invoiceId: id } });
      if (attachments.reduce((sum, a) => sum + a.size, 0) + file.buffer.length > MAX_INVOICE_ATTACHMENT_SIZE) {
        throw new BadRequestException('Total attachments cannot exceed 10 MiB per invoice');
      }
      const attachment = await manager.save(manager.create(InvoiceAttachment, {
        invoiceId: id, filename: file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-255) || 'attachment',
        mimeType, size: file.buffer.length, content: file.buffer,
      }));
      const { content, ...metadata } = attachment;
      return metadata;
    });
  }

  async downloadAttachment(token: string, attachmentId: string, response: Response) {
    const invoice = await this.findPublic(token);
    const attachment = await this.dataSource.getRepository(InvoiceAttachment).findOne({
      where: { id: attachmentId, invoiceId: invoice.id },
      select: { id: true, filename: true, mimeType: true, content: true },
    });
    if (!attachment) throw new NotFoundException('Attachment not found');
    response.setHeader('Content-Type', attachment.mimeType);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Disposition', 'attachment; filename="' + attachment.filename + '"');
    response.send(attachment.content);
  }

  private async emailAttachments(invoiceId: string) {
    const attachments = await this.dataSource.getRepository(InvoiceAttachment).find({ where: { invoiceId }, select: { filename: true, mimeType: true, content: true } });
    return attachments.map(a => ({ filename: a.filename, contentType: a.mimeType, content: a.content.toString('base64'), encoding: 'base64' as const }));
  }

  async pay(token: string, payerEmail?: string): Promise<unknown> {
    const invoice = await this.findPublic(token);
    if (![InvoiceStatus.OPEN, InvoiceStatus.OVERDUE, InvoiceStatus.UNCOLLECTIBLE].includes(invoice.status)) {
      throw new ConflictException('Invoice is not payable');
    }
    return this.paymentsService.createForInvoice(invoice, payerEmail);
  }

  async markPaid(invoiceId: string, paymentId: string): Promise<void> {
    const settled = await this.dataSource.transaction(async manager => {
      const payment = await manager.findOne(Payment, { where: { id: paymentId, invoiceId } });
      return payment ? settleInvoicePayment(manager, payment) : null;
    });
    if (settled?.status === InvoiceStatus.PAID) await this.dispatchInvoiceEvent('invoice.paid', settled);
  }

  @SingletonCron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async markOverdueInvoices(): Promise<void> {
    const overdueInvoices = await this.invoiceRepository.find({
      where: { status: InvoiceStatus.OPEN },
      relations: { lineItems: true },
    });
    const toMarkOverdue = overdueInvoices.filter(
      (invoice) => invoice.dueDate < new Date(),
    );
    if (toMarkOverdue.length === 0) return;

    await this.invoiceRepository
      .createQueryBuilder()
      .update(Invoice)
      .set({ status: InvoiceStatus.OVERDUE })
      .where('status = :status', { status: InvoiceStatus.OPEN })
      .andWhere('"dueDate" < :now', { now: new Date() })
      .execute();

    for (const invoice of toMarkOverdue) {
      invoice.status = InvoiceStatus.OVERDUE;
      await this.dispatchInvoiceEvent('invoice.overdue', invoice);
    }
  }

  private requiresApproval(settings: MerchantSettings | null, total: string): boolean {
    return !!settings?.invoiceApprovalRequired &&
      (settings.invoiceApprovalThreshold == null || Number(total) > Number(settings.invoiceApprovalThreshold));
  }

  async submitApproval(merchantId: string, id: string): Promise<Invoice> {
    return this.dataSource.transaction(async manager => {
      const invoice = await manager.findOne(Invoice, { where: { id, merchantId }, lock: { mode: 'pessimistic_write' } });
      if (!invoice) throw new NotFoundException('Invoice not found');
      this.assertDraft(invoice);
      invoice.status = InvoiceStatus.PENDING_APPROVAL;
      invoice.approvedBy = null;
      return manager.save(invoice);
    });
  }

  async review(merchantId: string, id: string, actorId: string, approved: boolean): Promise<Invoice> {
    return this.dataSource.transaction(async manager => {
      const invoice = await manager.findOne(Invoice, { where: { id, merchantId }, lock: { mode: 'pessimistic_write' } });
      if (!invoice) throw new NotFoundException('Invoice not found');
      if (invoice.status !== InvoiceStatus.PENDING_APPROVAL) throw new ConflictException('Invoice is not pending approval');
      // Legacy drafts with no author cannot be approved without being edited first.
      if (approved && (!invoice.draftedBy || invoice.draftedBy === actorId || invoice.lastEditedBy === actorId)) {
        throw new ForbiddenException('The drafter cannot approve their own invoice');
      }
      invoice.approvedBy = approved ? actorId : null;
      invoice.status = InvoiceStatus.DRAFT;
      await manager.save(manager.create(AuditLog, {
        actorId, actorType: 'user', action: approved ? 'invoice.approved' : 'invoice.rejected',
        resourceType: 'invoice', resourceId: id, metadata: { merchantId, draftedBy: invoice.draftedBy },
      }));
      return manager.save(invoice);
    });
  }

  @SingletonCron(CronExpression.EVERY_DAY_AT_1AM, { timeZone: 'UTC' })
  async processInvoiceTerms(now = new Date()): Promise<void> {
    const invoices = await this.invoiceRepository.find({ where: [
      { status: InvoiceStatus.OPEN }, { status: InvoiceStatus.OVERDUE },
    ] });
    for (const candidate of invoices) {
      const updated = await this.applyLateFee(candidate.id, now);
      const invoice = updated ?? await this.invoiceRepository.findOne({ where: { id: candidate.id }, relations: { lineItems: true } });
      if (!invoice || ![InvoiceStatus.OPEN, InvoiceStatus.OVERDUE].includes(invoice.status)) continue;
      const settings = await this.merchantSettingsRepository.findOne({ where: { merchantId: invoice.merchantId } });
      if (settings?.remindersEnabled === false) continue;
      for (const offset of settings?.reminderOffsets ?? [-3, 0, 7]) {
        const reminderDay = new Date(invoice.dueDate.getTime() + offset * 86400000).toISOString().slice(0, 10);
        if (reminderDay !== now.toISOString().slice(0, 10)) continue;
        const key = reminderDay + ':' + offset;
        if (invoice.reminderKeys?.includes(key)) continue;
        const baseUrl = this.configService.get<string>('APP_URL', 'http://localhost:3000');
        await this.emailNotificationService.sendInvoiceCreated(invoice.customerEmail, {
          invoiceNumber: await this.formatInvoiceNumber(invoice.merchantId, invoice.number),
          customerName: invoice.customerName, currency: invoice.currency, amount: invoicePrice(invoice, now).amountDue,
          dueDate: invoice.dueDate.toISOString(),
          payUrl: baseUrl.replace(/\/$/, '') + '/v1/public/invoices/' + invoice.publicToken,
          ccEmails: invoice.ccEmails, bccEmails: invoice.bccEmails,
          lateFeeAmount: invoice.lineItems?.find(item => item.type === 'late_fee')?.amount,
          branding: this.storefrontsService
            ? await this.storefrontsService.getBranding(invoice.merchantId, invoice.storefrontId)
            : undefined,
        }, 'invoice-reminder-' + invoice.id + '-' + key.replace(/:/g, '-'));
        // Update just the reminder marker, never overwrite a concurrent payment or fee.
        await this.invoiceRepository.createQueryBuilder().update(Invoice)
          .set({ reminderKeys: () => 'array_append("reminderKeys", :key)' })
          .where('id = :id', { id: invoice.id }).andWhere('NOT (:key = ANY("reminderKeys"))', { key }).execute();
      }
    }
  }

  async applyLateFee(id: string, now = new Date()): Promise<Invoice | null> {
    const updated = await this.dataSource.transaction(async manager => {
      const invoice = await manager.findOne(Invoice, { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!invoice || ![InvoiceStatus.OPEN, InvoiceStatus.OVERDUE].includes(invoice.status) || invoice.lateFeeAppliedAt || !invoice.lateFee) return null;
      const terms = invoice.lateFee;
      if (now.getTime() <= invoice.dueDate.getTime() + terms.graceDays * 86400000) return null;
      const amount = money(terms.type === 'fixed' ? terms.amount : Number(invoice.total) * terms.amount / 100);
      if (amount <= 0) return null;
      const item = manager.create(InvoiceLineItem, {
        invoiceId: id, type: 'late_fee', description: 'Late payment fee', quantity: '1.000',
        unitPrice: amount.toFixed(2), amount: amount.toFixed(2), productId: null,
      });
      await manager.save(item);
      invoice.total = money(Number(invoice.total) + amount).toFixed(2);
      invoice.lateFeeAppliedAt = now;
      invoice.status = InvoiceStatus.OVERDUE;
      await manager.save(invoice);
      invoice.lineItems = await manager.find(InvoiceLineItem, { where: { invoiceId: id } });
      return invoice;
    });
    if (updated) await this.dispatchInvoiceEvent('invoice.updated', updated);
    return updated;
  }

  private async resolveLineItems(
    merchantId: string,
    items: CreateInvoiceDto['lineItems'],
    currency: string,
  ): Promise<Array<{ description: string; quantity: number; unitPrice: number; productId?: string }>> {
    return Promise.all(
      items.map(async (item) => {
        const hasProductId = typeof item.productId === 'string' && item.productId.trim().length > 0;

        if (hasProductId) {
          const product = await this.productsService.validateAndGetProduct(
            merchantId,
            item.productId!,
            currency,
          );
          return {
            description: item.description ?? product.name,
            quantity: item.quantity,
            unitPrice: item.unitPrice ?? Number(product.unitAmount),
            productId: item.productId,
          };
        }

        if (!item.description || item.unitPrice === undefined) {
          throw new BadRequestException(
            'Line items must provide productId or both description and unitPrice',
          );
        }

        return {
          description: item.description,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
        };
      }),
    );
  }

  private async updateOverdueStatus(invoice: Invoice): Promise<Invoice> {
    if (invoice.status === InvoiceStatus.OPEN && invoice.dueDate < new Date()) {
      const result = await this.invoiceRepository.createQueryBuilder().update(Invoice)
        .set({ status: InvoiceStatus.OVERDUE }).where('id = :id', { id: invoice.id })
        .andWhere('status = :status', { status: InvoiceStatus.OPEN }).execute();
      if (result.affected) {
        invoice.status = InvoiceStatus.OVERDUE;
        await this.dispatchInvoiceEvent('invoice.overdue', invoice);
      } else {
        return (await this.invoiceRepository.findOne({ where: { id: invoice.id }, relations: { lineItems: true } }))!;
      }
      return invoice;
    }
    return invoice;
  }

  private assertDraft(invoice: Invoice): void {
    if (invoice.status !== InvoiceStatus.DRAFT) {
      throw new ConflictException('Only draft invoices can be edited');
    }
  }

  private async dispatchInvoiceEvent(event: string, invoice: Invoice): Promise<void> {
    try {
      const payload = serializeInvoice(invoice);
      await this.webhooksService.dispatchEventToMerchant(invoice.merchantId, event, payload);
    } catch {
      // Webhook delivery failures must not break the invoice state transition.
    }
  }

  private calculateTotals(
    items: Array<{ quantity: number; unitPrice: number }>,
    taxRate: number,
  ): Pick<Invoice, 'subtotal' | 'taxAmount' | 'total'> {
    const subtotal = money(
      items.reduce((sum, item) => sum + money(item.quantity * item.unitPrice), 0),
    );
    const taxAmount = money((subtotal * taxRate) / 100);
    return {
      subtotal: subtotal.toFixed(2),
      taxAmount: taxAmount.toFixed(2),
      total: money(subtotal + taxAmount).toFixed(2),
    };
  }

  private toLineItems(
    items: Array<{ description: string; quantity: number; unitPrice: number; productId?: string }>,
  ): InvoiceLineItem[] {
    return items.map((item) => ({
      description: item.description,
      quantity: item.quantity.toFixed(3),
      unitPrice: item.unitPrice.toFixed(2),
      amount: money(item.quantity * item.unitPrice).toFixed(2),
      productId: item.productId ?? null,
    }) as InvoiceLineItem);
  }

  private formatNumber(number: number): string {
    return `INV-${String(number).padStart(6, '0')}`;
  }

  /**
   * Assign the final invoice number based on merchant's sequencing settings.
   * This should be called when the invoice is finalized (sent).
   */
  private async assignFinalInvoiceNumber(merchantId: string, invoice: Invoice, sharedRunner?: QueryRunner): Promise<void> {
    const settings = await this.merchantSettingsRepository.findOne({
      where: { merchantId },
    });

    const resetSequence = settings?.resetSequence ?? 'never';
    const year = resetSequence === 'yearly' ? new Date().getFullYear() : null;

    const runner = sharedRunner ?? this.dataSource.createQueryRunner();
    if (!sharedRunner) { await runner.connect(); await runner.startTransaction(); }
    
    try {
      // Lock sequence row for this merchant and year combination
      const lockKey = year ? `${merchantId}-${year}` : merchantId;
      await runner.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockKey]);

      let sequence = await runner.manager.findOne(InvoiceSequence, {
        where: { merchantId, year },
      });

      if (!sequence) {
        sequence = runner.manager.create(InvoiceSequence, {
          merchantId,
          year,
          lastNumber: 0,
        });
      }

      // Draft numbers are already reserved under UQ_invoices_merchant_number.
      // Keep that reservation when sending; renumbering could collide with another draft.
      sequence.lastNumber = sharedRunner ? Math.max(sequence.lastNumber, invoice.number) : sequence.lastNumber + 1;
      await runner.manager.save(sequence);

      if (!sharedRunner) invoice.number = sequence.lastNumber;
      await runner.manager.save(invoice);

      if (!sharedRunner) await runner.commitTransaction();
    } catch (error) {
      if (!sharedRunner) await runner.rollbackTransaction();
      throw error;
    } finally {
      if (!sharedRunner) await runner.release();
    }
  }

  /**
   * Format the invoice number with prefix and padding according to merchant settings.
   */
  private async formatInvoiceNumber(merchantId: string, number: number): Promise<string> {
    const settings = await this.merchantSettingsRepository.findOne({
      where: { merchantId },
    });

    const prefix = settings?.invoicePrefix ?? 'INV';
    const padding = settings?.invoiceNumberPadding ?? 6;
    const paddedNumber = String(number).padStart(padding, '0');

    return `${prefix}-${paddedNumber}`;
  }
}
