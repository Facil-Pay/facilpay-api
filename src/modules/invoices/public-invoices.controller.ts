import { invoicePrice } from './invoice-terms';
import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiOkResponse } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { InvoicesService } from './invoices.service';
import { PayInvoiceDto } from './dto/invoice.dto';

@ApiTags('public-invoices')
@Controller('v1/public/invoices')
@Public()
export class PublicInvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  @Get(':token')
  @ApiOperation({ summary: 'Read a sent invoice and its current amount due' })
  @ApiOkResponse({ description: 'Invoice total, amountDue, discountAmount and exclusive discountDeadline. Copy recipients are never public.', schema: {
    type: 'object', properties: {
      total: { type: 'string', example: '100.00' }, amountDue: { type: 'string', example: '98.00' },
      discountAmount: { type: 'string', example: '2.00' }, discountDeadline: { type: 'string', format: 'date-time', nullable: true },
    },
  } })
  async findPublic(@Param('token') token: string) {
    const invoice = await this.invoicesService.findPublic(token);
    return {
      poNumber: invoice.poNumber,
      customFields: invoice.customFields,
      attachments: (await this.invoicesService.listAttachments(invoice.id)).map(a => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, size: a.size, url: `/v1/public/invoices/${token}/attachments/${a.id}` })),
      number: invoice.number,
      customerName: invoice.customerName,
      currency: invoice.currency,
      subtotal: invoice.subtotal,
      taxRate: invoice.taxRate,
      taxAmount: invoice.taxAmount,
      total: invoice.total,
      ...invoicePrice(invoice),
      earlyPaymentDiscount: invoice.earlyPaymentDiscount,
      dueDate: invoice.dueDate,
      status: invoice.status,
      lineItems: invoice.lineItems.map(item => ({ description: item.description, quantity: item.quantity,
        unitPrice: item.unitPrice, amount: item.amount, type: item.type })),
    };
  }

  @Get(':token/attachments/:attachmentId')
  @ApiOperation({ summary: 'Download an attachment using the public invoice token' })
  download(@Param('token') token: string, @Param('attachmentId') id: string, @Res() response: Response) {
    return this.invoicesService.downloadAttachment(token, id, response);
  }

  @Post(':token/pay')
  @ApiOperation({ summary: 'Create a payment for the current invoice balance; discounts are rechecked on receipt' })
  pay(@Param('token') token: string, @Body() dto: PayInvoiceDto) {
    return this.invoicesService.pay(token, dto.payerEmail);
  }
}