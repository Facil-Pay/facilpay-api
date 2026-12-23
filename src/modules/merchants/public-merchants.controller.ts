import { Controller, Get, Header, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiParam, ApiProduces, ApiQuery, ApiTags } from '@nestjs/swagger';
import { MerchantStellarTomlService } from './merchant-stellar-toml.service';

@ApiTags('merchants')
@Controller('v1/public/merchants')
export class PublicMerchantsController {
  constructor(private readonly stellarToml: MerchantStellarTomlService) {}

  @Get(':id/stellar.toml')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @Header('Access-Control-Allow-Origin', '*')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({
    summary: 'SEP-1 stellar.toml for a merchant',
    description:
      'Public, unauthenticated. Built only from verified data: a DNS-verified custom domain (ORG_URL), payout accounts that completed verification, ' +
      'KYB-approved profile fields and assets issued by those accounts. Serve it at https://<domain>/.well-known/stellar.toml (see docs/STELLAR.md).',
  })
  @ApiParam({ name: 'id', description: 'Merchant ID (UUID)' })
  @ApiQuery({ name: 'domain', required: false, description: 'Which verified domain to describe; defaults to the first verified domain' })
  @ApiProduces('text/plain')
  @ApiOkResponse({
    description: 'stellar.toml document (text/plain) with Access-Control-Allow-Origin: *',
    schema: {
      type: 'string',
      example:
        'VERSION = "2.7.0"\nNETWORK_PASSPHRASE = "Public Global Stellar Network ; September 2015"\n' +
        'ACCOUNTS = ["GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ"]\n\n[DOCUMENTATION]\n' +
        'ORG_NAME = "Acme Corp Ltd"\nORG_URL = "https://pay.acme.com"\nORG_SUPPORT_EMAIL = "support@acme.com"\n',
    },
  })
  @ApiNotFoundResponse({ description: 'Merchant has no verified domain (or not the requested one).' })
  getStellarToml(@Param('id', ParseUUIDPipe) id: string, @Query('domain') domain?: string): Promise<string> {
    return this.stellarToml.build(id, domain);
  }
}
