import { Body, Controller, Get, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { InvoicesService } from './invoices.service';
import { PayInvoiceDto } from './dto/invoice.dto';

@ApiTags('public-invoices')
@Controller('v1/public/invoices')
@Public()
export class PublicInvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  @Get(':token')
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
      dueDate: invoice.dueDate,
      status: invoice.status,
      lineItems: invoice.lineItems,
    };
  }

  @Get(':token/attachments/:attachmentId')
  @ApiOperation({ summary: 'Download an attachment using the public invoice token' })
  download(@Param('token') token: string, @Param('attachmentId') id: string, @Res() response: Response) {
    return this.invoicesService.downloadAttachment(token, id, response);
  }

  @Post(':token/pay')
  pay(@Param('token') token: string, @Body() dto: PayInvoiceDto) {
    return this.invoicesService.pay(token, dto.payerEmail);
  }
}