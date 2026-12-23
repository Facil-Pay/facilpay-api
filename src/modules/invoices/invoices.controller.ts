import { InvoiceAccessGuard } from './invoice-access.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Permissions } from '../auth/decorators/permissions.decorator';
import {
  Body,
  Query,
  UploadedFile,
  UseInterceptors,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_ATTACHMENT_SIZE } from './attachment-content';
import { InvoiceListDto } from './dto/invoice.dto';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags, ApiOperation, ApiConflictResponse, ApiForbiddenResponse, ApiHeader } from '@nestjs/swagger';
import { InvoicesService } from './invoices.service';
import { CreateInvoiceDto, UpdateInvoiceDto } from './dto/invoice.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { entityFields, SparseFields } from '../../common/decorators/sparse-fields.decorator';
import { InvoiceLineItem } from './invoice-line-item.entity';
import { Invoice } from './invoice.entity';

const INVOICE_FIELDS = [
  ...entityFields(Invoice),
  'customFields.label',
  'customFields.value',
  'earlyPaymentDiscount.*',
  'lateFee.*',
  'lineItems',
  ...entityFields(InvoiceLineItem, 'lineItems.'),
];

@ApiTags('invoices')
@ApiHeader({ name: 'X-Merchant-Id', required: false, description: 'Merchant owner UUID for an authorized team member' })
@ApiBearerAuth('bearer')
@Controller('v1/invoices')
@UseGuards(JwtAuthGuard, InvoiceAccessGuard)
export class InvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  @Post()
  create(@Body() dto: CreateInvoiceDto, @Req() req: any) {
    return this.invoicesService.create(req.invoiceMerchantId, dto, req.user.id);
  }

  @Get()
  @SparseFields(...INVOICE_FIELDS)
  findAll(@Req() req: any) {
    return this.invoicesService.findAll(req.invoiceMerchantId);
  }

  @Get(':id')
  @SparseFields(...INVOICE_FIELDS)
  findOne(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.findOne(req.invoiceMerchantId, id);
  }

  @Get(':id/pdf')
  @ApiOperation({ summary: 'Download invoice PDF using customer or merchant locale' })
  streamPdf(@Param('id') id: string, @Req() req: any, @Res() response: Response) {
    return this.invoicesService.streamPdf(req.invoiceMerchantId, id, response);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateInvoiceDto, @Req() req: any) {
    return this.invoicesService.update(req.invoiceMerchantId, id, dto, req.user.id);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.remove(req.invoiceMerchantId, id);
  }

  @Post(':id/approve')
  @UseGuards(PermissionsGuard)
  @Permissions('invoices:approve')
  @ApiOperation({ summary: 'Approve a pending invoice; requires invoices:approve' })
  @ApiForbiddenResponse({ description: 'Missing permission or self approval' })
  @ApiConflictResponse({ description: 'Invoice is not pending approval' })
  approve(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.review(req.invoiceMerchantId, id, req.user.id, true);
  }

  @Post(':id/reject')
  @UseGuards(PermissionsGuard)
  @Permissions('invoices:approve')
  @ApiOperation({ summary: 'Reject a pending invoice and return it to draft' })
  @ApiConflictResponse({ description: 'Invoice is not pending approval' })
  reject(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.review(req.invoiceMerchantId, id, req.user.id, false);
  }

  @Post(':id/submit-approval')
  @ApiOperation({ summary: 'Submit a draft invoice for approval' })
  submitApproval(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.submitApproval(req.invoiceMerchantId, id);
  }

  @Post(':id/send')
  @ApiOperation({ summary: 'Send an invoice after any required approval' })
  @ApiConflictResponse({ description: 'Invoice requires approval or has already been sent' })
  send(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.send(req.invoiceMerchantId, id);
  }

  @Post(':id/void')
  void(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.void(req.invoiceMerchantId, id);
  }

  @Post(':id/mark-uncollectible')
  markUncollectible(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.markUncollectible(req.invoiceMerchantId, id);
  }

  @Post(':id/duplicate')
  duplicate(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.duplicate(req.invoiceMerchantId, id, req.user.id);
  }
}