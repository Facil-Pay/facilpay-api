import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  UseGuards,
  Request,
  Headers,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiUnauthorizedResponse,
  ApiParam,
  ApiResponse,
  ApiQuery,
  ApiHeader,
} from '@nestjs/swagger';
import { PaymentLinksService } from './payment-links.service';
import {
  IdempotencyInterceptor,
  IDEMPOTENT_REPLAYED_SWAGGER_HEADER,
} from '../payments/idempotency.interceptor';
import {
  CreatePaymentLinkDto,
  DuplicatePaymentLinkDto,
} from './dto/create-payment-link.dto';
import { UpdatePaymentLinkDto } from './dto/update-payment-link.dto';
import { RedeemPaymentLinkDto } from './dto/redeem-payment-link.dto';
import { BulkDeactivatePaymentLinksDto } from './dto/bulk-deactivate-payment-links.dto';
import { GetAnalyticsDto, AnalyticsResponseDto } from './dto/get-analytics.dto';
import { PaymentLink } from './payment-link.entity';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Public } from '../auth/decorators/public.decorator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import {
  DEFAULT_LOCALE,
  resolveLocaleFromAcceptLanguage,
} from '../notifications/i18n/locale';
import { HttpCache } from '../../common/decorators/http-cache.decorator';

@ApiTags('payment-links')
@Controller('v1/payment-links')
@UseGuards(JwtAuthGuard)
export class PaymentLinksController {
  constructor(private readonly service: PaymentLinksService) { }

  @Post()
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Create a payment link',
    description: 'Generates a shareable payment link with a unique token. Optionally set maxCompletions to deactivate the link after that many successful payments. Set `locale` to localise the hosted checkout page; `auto` resolves the locale from the buyer Accept-Language header and unsupported locales fall back to English.',
  })
  @ApiCreatedResponse({ description: 'Payment link created.', type: PaymentLink })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  create(@Body() dto: CreatePaymentLinkDto, @Request() req: any) {
    return this.service.create(dto, req.user.id);
  }

  @Post('bulk-deactivate')
  @ApiBearerAuth('bearer')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Deactivate multiple payment links',
    description: 'Deactivates up to 100 payment links in one call and returns a per-id result. Ids that do not exist or belong to another merchant are skipped.',
  })
  @ApiOkResponse({ description: 'Per-id deactivation results.' })
  @ApiResponse({ status: 400, description: 'ids missing, not UUIDs, or more than 100 supplied.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  bulkDeactivate(@Body() dto: BulkDeactivatePaymentLinksDto, @Request() req: any) {
    return this.service.bulkDeactivate(dto.ids, req.user.id);
  }

  @Post(':id/duplicate')
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Duplicate a payment link',
    description: 'Creates a new payment link with a fresh token and resets its slug and counters. Configuration can be overridden in the request body.',
  })
  @ApiParam({ name: 'id', description: 'Payment link UUID' })
  @ApiCreatedResponse({ description: 'Payment link duplicated.', type: PaymentLink })
  @ApiNotFoundResponse({ description: 'Link not found.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  duplicate(
    @Param('id') id: string,
    @Body() dto: DuplicatePaymentLinkDto,
    @Request() req: any,
  ) {
    return this.service.duplicate(id, req.user.id, dto);
  }

  @Get()
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'List payment links for the authenticated merchant',
    description: 'Returns a paginated list of payment links belonging to the merchant.',
  })
  @ApiOkResponse({ description: 'Paginated list of payment links.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  @ApiQuery({ name: 'page', required: false, example: 1, description: 'Page number' })
  @ApiQuery({ name: 'limit', required: false, example: 20, description: 'Items per page (max 100)' })
  @ApiQuery({ name: 'sortBy', required: false, example: 'createdAt', description: 'Sort field (createdAt, amount, views, completions, updatedAt)' })
  @ApiQuery({ name: 'order', required: false, enum: ['ASC', 'DESC'], description: 'Sort order' })
  findAll(@Query() pagination: PaginationDto, @Request() req: any) {
    return this.service.findAllByMerchant(req.user.id, pagination);
  }

  @Public()
  @Post(':tokenOrSlug/redeem')
  @UseInterceptors(IdempotencyInterceptor)
  @ApiHeader({
    name: 'Idempotency-Key',
    description:
      'Optional unique key so a retried redemption returns the stored result instead of redeeming again. Keys are valid for 24 hours; reusing one with a different body returns 422.',
    required: false,
  })
  @ApiOperation({
    summary: 'Redeem a payment link',
    description: 'Validates the link and, for flexible-amount links, requires a payer-supplied amount. Links at their completion limit are deactivated. The response includes `payerLocale`, resolved from the Accept-Language header, to pass on when creating the payment so payer emails are localised. UTM/referral query parameters are recorded against the completion for source attribution.',
  })
  @ApiParam({ name: 'tokenOrSlug', description: '16-byte hex token or custom slug from the payment link URL' })
  @ApiQuery({ name: 'utm_source', required: false, description: 'Traffic source (trimmed, max 255 chars)' })
  @ApiQuery({ name: 'utm_medium', required: false, description: 'Traffic medium (trimmed, max 255 chars)' })
  @ApiQuery({ name: 'utm_campaign', required: false, description: 'Traffic campaign (trimmed, max 255 chars)' })
  @ApiQuery({ name: 'ref', required: false, description: 'Referral identifier (trimmed, max 255 chars)' })
  @ApiOkResponse({
    description: 'Payment link ready for checkout.',
    headers: IDEMPOTENT_REPLAYED_SWAGGER_HEADER,
  })
  @ApiResponse({ status: 400, description: 'payerAmount missing, below minAmount, or missing required payer fields.' })
  @ApiNotFoundResponse({ description: 'Link not found.' })
  @ApiResponse({ status: 410, description: 'Link expired or deactivated.' })
  async redeemLink(
    @Param('tokenOrSlug') tokenOrSlug: string,
    @Body() dto: RedeemPaymentLinkDto,
    @Headers('accept-language') acceptLanguage?: string,
    @Query('utm_source') utmSource?: string,
    @Query('utm_medium') utmMedium?: string,
    @Query('utm_campaign') utmCampaign?: string,
    @Query('ref') ref?: string,
  ) {
    const link = await this.service.redeemLink(tokenOrSlug, dto, {
      utmSource,
      utmMedium,
      utmCampaign,
      ref,
    });
    return {
      ...link,
      payerLocale: resolveLocaleFromAcceptLanguage(acceptLanguage) ?? DEFAULT_LOCALE,
    };
  }

  @Public()
  @Get(':tokenOrSlug')
  @HttpCache(30, 'payment-links')
  @ApiOperation({
    summary: 'Retrieve a payment link by token or slug',
    description: 'Public endpoint — no authentication required. Increments view count on each call. Accepts token or slug. UTM/referral query parameters are recorded against the view for source attribution.',
  })
  @ApiParam({ name: 'tokenOrSlug', description: '16-byte hex token or custom slug from the payment link URL' })
  @ApiQuery({ name: 'utm_source', required: false, description: 'Traffic source (trimmed, max 255 chars)' })
  @ApiQuery({ name: 'utm_medium', required: false, description: 'Traffic medium (trimmed, max 255 chars)' })
  @ApiQuery({ name: 'utm_campaign', required: false, description: 'Traffic campaign (trimmed, max 255 chars)' })
  @ApiQuery({ name: 'ref', required: false, description: 'Referral identifier (trimmed, max 255 chars)' })
  @ApiOkResponse({ description: 'Payment link details.' })
  @ApiNotFoundResponse({ description: 'Link not found.' })
  @ApiResponse({ status: 410, description: 'Link expired or deactivated.' })
  findByToken(
    @Param('tokenOrSlug') tokenOrSlug: string,
    @Query('utm_source') utmSource?: string,
    @Query('utm_medium') utmMedium?: string,
    @Query('utm_campaign') utmCampaign?: string,
    @Query('ref') ref?: string,
  ) {
    return this.service.findByTokenOrSlug(tokenOrSlug, {
      utmSource,
      utmMedium,
      utmCampaign,
      ref,
    });
  }

  @Patch(':id')
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Update a payment link',
    description: 'Updates editable fields (amount, currency, description, expiresAt, isActive, locale) of an existing payment link. Expired links cannot be reactivated.',
  })
  @ApiParam({ name: 'id', description: 'Payment link UUID' })
  @ApiOkResponse({ description: 'Payment link updated.', type: PaymentLink })
  @ApiNotFoundResponse({ description: 'Link not found.' })
  @ApiResponse({ status: 410, description: 'An expired payment link cannot be reactivated.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  update(
    @Param('id') id: string,
    @Body() dto: UpdatePaymentLinkDto,
    @Request() req: any,
  ) {
    return this.service.update(id, req.user.id, dto);
  }

  @Delete(':id')
  @ApiBearerAuth('bearer')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Deactivate a payment link',
    description: 'Sets isActive to false. The link will return 410 Gone after deactivation.',
  })
  @ApiParam({ name: 'id', description: 'Payment link UUID' })
  @ApiNoContentResponse({ description: 'Link deactivated.' })
  @ApiNotFoundResponse({ description: 'Link not found.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  deactivate(@Param('id') id: string, @Request() req: any) {
    return this.service.deactivate(id, req.user.id);
  }

  @Get(':id/analytics')
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Get payment link analytics',
    description: 'Returns detailed analytics for a payment link including views, redemptions, completions over time, and a `bySource` breakdown with views, completions and revenue per UTM/referral source. Traffic without UTM data is grouped under `direct`.',
  })
  @ApiParam({ name: 'id', description: 'Payment link UUID' })
  @ApiOkResponse({
    description: 'Analytics data, including `bySource`: an array of `{ source, views, completions, revenue }` grouped by `utm_source` (or `direct` when absent).',
    type: AnalyticsResponseDto,
  })
  @ApiNotFoundResponse({ description: 'Link not found.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  @ApiQuery({ name: 'from', required: false, description: 'Start date (ISO 8601)' })
  @ApiQuery({ name: 'to', required: false, description: 'End date (ISO 8601)' })
  @ApiQuery({ name: 'interval', required: false, enum: ['day', 'week'], description: 'Time interval for bucketing' })
  getAnalytics(
    @Param('id') id: string,
    @Query() dto: GetAnalyticsDto,
    @Request() req: any,
  ) {
    return this.service.getAnalytics(id, req.user.id, dto);
  }
}
