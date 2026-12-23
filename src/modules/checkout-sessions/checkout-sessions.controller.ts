import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  ParseUUIDPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiNotFoundResponse,
  ApiGoneResponse,
  ApiUnauthorizedResponse,
  ApiBadRequestResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { CheckoutSessionsService } from './checkout-sessions.service';
import {
  AddCheckoutLineItemDto,
  ApplyCheckoutCouponDto,
  CompleteCheckoutSessionDto,
  CreateCheckoutSessionDto,
  UpdateLineItemQuantityDto,
} from './dto/create-checkout-session.dto';
import { CheckoutSession } from './entities/checkout-session.entity';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/user.entity';

@ApiTags('checkout-sessions')
@Controller('v1/checkout/sessions')
export class CheckoutSessionsController {
  constructor(private readonly service: CheckoutSessionsService) {}

  @Post()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Create a new checkout session',
    description:
      'Creates a one-time checkout session with line items. Returns a publicId for the payer URL. ' +
      'Optionally configure consent collection (e.g. `consentCollection: { termsOfService: "required" }`) ' +
      'together with a `termsUrl`; when required, completion is rejected with 422 until the payer accepts the terms.',
  })
  @ApiOkResponse({
    description: 'Checkout session created',
    schema: {
      example: {
        id: '123e4567-e89b-12d3-a456-426614174000',
        publicId: 'abc123def456',
        merchantId: 'abc123-merchant-uuid',
        lineItems: [{ name: 'Product 1', quantity: 2, unitAmount: 1000 }],
        crossSellProductIds: ['123e4567-e89b-12d3-a456-426614174001'],
        locale: 'auto',
        currency: 'USD',
        total: 2000,
        successUrl: 'https://example.com/success',
        cancelUrl: 'https://example.com/cancel',
        expiresAt: '2026-01-26T12:00:00.000Z',
        status: 'OPEN',
        consentCollection: { termsOfService: 'required' },
        termsUrl: 'https://example.com/terms',
        termsAcceptedAt: null,
        termsAcceptedIp: null,
        createdAt: '2026-01-26T10:30:00.000Z',
      },
    },
  })
  @ApiBadRequestResponse({ description: 'Validation failed or invalid line items' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT' })
  async create(
    @Body() dto: CreateCheckoutSessionDto,
    @CurrentUser() user: User,
  ): Promise<CheckoutSession> {
    return this.service.create(user.id, dto);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Get checkout session by ID',
    description: 'Returns a checkout session by its internal ID. Only returns sessions owned by the authenticated merchant.',
  })
  @ApiOkResponse({ description: 'Checkout session details' })
  @ApiNotFoundResponse({ description: 'Session not found' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
  ): Promise<CheckoutSession> {
    return this.service.findById(id, user.id);
  }

  @Post(':id/expire')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('bearer')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Expire a checkout session',
    description: 'Manually expires an OPEN checkout session.',
  })
  @ApiOkResponse({ description: 'Session expired successfully' })
  @ApiBadRequestResponse({ description: 'Session is not open or already expired' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT' })
  async expire(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
  ): Promise<CheckoutSession> {
    return this.service.expire(id, user.id);
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'List checkout sessions',
    description: 'Returns all checkout sessions for the authenticated merchant.',
  })
  @ApiOkResponse({ description: 'List of checkout sessions' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT' })
  async findAll(
    @Query('limit') limit?: number,
    @Query('offset') offset?: number,
    @CurrentUser() user?: User,
  ): Promise<{ sessions: CheckoutSession[]; total: number }> {
    return this.service.findAll(user.id, {
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }
}

// Public controller for payer-facing endpoints
@ApiTags('checkout-sessions (public)')
@Controller('v1/checkout/sessions')
export class CheckoutSessionsPublicController {
  constructor(private readonly service: CheckoutSessionsService) {}

  @Get(':publicId/public')
  @ApiOperation({
    summary: 'Get public checkout session',
    description:
      'Returns public checkout session info for payers. No authentication required. ' +
      'Includes consent configuration (`consentCollection`, `termsUrl`) and recorded consent data when present.',
  })
  @ApiOkResponse({
    description: 'Public checkout session details',
    schema: {
      example: {
        merchantDisplayName: 'My Store',
        merchantLogo: 'https://storage.example.com/logo.png',
        primaryColor: '#1a1a2e',
        supportEmail: 'support@example.com',
        supportUrl: 'https://example.com/support',
        lineItems: [
          {
            id: '123e4567-e89b-12d3-a456-426614174002',
            name: 'Product 1',
            quantity: 2,
            unitAmount: 1000,
            adjustableQuantity: { enabled: true, min: 1, max: 10 },
          },
        ],
        crossSellProducts: [
          {
            id: '123e4567-e89b-12d3-a456-426614174001',
            name: 'Related Product',
            unitAmount: 1500,
            unitAmountFormatted: 'USD 15.00',
            currency: 'USD',
          },
        ],
        locale: 'en',
        uiStrings: {
          payNow: 'Pay now',
          total: 'Total',
          applyCoupon: 'Apply coupon',
        },
        subtotalFormatted: 'USD 20.00',
        discountFormatted: 'USD 2.00',
        couponCode: 'SPRING10',
        totalFormatted: 'USD 18.00',
        status: 'OPEN',
        isExpired: false,
        successUrl: 'https://example.com/success',
        cancelUrl: 'https://example.com/cancel',
        consentCollection: { termsOfService: 'required' },
        termsUrl: 'https://example.com/terms',
        termsAcceptedAt: null,
        termsAcceptedIp: null,
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Session not found' })
  @ApiGoneResponse({ description: 'Session has expired' })
  async getPublic(
    @Param('publicId') publicId: string,
  ): Promise<object> {
    const { session, branding, crossSellProducts, locale, uiStrings } =
      await this.service.getPublicSession(publicId);

    const isExpired = session.status === 'EXPIRED' || 
                      (session.status === 'OPEN' && new Date() > session.expiresAt);

    return {
      merchantDisplayName: branding.displayName,
      merchantLogo: branding.logo,
      primaryColor: branding.primaryColor,
      supportEmail: branding.supportEmail,
      supportUrl: branding.supportUrl,
      lineItems: session.lineItems,
      crossSellProducts,
      locale,
      uiStrings,
      ...this.formatAmounts(session),
      status: session.status,
      isExpired,
      successUrl: session.successUrl,
      cancelUrl: session.cancelUrl,
      consentCollection: session.consentCollection ?? null,
      termsUrl: session.termsUrl ?? null,
      termsAcceptedAt: session.termsAcceptedAt ?? null,
      termsAcceptedIp: session.termsAcceptedIp ?? null,
    };
  }

  @Post(':publicId/coupon')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Apply a coupon to a checkout session',
    description:
      'Validates the coupon against the session currency and amount and recomputes the total. The redemption is only counted when the session completes. No authentication required.',
  })
  @ApiOkResponse({ description: 'Coupon applied; returns recomputed amounts.' })
  @ApiBadRequestResponse({ description: 'Session is not open' })
  @ApiNotFoundResponse({ description: 'Session not found' })
  @ApiGoneResponse({ description: 'Session has expired' })
  @ApiUnprocessableEntityResponse({ description: 'Coupon is invalid, expired, exhausted or does not apply' })
  async applyCoupon(
    @Param('publicId') publicId: string,
    @Body() dto: ApplyCheckoutCouponDto,
  ): Promise<object> {
    const session = await this.service.applyCoupon(publicId, dto.couponCode);
    return this.formatAmounts(session);
  }

  @Delete(':publicId/coupon')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Remove the coupon from a checkout session',
    description: 'Restores the undiscounted total. No authentication required.',
  })
  @ApiOkResponse({ description: 'Coupon removed; returns recomputed amounts.' })
  @ApiBadRequestResponse({ description: 'Session is not open' })
  @ApiNotFoundResponse({ description: 'Session not found' })
  @ApiGoneResponse({ description: 'Session has expired' })
  async removeCoupon(@Param('publicId') publicId: string): Promise<object> {
    const session = await this.service.removeCoupon(publicId);
    return this.formatAmounts(session);
  }

  @Post(':publicId/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Complete a checkout session',
    description:
      'Completes an OPEN checkout session. When the session requires terms-of-service consent, ' +
      'the payer must accept the terms; the consent timestamp and IP are stored on the session. ' +
      'No authentication required.',
  })
  @ApiOkResponse({ description: 'Checkout session completed' })
  @ApiBadRequestResponse({ description: 'Session is not open' })
  @ApiNotFoundResponse({ description: 'Session not found' })
  @ApiGoneResponse({ description: 'Session has expired' })
  @ApiUnprocessableEntityResponse({
    description: 'Required terms-of-service consent was not given',
  })
  async complete(
    @Param('publicId') publicId: string,
    @Body() dto: CompleteCheckoutSessionDto,
  ): Promise<object> {
    const session = await this.service.complete(publicId, dto);
    return {
      status: session.status,
      ...this.formatAmounts(session),
      consentCollection: session.consentCollection ?? null,
      termsUrl: session.termsUrl ?? null,
      termsAcceptedAt: session.termsAcceptedAt ?? null,
      termsAcceptedIp: session.termsAcceptedIp ?? null,
    };
  }

  private formatAmounts(session: CheckoutSession) {
    const format = (minor: number) => `${session.currency} ${(Number(minor) / 100).toFixed(2)}`;
    return {
      subtotalFormatted: format(session.subtotal ?? session.total),
      discountFormatted: format(session.discountAmount ?? 0),
      couponCode: session.couponCode ?? null,
      totalFormatted: format(session.total),
    };
  }
}