import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CustomerErasureGuard } from './customer-erasure.guard';
import { CustomersService } from './customers.service';
import { Customer } from './customer.entity';
import { CustomerNote } from './entities/customer-note.entity';
import { CustomerWallet } from './entities/customer-wallet.entity';
import { CreateCustomerDto } from './dto/create-customer.dto';
import { GetCustomersDto } from './dto/get-customers.dto';
import { UpdateCustomerDto } from './dto/update-customer.dto';
import { CreateCustomerNoteDto } from './dto/create-customer-note.dto';
import { GetCustomerTimelineDto, CustomerTimelineResponse } from './dto/customer-timeline.dto';
import {
  MergeCustomerDto,
  MergeCustomerResult,
} from './dto/merge-customer.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/user.entity';
import { PaginatedResult } from '../../common/interfaces/paginated-result.interface';
import { CustomerPortalService } from './customer-portal.service';
import { RequireScope } from '../api-keys/decorators/require-scope.decorator';
import { entityFields, SparseFields } from '../../common/decorators/sparse-fields.decorator';

const CUSTOMER_FIELDS = [...entityFields(Customer), 'metadata.*'];

@ApiTags('customers')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('v1/customers')
export class CustomersController {
  constructor(
    private readonly customersService: CustomersService,
    private readonly customerPortalService: CustomerPortalService,
  ) {}

  @Post()
  @RequireScope('customers:write')
  @ApiOperation({
    summary: 'Create a customer',
    description:
      'Creates a customer owned by the authenticated merchant. Email is unique per merchant, case-insensitively.',
  })
  @ApiBody({ type: CreateCustomerDto })
  @ApiCreatedResponse({ description: 'Customer created.', type: Customer })
  @ApiBadRequestResponse({ description: 'Invalid customer data.' })
  @ApiConflictResponse({
    description: 'The merchant already has a customer with this email.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  create(
    @Body() dto: CreateCustomerDto,
    @CurrentUser() user: User,
  ): Promise<Customer> {
    return this.customersService.create(user.id, dto);
  }

  @Get()
  @SparseFields(...CUSTOMER_FIELDS)
  @RequireScope('customers:read')
  @ApiOperation({
    summary: 'List customers',
    description:
      'Returns a paginated list of active customers owned by the authenticated merchant. Search is a case-insensitive partial match against email or name. Use `tag` to return only customers carrying that tag.',
  })
  @ApiOkResponse({
    description: 'Paginated customer list.',
    schema: {
      example: {
        data: [
          {
            id: '550e8400-e29b-41d4-a716-446655440000',
            merchantId: '3d813cbb-47fb-4ba1-8eae-6e8cd7f4b126',
            email: 'jane.doe@example.com',
            name: 'Jane Doe',
            phone: '+1-555-0100',
            metadata: { tier: 'gold' },
            tags: ['vip', 'wholesale'],
            createdAt: '2026-09-25T10:00:00.000Z',
            updatedAt: '2026-09-25T10:00:00.000Z',
            deletedAt: null,
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
      },
    },
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  findAll(
    @Query() dto: GetCustomersDto,
    @CurrentUser() user: User,
  ): Promise<PaginatedResult<Customer>> {
    return this.customersService.findAll(user.id, dto);
  }

  @Get(':id')
  @SparseFields(...CUSTOMER_FIELDS)
  @RequireScope('customers:read')
  @ApiOperation({ summary: 'Get a customer by ID' })
  @ApiParam({ name: 'id', description: 'Customer UUID' })
  @ApiOkResponse({ description: 'Customer found.', type: Customer })
  @ApiNotFoundResponse({
    description:
      'Customer not found or not owned by the authenticated merchant.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  findOne(
    @Param('id') id: string,
    @CurrentUser() user: User,
  ): Promise<Customer> {
    return this.customersService.findOne(id, user.id);
  }

  @Post(':id/portal-sessions')
  @ApiOperation({
    summary: 'Create a customer portal session',
    description:
      'Creates a signed, customer-scoped portal URL that expires after one hour by default.',
  })
  @ApiParam({ name: 'id', description: 'Customer UUID' })
  @ApiCreatedResponse({
    description: 'Short-lived portal URL created.',
    schema: {
      example: {
        url: 'https://api.example.com/v1/public/customer-portal?token=<signed-token>',
        expiresAt: '2026-10-21T13:00:00.000Z',
      },
    },
  })
  @ApiNotFoundResponse({
    description:
      'Customer not found or not owned by the authenticated merchant.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  createPortalSession(
    @Param('id') id: string,
    @CurrentUser() user: User,
  ): Promise<{ url: string; expiresAt: string }> {
    return this.customerPortalService.createSession(id, user.id);
  }

  @Patch(':id')
  @RequireScope('customers:write')
  @ApiOperation({
    summary: 'Update a customer',
    description:
      'Updates mutable customer fields for a customer owned by the authenticated merchant.',
  })
  @ApiParam({ name: 'id', description: 'Customer UUID' })
  @ApiBody({ type: UpdateCustomerDto })
  @ApiOkResponse({ description: 'Customer updated.', type: Customer })
  @ApiNotFoundResponse({
    description:
      'Customer not found or not owned by the authenticated merchant.',
  })
  @ApiConflictResponse({
    description: 'The merchant already has a customer with this email.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateCustomerDto,
    @CurrentUser() user: User,
  ): Promise<Customer> {
    return this.customersService.update(id, user.id, dto);
  }

  @Post(':id/erase')
  @RequireScope('customers:admin')
  @UseGuards(CustomerErasureGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Irreversibly erase customer personal data while retaining financial amounts' })
  @ApiParam({ name: 'id', description: 'Customer UUID' })
  @ApiOkResponse({ description: 'Personal data erased and audit entry recorded.' })
  @ApiNotFoundResponse({ description: 'Customer not found for this merchant.' })
  erase(@Param('id') id: string, @CurrentUser() user: User, @Req() req: any) {
    return this.customersService.erase(id, user.id, req.apiKey?.id ?? user.id, req.apiKey ? 'api_key' : 'user');
  }

  @Post(':id/merge')
  @RequireScope('customers:write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Merge a duplicate customer into this customer',
    description:
      'Reassigns payments, invoices, recurring plans and checkout sessions from the duplicate to the customer in the path, then soft-deletes the duplicate and records mergedIntoId on it. Runs in a single transaction and is audit logged. Both customers must belong to the authenticated merchant.',
  })
  @ApiParam({ name: 'id', description: 'UUID of the surviving customer' })
  @ApiBody({ type: MergeCustomerDto })
  @ApiOkResponse({ description: 'Customers merged.' })
  @ApiBadRequestResponse({
    description: 'Invalid body, or a customer was merged into itself.',
  })
  @ApiNotFoundResponse({
    description:
      'Either customer not found or not owned by the authenticated merchant.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  merge(
    @Param('id') id: string,
    @Body() dto: MergeCustomerDto,
    @CurrentUser() user: User,
    @Req() req: Request,
  ): Promise<MergeCustomerResult> {
    return this.customersService.merge(id, dto.duplicateCustomerId, user.id, {
      id: user.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Delete(':id')
  @RequireScope('customers:write')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a customer',
    description:
      'Soft-deletes a customer owned by the authenticated merchant. Deleted customers are excluded from reads and payment ownership validation.',
  })
  @ApiParam({ name: 'id', description: 'Customer UUID' })
  @ApiNoContentResponse({ description: 'Customer deleted.' })
  @ApiNotFoundResponse({
    description:
      'Customer not found or not owned by the authenticated merchant.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  async remove(
    @Param('id') id: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    await this.customersService.remove(id, user.id);
  }

  @Post(':id/notes')
  @ApiOperation({
    summary: 'Add an internal note to a customer',
    description:
      'Creates a merchant-internal note that is never exposed in the customer portal.',
  })
  @ApiParam({ name: 'id', description: 'Customer UUID' })
  @ApiBody({ type: CreateCustomerNoteDto })
  @ApiCreatedResponse({ description: 'Note created.', type: CustomerNote })
  @ApiNotFoundResponse({ description: 'Customer not found.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  createNote(
    @Param('id') id: string,
    @Body() dto: CreateCustomerNoteDto,
    @CurrentUser() user: User,
  ): Promise<CustomerNote> {
    return this.customersService.createNote(id, user.id, dto, {
      id: user.id,
      name: user.name ?? undefined,
    });
  }

  @Get(':id/notes')
  @ApiOperation({
    summary: 'Get all notes for a customer',
    description: 'Returns notes ordered newest first.',
  })
  @ApiParam({ name: 'id', description: 'Customer UUID' })
  @ApiOkResponse({ description: 'Notes retrieved.', type: [CustomerNote] })
  @ApiNotFoundResponse({ description: 'Customer not found.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  getNotes(
    @Param('id') id: string,
    @CurrentUser() user: User,
  ): Promise<CustomerNote[]> {
    return this.customersService.getNotes(id, user.id);
  }

  @Get(':id/wallets')
  @ApiOperation({
    summary: 'Get customer wallet addresses',
    description: 'Returns all stored Stellar wallet addresses for this customer.',
  })
  @ApiParam({ name: 'id', description: 'Customer UUID' })
  @ApiOkResponse({ description: 'Wallets retrieved.', type: [CustomerWallet] })
  @ApiNotFoundResponse({ description: 'Customer not found.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  getWallets(
    @Param('id') id: string,
    @CurrentUser() user: User,
  ): Promise<CustomerWallet[]> {
    return this.customersService.getWallets(id, user.id);
  }

  @Delete(':id/wallets/:walletId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a wallet address',
    description: 'Removes a stored wallet address from the customer.',
  })
  @ApiParam({ name: 'id', description: 'Customer UUID' })
  @ApiParam({ name: 'walletId', description: 'Wallet UUID' })
  @ApiNoContentResponse({ description: 'Wallet deleted.' })
  @ApiNotFoundResponse({ description: 'Customer or wallet not found.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  async deleteWallet(
    @Param('id') id: string,
    @Param('walletId') walletId: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    await this.customersService.deleteWallet(walletId, id, user.id);
  }

  @Get(':id/timeline')
  @ApiOperation({
    summary: 'Get customer activity timeline',
    description:
      'Returns a merged timeline of payments, invoices, refunds, disputes and notes, ordered newest first with cursor-based pagination.',
  })
  @ApiParam({ name: 'id', description: 'Customer UUID' })
  @ApiOkResponse({
    description: 'Timeline retrieved.',
    schema: {
      example: {
        data: [
          {
            id: 'uuid',
            type: 'payment',
            timestamp: '2024-01-01T00:00:00.000Z',
            data: { amount: 100, currency: 'USD', status: 'COMPLETED' },
          },
        ],
        nextCursor: '2024-01-01T00:00:00.000Z_uuid',
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Customer not found.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid JWT.' })
  getTimeline(
    @Param('id') id: string,
    @Query() dto: GetCustomerTimelineDto,
    @CurrentUser() user: User,
  ): Promise<CustomerTimelineResponse> {
    return this.customersService.getTimeline(id, user.id, dto);
  }
}
