import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/user.entity';
import { GetGeographyAnalyticsDto } from './dto/get-geography-analytics.dto';
import {
  GeographyAnalyticsResult,
  GeographyAnalyticsService,
} from './geography-analytics.service';

@ApiTags('analytics')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('v1/analytics')
export class GeographyAnalyticsController {
  constructor(private readonly geographyService: GeographyAnalyticsService) {}

  @Get('geography')
  @ApiOperation({
    summary: 'Payment volume and count by payer country',
    description:
      'Groups captured payments (COMPLETED, PARTIALLY_REFUNDED, REFUNDED) for the authenticated merchant by payer country and currency. ' +
      'The country is resolved from the request IP when the payment is created and stored on the payment; it is never looked up again. ' +
      'Payments whose country could not be resolved are reported as `unknown`.',
  })
  @ApiOkResponse({ type: GeographyAnalyticsResult })
  @ApiBadRequestResponse({ description: 'Invalid date range or currency.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token.' })
  getGeography(
    @CurrentUser() user: User,
    @Query() query: GetGeographyAnalyticsDto,
  ): Promise<GeographyAnalyticsResult> {
    return this.geographyService.getGeography(user.id, query);
  }
}
