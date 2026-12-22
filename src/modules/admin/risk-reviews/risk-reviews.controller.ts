import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { UserRole } from '../../../common/constants/roles';
import { User } from '../../users/user.entity';
import { ListRiskReviewsDto } from './dto/list-risk-reviews.dto';
import { RiskReviewActionDto } from './dto/risk-review-action.dto';
import { RiskReviewsService } from './risk-reviews.service';
import type {
  RiskEvaluationSummary,
  RiskReviewActor,
  RiskReviewMetricsView,
  RiskReviewView,
} from './risk-reviews.service';
import type { RiskThresholds } from './risk-rules';

const REVIEW_EXAMPLE = {
  id: '0f8fad5b-d9cb-469f-a165-70867728950e',
  merchantId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  rule: 'HIGH_REFUND_RATE',
  status: 'OPEN',
  metrics: {
    rule: 'HIGH_REFUND_RATE',
    windowStart: '2026-12-14T00:00:00.000Z',
    windowEnd: '2026-12-21T00:00:00.000Z',
    observed: 0.18,
    threshold: 0.1,
    refundedPayments: 9,
    capturedPayments: 50,
  },
  triggerCount: 3,
  lastTriggeredAt: '2026-12-21T00:00:00.000Z',
  links: {
    self: '/v1/admin/risk-reviews/0f8fad5b-d9cb-469f-a165-70867728950e',
    metrics:
      '/v1/admin/risk-reviews/0f8fad5b-d9cb-469f-a165-70867728950e/metrics',
    resolve:
      '/v1/admin/risk-reviews/0f8fad5b-d9cb-469f-a165-70867728950e/resolve',
    escalate:
      '/v1/admin/risk-reviews/0f8fad5b-d9cb-469f-a165-70867728950e/escalate',
  },
};

function actorFrom(user: User, req: Request): RiskReviewActor {
  return {
    id: user.id,
    ipAddress: req.ip ?? null,
    userAgent: req.get?.('user-agent') ?? null,
  };
}

@ApiTags('admin')
@ApiBearerAuth('bearer')
@Controller('v1/admin/risk-reviews')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token.' })
@ApiForbiddenResponse({ description: 'Admin role required.' })
export class RiskReviewsController {
  constructor(private readonly riskReviewsService: RiskReviewsService) {}

  @Get()
  @ApiOperation({
    summary: 'List the merchant risk review queue',
    description:
      'Flags raised by the risk rules (volume spikes, high refund, dispute or failed-payment rates), oldest first. ' +
      'Without `status`, returns the active queue (OPEN and ESCALATED). Each review carries the metrics that triggered it and links to its metrics and actions.',
  })
  @ApiOkResponse({
    description: 'Paginated risk reviews.',
    schema: {
      example: { data: [REVIEW_EXAMPLE], total: 1, page: 1, limit: 25 },
    },
  })
  @ApiBadRequestResponse({ description: 'Invalid filter.' })
  list(@Query() query: ListRiskReviewsDto) {
    return this.riskReviewsService.list(query);
  }

  @Get('thresholds')
  @ApiOperation({
    summary: 'Show the active risk rule thresholds',
    description:
      'Thresholds are configured with the `RISK_REVIEW_*` environment variables.',
  })
  @ApiOkResponse({
    schema: {
      example: {
        windowDays: 7,
        baselineDays: 28,
        minPayments: 20,
        volumeSpikeMultiplier: 3,
        volumeSpikeMinVolume: 1000,
        refundRate: 0.1,
        disputeRate: 0.01,
        failedPaymentRate: 0.25,
      },
    },
  })
  getThresholds(): RiskThresholds {
    return this.riskReviewsService.getThresholds();
  }

  @Post('evaluate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Run the risk rules now',
    description:
      'Rules also run hourly. Pass `merchantId` to evaluate one merchant. The run is audit-logged.',
  })
  @ApiQuery({ name: 'merchantId', required: false, format: 'uuid' })
  @ApiOkResponse({ description: 'Evaluation summary.' })
  evaluate(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Query('merchantId', new ParseUUIDPipe({ optional: true }))
    merchantId?: string,
  ): Promise<RiskEvaluationSummary> {
    return this.riskReviewsService.evaluate({
      merchantId,
      actor: actorFrom(user, req),
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a risk review' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ schema: { example: REVIEW_EXAMPLE } })
  @ApiNotFoundResponse({ description: 'Risk review not found.' })
  get(@Param('id', ParseUUIDPipe) id: string): Promise<RiskReviewView> {
    return this.riskReviewsService.get(id);
  }

  @Get(':id/metrics')
  @ApiOperation({
    summary: 'Metrics behind a risk review',
    description:
      'Returns the metrics that triggered the flag next to the same rule evaluated over the latest window, plus the raw activity used.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ description: 'Triggered and current metrics.' })
  @ApiNotFoundResponse({ description: 'Risk review not found.' })
  getMetrics(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<RiskReviewMetricsView> {
    return this.riskReviewsService.getMetrics(id);
  }

  @Post(':id/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Resolve a risk review',
    description:
      'Closes an OPEN or ESCALATED review. Audit-logged as `admin.risk_review.resolved`.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ description: 'The resolved review.' })
  @ApiBadRequestResponse({ description: 'A non-empty `note` is required.' })
  @ApiNotFoundResponse({ description: 'Risk review not found.' })
  @ApiConflictResponse({ description: 'The review is already resolved.' })
  resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RiskReviewActionDto,
    @CurrentUser() user: User,
    @Req() req: Request,
  ): Promise<RiskReviewView> {
    return this.riskReviewsService.resolve(id, dto.note, actorFrom(user, req));
  }

  @Post(':id/escalate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Escalate a risk review',
    description:
      'Moves an OPEN review to ESCALATED; it stays in the queue until resolved. Audit-logged as `admin.risk_review.escalated`.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ description: 'The escalated review.' })
  @ApiBadRequestResponse({ description: 'A non-empty `note` is required.' })
  @ApiNotFoundResponse({ description: 'Risk review not found.' })
  @ApiConflictResponse({ description: 'Only OPEN reviews can be escalated.' })
  escalate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RiskReviewActionDto,
    @CurrentUser() user: User,
    @Req() req: Request,
  ): Promise<RiskReviewView> {
    return this.riskReviewsService.escalate(id, dto.note, actorFrom(user, req));
  }
}
