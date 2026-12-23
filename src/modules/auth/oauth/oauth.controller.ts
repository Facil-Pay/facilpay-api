import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiCreatedResponse, ApiExtraModels, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { CurrentUser } from '../decorators/current-user.decorator';
import { AuthThrottle } from '../../throttler/throttler.decorator';
import { OAuthService } from './oauth.service';
import { OAuthDeviceService } from './oauth-device.service';
import {
  ApproveOAuthDto, DEVICE_CODE_GRANT_TYPE, DeviceApprovalDto, DeviceAuthorizationRequestDto, DeviceUserCodeQueryDto,
  OAuthAuthorizationDto, OAuthTokenDto, RegisterOAuthAppDto,
} from './oauth.dto';

@ApiTags('oauth')
@ApiExtraModels(DeviceAuthorizationRequestDto, DeviceApprovalDto)
@ApiUnauthorizedResponse({ description: 'Invalid merchant session, client credentials, code or refresh token' })
@Controller('v1/oauth')
export class OAuthController {
  constructor(private readonly oauth: OAuthService, private readonly device: OAuthDeviceService) {}

  @Post('apps')
  @UseGuards(JwtAuthGuard) @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Register a developer app; client secret is returned once' })
  @ApiCreatedResponse({ description: 'Registered client ID, one-time secret and app metadata' })
  register(@CurrentUser() user: { id: string }, @Body() dto: RegisterOAuthAppDto) { return this.oauth.register(user.id, dto); }

  @Get('consent')
  @UseGuards(JwtAuthGuard) @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Get validated app and scope data for a consent screen' })
  @ApiOkResponse({ description: 'Client name, exact redirect URI and requested scopes' })
  consent(@Query() dto: OAuthAuthorizationDto) { return this.oauth.consent(dto); }

  @Post('authorize') @HttpCode(200)
  @UseGuards(JwtAuthGuard) @ApiBearerAuth('bearer')
  @Header('Cache-Control', 'no-store') @Header('Pragma', 'no-cache')
  @ApiOperation({ summary: 'Approve or deny app access; returns a validated redirect URL' })
  @ApiOkResponse({ description: 'Redirect URL with single-use authorization code or access_denied, and state' })
  authorize(@CurrentUser() user: { id: string }, @Body() dto: ApproveOAuthDto) { return this.oauth.authorize(user.id, dto); }

  @Post('token') @HttpCode(200)
  @Header('Cache-Control', 'no-store') @Header('Pragma', 'no-cache')
  @ApiOperation({
    summary: 'Exchange a PKCE authorization code, rotate a refresh token, or poll a device code',
    description: 'Accepts JSON or application/x-www-form-urlencoded. Client ID and secret are required in the body, except for ' +
      `grant_type=${DEVICE_CODE_GRANT_TYPE}, where public clients send only client_id and device_code. ` +
      'Device polling returns 400 with error authorization_pending, slow_down (interval raised by 5 seconds), access_denied, expired_token or invalid_grant (RFC 8628 §3.5).',
  })
  @ApiOkResponse({ description: 'Scoped access token (1 hour) and rotating refresh token (30 days)' })
  @ApiBadRequestResponse({
    description: 'OAuth error, e.g. a device code still awaiting approval',
    schema: { example: { error: 'authorization_pending', error_description: 'The merchant has not approved the request yet' } },
  })
  token(@Body() dto: OAuthTokenDto) {
    return dto.grant_type === DEVICE_CODE_GRANT_TYPE ? this.device.exchange(dto) : this.oauth.exchange(dto);
  }

  @Post('device/code') @HttpCode(200)
  @Header('Cache-Control', 'no-store') @Header('Pragma', 'no-cache')
  @ApiOperation({
    summary: 'Start the OAuth device authorization flow (RFC 8628)',
    description: 'For CLIs and POS terminals that cannot handle browser redirects. Accepts JSON or application/x-www-form-urlencoded. ' +
      'Show user_code and verification_uri to the user, then poll POST /v1/oauth/token every `interval` seconds. Codes expire after 10 minutes and are single-use.',
  })
  @ApiOkResponse({
    description: 'Device authorization response',
    schema: {
      example: {
        device_code: 'fp_oauth_device_GmRhmhcxhwAzkoEqiMEg_DnyEysNkuNhszIySk9eS',
        user_code: 'WDJB-MJHT',
        verification_uri: 'https://dashboard.facilpay.com/device',
        verification_uri_complete: 'https://dashboard.facilpay.com/device?user_code=WDJB-MJHT',
        expires_in: 600,
        interval: 5,
      },
    },
  })
  @ApiBadRequestResponse({ description: 'invalid_scope: a requested scope is not registered for the app' })
  deviceCode(@Body() dto: DeviceAuthorizationRequestDto) { return this.device.requestCode(dto); }

  @Get('device') @AuthThrottle()
  @UseGuards(JwtAuthGuard) @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Look up a pending device request for the approval page (app name and scopes)' })
  @ApiOkResponse({
    description: 'App and scopes the device is requesting',
    schema: {
      example: {
        client_id: '3f1c2a8e-6b3d-4f7a-9d21-5c8e7b6a4d10',
        name: 'FacilPay CLI',
        scopes: ['customers:read', 'events:read'],
        user_code: 'WDJB-MJHT',
        expires_at: '2026-12-22T10:10:00.000Z',
      },
    },
  })
  @ApiNotFoundResponse({ description: 'User code is invalid, expired or already used' })
  deviceDetails(@Query() dto: DeviceUserCodeQueryDto) { return this.device.describe(dto.user_code); }

  @Post('device/approve') @HttpCode(200) @AuthThrottle()
  @UseGuards(JwtAuthGuard) @ApiBearerAuth('bearer')
  @Header('Cache-Control', 'no-store') @Header('Pragma', 'no-cache')
  @ApiOperation({ summary: 'Approve or deny a device request by its user code (single-use)' })
  @ApiOkResponse({
    description: 'Decision recorded; the device receives tokens or access_denied on its next poll',
    schema: { example: { status: 'approved', client_id: '3f1c2a8e-6b3d-4f7a-9d21-5c8e7b6a4d10', name: 'FacilPay CLI', scopes: ['customers:read'] } },
  })
  @ApiNotFoundResponse({ description: 'User code is invalid, expired or already used' })
  deviceApprove(@CurrentUser() user: { id: string }, @Body() dto: DeviceApprovalDto) { return this.device.decide(user.id, dto); }

  @Get('connections')
  @UseGuards(JwtAuthGuard) @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'List connected apps for the current merchant' })
  @ApiOkResponse({ description: 'Active grants with app names, scopes and connection IDs' })
  connections(@CurrentUser() user: { id: string }) { return this.oauth.connections(user.id); }

  @Delete('connections/:id') @HttpCode(204)
  @UseGuards(JwtAuthGuard) @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Revoke a connected app and immediately invalidate its tokens' })
  @ApiNoContentResponse({ description: 'Grant revoked; its codes, access and refresh tokens are invalid' })
  revoke(@CurrentUser() user: { id: string }, @Param('id', ParseUUIDPipe) id: string) { return this.oauth.revoke(user.id, id); }
}
