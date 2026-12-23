import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  HttpCode,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { UserRole } from '../../common/constants/roles';
import { User } from '../users/user.entity';
import { PayoutsService } from './payouts.service';
import { PayoutRecipientsService } from './payout-recipients.service';
import { CreatePayoutDto } from './dto/create-payout.dto';
import { ListPayoutsDto, PayoutBalanceQueryDto } from './dto/list-payouts.dto';
import { SetPayoutLimitDto } from './dto/set-payout-limit.dto';
import { CreatePayoutRecipientDto } from './dto/create-payout-recipient.dto';
import { UpdatePayoutRecipientDto } from './dto/update-payout-recipient.dto';
import { ListPayoutRecipientsDto } from './dto/list-payout-recipients.dto';
import { Payout } from './entities/payout.entity';
import { PayoutRecipient } from './entities/payout-recipient.entity';

@ApiTags('payouts')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('v1/payouts')
export class PayoutsController {
  constructor(
    private readonly payoutsService: PayoutsService,
    private readonly reconciliationService: PayoutReconciliationService,
  ) {}

  @Post()
  @UseGuards(PermissionsGuard)
  @Permissions('payouts:create')
  @ApiOperation({
    summary: 'Send a payout to a third-party Stellar address',
    description:
      'Requires the `payouts:create` permission and a valid X-Step-Up-Token. The destination must exist, trust the asset and, if it sets `config.memo_required`, a memo must be provided. The amount is reserved against the available balance immediately and returned if the payout fails. Alternatively, pass `recipientId` to pay a saved payout recipient; the recipient must belong to the authenticated merchant and its address is re-validated before the payout is queued.',
  })
  @ApiHeader({ name: 'X-Step-Up-Token', required: true, description: 'Token from POST /v1/auth/step-up' })
  @ApiCreatedResponse({ description: 'Payout accepted and queued.', type: Payout })
  @ApiBadRequestResponse({ description: 'Invalid destination or recipient, insufficient balance or daily limit exceeded.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid step-up token.' })
  @ApiForbiddenResponse({ description: 'Missing payouts:create permission.' })
  @ApiConflictResponse({ description: 'Reference already used.' })
  create(
    @CurrentUser() user: User,
    @Body() dto: CreatePayoutDto,
    @Headers('x-step-up-token') stepUpToken: string,
    @Req() req: Request,
  ): Promise<Payout> {
    return this.payoutsService.create(
      user.id,
      dto,
      stepUpToken,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Post('bulk')
  @UseGuards(PermissionsGuard)
  @Permissions('payouts:create')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 1024 * 1024 } }))
  @ApiOperation({ summary: 'Upload a CSV of payouts (multipart field: file)' })
  createBulk(
    @CurrentUser() user: User,
    @UploadedFile() file: { buffer: Buffer } | undefined,
    @Headers('x-step-up-token') token: string,
  ) {
    if (!file?.buffer) throw new BadRequestException('CSV file is required');
    return this.payoutsService.createBulk(user.id, file.buffer.toString('utf8'), token);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @UseGuards(PermissionsGuard)
  @Permissions('payouts:create')
  @ApiOperation({ summary: 'Cancel a pending payout and release its balance' })
  cancel(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.payoutsService.cancel(user.id, id);
  }

  @Get()
  @SparseFields(...entityFields(Payout))
  @ApiOperation({ summary: 'List payouts for the authenticated merchant' })
  @ApiOkResponse({ description: 'Paginated payouts.' })
  findAll(@CurrentUser() user: User, @Query() query: ListPayoutsDto) {
    return this.payoutsService.findAll(user.id, query);
  }

  @Get('balance')
  @ApiOperation({
    summary: 'Get the balance available for payouts',
    description: 'Credited payments minus settlements and pending/submitted/completed payouts.',
  })
  @ApiOkResponse({ description: 'Available balance.' })
  getBalance(@CurrentUser() user: User, @Query() query: PayoutBalanceQueryDto) {
    return this.payoutsService.getBalance(user.id, query.currency);
  }

  @Get('reconciliation')
  @SparseFields(...RECONCILIATION_FIELDS)
  @ApiOperation({
    summary: 'Reconcile payouts against the ledger and the Stellar network',
    description:
      'Lists each payout created in the period with its ledger entry, transaction hash and on-chain status, oldest first. ' +
      '`mismatches` flags `missing_tx`, `wrong_amount`, `failed_tx`, `missing_ledger_entry` and `unexpected_tx`; new mismatches notify administrators once. ' +
      'An `onChainStatus` of `unknown` means Horizon could not be reached and is not a mismatch. ' +
      'For CSV, use `POST /v1/exports` with type `payout_reconciliation`.',
  })
  @ApiOkResponse({ description: 'Paginated reconciliation report.', type: PayoutReconciliationReportDto })
  @ApiBadRequestResponse({ description: '`from` is not earlier than `to`.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  getReconciliation(
    @CurrentUser() user: User,
    @Query() query: PayoutReconciliationQueryDto,
  ): Promise<PayoutReconciliationReportDto> {
    return this.reconciliationService.getReport(user.id, query);
  }

  @Get(':id')
  @SparseFields(...entityFields(Payout))
  @ApiOperation({ summary: 'Get a payout' })
  @ApiOkResponse({ description: 'Payout found.', type: Payout })
  @ApiNotFoundResponse({ description: 'Payout not found.' })
  findOne(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<Payout> {
    return this.payoutsService.findOne(user.id, id);
  }
}

@ApiTags('payout-recipients')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('v1/payout-recipients')
export class PayoutRecipientsController {
  constructor(private readonly recipientsService: PayoutRecipientsService) {}

  @Post()
  @UseGuards(PermissionsGuard)
  @Permissions('payouts:create')
  @ApiOperation({
    summary: 'Save a payout recipient',
    description:
      'Requires the `payouts:create` permission. When step-up auth is enabled for the merchant, a valid X-Step-Up-Token is required. The Stellar account existence and trustline for the asset are verified before the recipient is saved.',
  })
  @ApiHeader({ name: 'X-Step-Up-Token', required: false, description: 'Token from POST /v1/auth/step-up (required when step-up auth is enabled)' })
  @ApiCreatedResponse({ description: 'Recipient created.', type: PayoutRecipient })
  @ApiBadRequestResponse({ description: 'Invalid address, unknown account or missing trustline.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid step-up token.' })
  @ApiForbiddenResponse({ description: 'Missing payouts:create permission.' })
  @ApiConflictResponse({ description: 'A recipient with this name or address already exists.' })
  create(
    @CurrentUser() user: User,
    @Body() dto: CreatePayoutRecipientDto,
    @Headers('x-step-up-token') stepUpToken: string,
    @Req() req: Request,
  ): Promise<PayoutRecipient> {
    return this.recipientsService.create(
      user.id,
      dto,
      stepUpToken,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Get()
  @ApiOperation({ summary: 'List saved payout recipients for the authenticated merchant' })
  @ApiOkResponse({ description: 'Paginated payout recipients.' })
  findAll(@CurrentUser() user: User, @Query() query: ListPayoutRecipientsDto) {
    return this.recipientsService.findAll(user.id, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a saved payout recipient' })
  @ApiOkResponse({ description: 'Recipient found.', type: PayoutRecipient })
  @ApiNotFoundResponse({ description: 'Recipient not found.' })
  findOne(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PayoutRecipient> {
    return this.recipientsService.findOne(user.id, id);
  }

  @Patch(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('payouts:create')
  @ApiOperation({
    summary: 'Update a saved payout recipient',
    description:
      'Requires the `payouts:create` permission. When step-up auth is enabled for the merchant, a valid X-Step-Up-Token is required. Changing the address or asset re-validates the account and trustline.',
  })
  @ApiHeader({ name: 'X-Step-Up-Token', required: false, description: 'Token from POST /v1/auth/step-up (required when step-up auth is enabled)' })
  @ApiOkResponse({ description: 'Recipient updated.', type: PayoutRecipient })
  @ApiBadRequestResponse({ description: 'Invalid address, unknown account or missing trustline.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid step-up token.' })
  @ApiForbiddenResponse({ description: 'Missing payouts:create permission.' })
  @ApiNotFoundResponse({ description: 'Recipient not found.' })
  @ApiConflictResponse({ description: 'A recipient with this name or address already exists.' })
  update(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePayoutRecipientDto,
    @Headers('x-step-up-token') stepUpToken: string,
    @Req() req: Request,
  ): Promise<PayoutRecipient> {
    return this.recipientsService.update(
      user.id,
      id,
      dto,
      stepUpToken,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Post(':id/verify')
  @HttpCode(200)
  @UseGuards(PermissionsGuard)
  @Permissions('payouts:create')
  @ApiOperation({
    summary: 'Re-validate a saved payout recipient address',
    description: 'Checks that the Stellar account exists and still trusts the recipient asset.',
  })
  @ApiOkResponse({ description: 'Recipient verified.', type: PayoutRecipient })
  @ApiBadRequestResponse({ description: 'Unknown account or missing trustline.' })
  @ApiForbiddenResponse({ description: 'Missing payouts:create permission.' })
  @ApiNotFoundResponse({ description: 'Recipient not found.' })
  verify(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PayoutRecipient> {
    return this.recipientsService.verify(user.id, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(PermissionsGuard)
  @Permissions('payouts:create')
  @ApiOperation({ summary: 'Delete a saved payout recipient' })
  @ApiOkResponse({ description: 'Recipient deleted.' })
  @ApiForbiddenResponse({ description: 'Missing payouts:create permission.' })
  @ApiNotFoundResponse({ description: 'Recipient not found.' })
  remove(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.recipientsService.remove(user.id, id);
  }
}

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('v1/admin/payouts')
export class AdminPayoutsController {
  constructor(private readonly payoutsService: PayoutsService) {}

  @Patch('limits')
  @ApiOperation({
    summary: 'Set a merchant daily payout limit (admin)',
    description: 'Overrides PAYOUT_DAILY_LIMIT for one merchant and currency. Send dailyLimit: null to reset.',
  })
  @ApiOkResponse({ description: 'Limit updated.' })
  @ApiForbiddenResponse({ description: 'Admin role required.' })
  setLimit(@Body() dto: SetPayoutLimitDto) {
    return this.payoutsService.setDailyLimit(dto.merchantId, dto.currency, dto.dailyLimit);
  }
}
