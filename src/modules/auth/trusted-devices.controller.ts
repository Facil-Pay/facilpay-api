import { Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Req, Res, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { CurrentUser } from './decorators/current-user.decorator';
import { TRUSTED_DEVICE_COOKIE, TrustedDevicesService, readCookie } from './trusted-devices.service';

@ApiTags('auth')
@ApiBearerAuth('bearer')
@ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
@UseGuards(JwtAuthGuard)
@Controller('v1/auth/trusted-devices')
export class TrustedDevicesController {
  constructor(private readonly trustedDevices: TrustedDevicesService) {}

  @Get()
  @ApiOperation({
    summary: 'List trusted devices',
    description:
      'Devices that currently skip 2FA for the signed-in user. Devices invalidated by a password change, 2FA reset or expiry are removed and not listed. ' +
      '`current` is true for the device that sent the request.',
  })
  @ApiOkResponse({
    description: 'Trusted devices, newest first.',
    schema: {
      example: [
        {
          id: '5b0a3c1e-2f4d-4e8a-9b7c-1d2e3f4a5b6c',
          label: 'Chrome on macOS',
          ipAddress: '203.0.113.7',
          createdAt: '2026-12-01T09:00:00.000Z',
          lastUsedAt: '2026-12-21T08:30:00.000Z',
          expiresAt: '2026-12-31T09:00:00.000Z',
          current: true,
        },
      ],
    },
  })
  list(@CurrentUser() user: { id: string }, @Req() req: Request) {
    return this.trustedDevices.list(user.id, readCookie(req.headers.cookie, TRUSTED_DEVICE_COOKIE));
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke all trusted devices', description: 'Every device prompts for 2FA again on its next login.' })
  @ApiNoContentResponse({ description: 'All trusted devices revoked; the trust cookie is cleared on this device.' })
  async revokeAll(@CurrentUser() user: { id: string }, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.trustedDevices.revokeAll(user.id);
    res.clearCookie(TRUSTED_DEVICE_COOKIE, this.trustedDevices.cookieOptions());
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke a trusted device', description: 'That device prompts for 2FA again on its next login.' })
  @ApiParam({ name: 'id', description: 'Trusted device UUID' })
  @ApiNoContentResponse({ description: 'Device revoked; if it is this device, the trust cookie is cleared.' })
  @ApiNotFoundResponse({ description: 'No trusted device with this ID for the signed-in user.' })
  async revoke(
    @CurrentUser() user: { id: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const { current } = await this.trustedDevices.revoke(user.id, id, readCookie(req.headers.cookie, TRUSTED_DEVICE_COOKIE));
    if (current) res.clearCookie(TRUSTED_DEVICE_COOKIE, this.trustedDevices.cookieOptions());
  }
}
