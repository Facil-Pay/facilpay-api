import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequireScope } from '../api-keys/decorators/require-scope.decorator';
import { User } from '../users/user.entity';
import { UploadClientCertificateDto } from './dto/upload-client-certificate.dto';
import {
  WebhookClientCertificatesService,
  WebhookClientCertificateView,
} from './webhook-client-certificates.service';

const CERTIFICATE_EXAMPLE = {
  id: '5b1f7a52-3c3e-4d7e-9b57-3f8f2d3c9a10',
  endpointId: '123e4567-e89b-12d3-a456-426614174000',
  certificatePem:
    '-----BEGIN CERTIFICATE-----\nMIIDXzCCAkegAwIBAgIU...\n-----END CERTIFICATE-----\n',
  fingerprintSha256:
    'A9:55:02:A0:72:BF:0D:C4:F5:D8:0C:41:E4:80:2D:8F:36:77:92:E1:52:44:B8:38:5A:2C:86:E2:A4:75:A7:B5',
  subject: 'CN=merchant-client.example.com\nO=Example Ltd',
  issuer: 'CN=Example Issuing CA',
  serialNumber: '4482657FA5112D7D406B458E40A5BCFF234313EA',
  notBefore: '2026-12-21T00:00:00.000Z',
  notAfter: '2027-12-21T00:00:00.000Z',
  expiresInDays: 365,
  expiringSoon: false,
  expiryWarningSentAt: null,
  createdAt: '2026-12-21T10:00:00.000Z',
  updatedAt: '2026-12-21T10:00:00.000Z',
};

@ApiTags('webhooks')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('v1/webhooks/:id/client-certificate')
@ApiParam({ name: 'id', description: 'Webhook endpoint UUID', format: 'uuid' })
@ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
@ApiForbiddenResponse({
  description: 'Endpoint belongs to a different merchant.',
})
@ApiNotFoundResponse({
  description: 'Webhook endpoint (or its client certificate) not found.',
})
export class WebhookClientCertificatesController {
  constructor(
    private readonly certificatesService: WebhookClientCertificatesService,
  ) {}

  @Put()
  @RequireScope('webhooks:write')
  @ApiOperation({
    summary: 'Upload or replace the mTLS client certificate for an endpoint',
    description:
      'Deliveries to this endpoint present the certificate during the TLS handshake (mutual TLS). ' +
      'The endpoint must be an HTTP destination with an https:// URL. The private key is encrypted at rest and is never returned. ' +
      'Invalid PEM, a key that does not match the certificate, and expired certificates are rejected. ' +
      'The merchant is emailed 30 days before the certificate expires.',
  })
  @ApiBody({ type: UploadClientCertificateDto })
  @ApiOkResponse({
    description: 'Certificate stored.',
    schema: { example: CERTIFICATE_EXAMPLE },
  })
  @ApiBadRequestResponse({
    description:
      'Invalid PEM, mismatched key, expired certificate, or non-HTTPS endpoint.',
    schema: {
      example: {
        statusCode: 400,
        message: 'privateKey does not match the certificate',
        error: 'Bad Request',
      },
    },
  })
  @ApiServiceUnavailableResponse({
    description: 'Certificate encryption key is not configured.',
  })
  upload(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UploadClientCertificateDto,
    @CurrentUser() user: User,
  ): Promise<WebhookClientCertificateView> {
    return this.certificatesService.upload(id, user.id, dto);
  }

  @Get()
  @RequireScope('webhooks:read')
  @ApiOperation({
    summary: 'Get the mTLS client certificate for an endpoint',
    description:
      'Returns the certificate and its metadata. The private key is never returned.',
  })
  @ApiOkResponse({ schema: { example: CERTIFICATE_EXAMPLE } })
  get(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
  ): Promise<WebhookClientCertificateView> {
    return this.certificatesService.get(id, user.id);
  }

  @Delete()
  @RequireScope('webhooks:write')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove the mTLS client certificate from an endpoint',
    description: 'Later deliveries no longer present a client certificate.',
  })
  @ApiNoContentResponse({ description: 'Certificate removed.' })
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.certificatesService.remove(id, user.id);
  }
}
