import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiNoContentResponse,
  ApiBadRequestResponse,
  ApiNotFoundResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/user.entity';
import { ReportsService } from './reports.service';
import { ReportDeliveryService } from './report-delivery.service';
import { ConnectionTestResultDto } from './dto/connection-test-result.dto';
import { CreateReportSubscriptionDto } from './dto/create-report-subscription.dto';
import { ReportSubscription } from './entities/report-subscription.entity';
import { UpdateReportSubscriptionDto } from './dto/update-report-subscription.dto';

@ApiTags('reports')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('v1/reports/subscriptions')
export class ReportsController {
  constructor(
    private readonly reportsService: ReportsService,
    private readonly deliveryService: ReportDeliveryService,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Create a report subscription',
    description:
      'Delivers reports by email, or uploads a CSV to your SFTP server or S3 bucket. ' +
      'Credentials are encrypted at rest and never returned.',
  })
  @ApiCreatedResponse({ description: 'Subscription created.' })
  @ApiBadRequestResponse({
    description: 'Validation error, or settings that do not match the destination.',
  })
  create(
    @CurrentUser() user: User,
    @Body() dto: CreateReportSubscriptionDto,
  ) {
    return this.reportsService.create(user.id, dto).then(toView);
  }

  @Get()
  @ApiOperation({ summary: 'List report subscriptions for the authenticated merchant' })
  @ApiOkResponse({ description: 'List of subscriptions.' })
  findAll(@CurrentUser() user: User) {
    return this.reportsService.findAllForMerchant(user.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single report subscription' })
  @ApiOkResponse({ description: 'Subscription found.' })
  @ApiNotFoundResponse({ description: 'Not found.' })
  findOne(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reportsService.findOne(id, user.id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a report subscription' })
  @ApiOkResponse({ description: 'Subscription updated.' })
  @ApiNotFoundResponse({ description: 'Not found.' })
  update(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateReportSubscriptionDto,
  ) {
    return this.reportsService.update(id, user.id, dto).then(toView);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a report subscription' })
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiNotFoundResponse({ description: 'Not found.' })
  remove(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reportsService.remove(id, user.id);
  }

  @Post(':id/test-connection')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Test the SFTP or S3 destination of a subscription',
    description:
      'Connects with the stored credentials, writes a small file and removes it. ' +
      'A rejected connection is reported in the response body, not as an HTTP error.',
  })
  @ApiOkResponse({ type: ConnectionTestResultDto })
  @ApiBadRequestResponse({ description: 'The destination is email.' })
  @ApiNotFoundResponse({ description: 'Not found.' })
  async testConnection(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ConnectionTestResultDto> {
    const subscription = await this.reportsService.findOne(id, user.id);
    return this.deliveryService.testConnection(subscription);
  }
}

/** Saving returns the encrypted settings that normal reads leave out. */
function toView(
  subscription: ReportSubscription,
): Omit<ReportSubscription, 'destinationConfigEncrypted'> {
  const view = { ...subscription };
  delete view.destinationConfigEncrypted;
  return view;
}
