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
import { ApiBearerAuth, ApiTags, ApiBody, ApiConsumes, ApiOperation } from '@nestjs/swagger';
import { InvoicesService } from './invoices.service';
import { CreateInvoiceDto, UpdateInvoiceDto } from './dto/invoice.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

@ApiTags('invoices')
@ApiBearerAuth('bearer')
@Controller('v1/invoices')
@UseGuards(JwtAuthGuard)
export class InvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  @Post()
  create(@Body() dto: CreateInvoiceDto, @Req() req: any) {
    return this.invoicesService.create(req.user.id, dto);
  }

  @Get()
  findAll(@Req() req: any, @Query() filters: InvoiceListDto) {
    return this.invoicesService.findAll(req.user.id, filters);
  }

  @Post(':id/attachments')
  @ApiOperation({ summary: 'Attach a PDF, PNG or JPEG to a draft invoice (5 MiB/file, 10 MiB total)' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_ATTACHMENT_SIZE, files: 1 } }))
  addAttachment(@Param('id') id: string, @Req() req: any, @UploadedFile() file: { buffer: Buffer; originalname: string }) {
    return this.invoicesService.addAttachment(req.user.id, id, file);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.findOne(req.user.id, id);
  }

  @Get(':id/pdf')
  @ApiOperation({ summary: 'Download invoice PDF using customer or merchant locale' })
  streamPdf(@Param('id') id: string, @Req() req: any, @Res() response: Response) {
    return this.invoicesService.streamPdf(req.user.id, id, response);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateInvoiceDto, @Req() req: any) {
    return this.invoicesService.update(req.user.id, id, dto);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.remove(req.user.id, id);
  }

  @Post(':id/send')
  send(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.send(req.user.id, id);
  }

  @Post(':id/void')
  void(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.void(req.user.id, id);
  }

  @Post(':id/mark-uncollectible')
  markUncollectible(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.markUncollectible(req.user.id, id);
  }

  @Post(':id/duplicate')
  duplicate(@Param('id') id: string, @Req() req: any) {
    return this.invoicesService.duplicate(req.user.id, id);
  }
}