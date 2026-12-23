import { Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateCouponDto, UpdateCouponDto } from './dto/coupon.dto';
import { CouponsService } from './coupons.service';

@ApiTags('coupons')
@ApiBearerAuth('bearer')
@Controller('v1/coupons')
@UseGuards(JwtAuthGuard)
export class CouponsController {
  constructor(private readonly couponsService: CouponsService) {}

  @Post()
  @ApiOperation({
    summary: 'Create a coupon',
    description:
      'Creates a coupon. Use `duration` to control how long the discount applies: `once` (single payment), ' +
      '`repeating` (requires `durationInCycles`, e.g. 50% off for 3 months) or `forever`.',
  })
  @ApiBody({ type: CreateCouponDto })
  @ApiCreatedResponse({ description: 'The created coupon, including duration and durationInCycles.' })
  create(@Body() dto: CreateCouponDto, @Req() req: any) {
    return this.couponsService.create(req.user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List coupons owned by the authenticated user' })
  @ApiOkResponse({ description: 'List of coupons, including duration and durationInCycles.' })
  findAll(@Req() req: any) {
    return this.couponsService.findAll(req.user.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single coupon' })
  @ApiParam({ name: 'id', description: 'Coupon identifier' })
  @ApiOkResponse({ description: 'The coupon, including duration and durationInCycles.' })
  findOne(@Param('id') id: string, @Req() req: any) {
    return this.couponsService.findOne(req.user.id, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Update a coupon',
    description:
      'Updates coupon fields. `duration` may be `once`, `repeating` (with `durationInCycles`) or `forever`.',
  })
  @ApiParam({ name: 'id', description: 'Coupon identifier' })
  @ApiBody({ type: UpdateCouponDto })
  @ApiOkResponse({ description: 'The updated coupon, including duration and durationInCycles.' })
  update(@Param('id') id: string, @Body() dto: UpdateCouponDto, @Req() req: any) {
    return this.couponsService.update(req.user.id, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a coupon' })
  @ApiParam({ name: 'id', description: 'Coupon identifier' })
  @ApiOkResponse({ description: 'The coupon was deleted.' })
  remove(@Param('id') id: string, @Req() req: any) {
    return this.couponsService.remove(req.user.id, id);
  }
}