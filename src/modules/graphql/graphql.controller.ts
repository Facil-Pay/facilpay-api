import {
  Body,
  Controller,
  HttpCode,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { GraphqlAuthGuard } from './graphql-auth.guard';
import type { GraphqlRequest } from './graphql-auth.guard';
import { GraphqlRequestDto } from './graphql-request.dto';
import { GraphqlService } from './graphql.service';

@ApiTags('graphql')
@ApiBearerAuth('bearer')
@ApiSecurity('api-key')
@UseGuards(GraphqlAuthGuard)
@Controller('v1/graphql')
export class GraphqlController {
  constructor(private readonly graphqlService: GraphqlService) {}

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Run a read-only GraphQL query',
    description:
      'Reads payments, customers, invoices, refunds and payouts of the authenticated merchant, including nested relations. ' +
      'API keys and OAuth tokens need the `<resource>:read` scope of every resource the query touches. ' +
      'Queries are limited in depth and complexity, and introspection is off in production by default.',
  })
  @ApiOkResponse({
    description:
      'Query executed. Errors in individual fields, such as a missing scope, are listed in `errors`.',
    schema: {
      example: {
        data: {
          payments: {
            total: 1,
            data: [
              {
                id: '123e4567-e89b-12d3-a456-426614174000',
                amount: '100.50',
                customer: { email: 'jane@example.com' },
                refunds: [{ amount: '10.00' }],
              },
            ],
          },
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Invalid query, or a depth or complexity limit was exceeded.',
    schema: {
      example: {
        errors: [
          {
            message: 'Query depth 9 exceeds the limit of 8',
            extensions: { code: 'QUERY_TOO_DEEP' },
          },
        ],
      },
    },
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid credentials.' })
  async query(
    @Body() dto: GraphqlRequestDto,
    @Req() request: GraphqlRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { statusCode, body } = await this.graphqlService.run(
      { merchantId: request.user.id, scopes: request.graphqlScopes },
      dto,
    );
    response.status(statusCode);
    return body;
  }
}
