import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/user.entity';
import { CreateStorefrontDto, UpdateStorefrontDto } from './dto/storefront.dto';
import { StorefrontsService } from './storefronts.service';

@ApiTags('storefronts')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('v1/storefronts')
export class StorefrontsController {
  constructor(private readonly storefrontsService: StorefrontsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a storefront for the authenticated merchant' })
  @ApiCreatedResponse({ description: 'Storefront created with its branding and domain status.' })
  create(@CurrentUser() user: User, @Body() dto: CreateStorefrontDto) {
    return this.storefrontsService.create(user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List storefronts belonging to the authenticated merchant' })
  @ApiOkResponse({ description: 'Storefronts ordered with the default storefront first.' })
  findAll(@CurrentUser() user: User) {
    return this.storefrontsService.findAll(user.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a storefront' })
  @ApiOkResponse({ description: 'Storefront details.' })
  @ApiNotFoundResponse({ description: 'Storefront not found.' })
  findOne(@CurrentUser() user: User, @Param('id') id: string) {
    return this.storefrontsService.findOne(user.id, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update storefront branding or custom domain' })
  @ApiOkResponse({ description: 'Storefront updated.' })
  @ApiNotFoundResponse({ description: 'Storefront not found.' })
  update(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() dto: UpdateStorefrontDto,
  ) {
    return this.storefrontsService.update(user.id, id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete a storefront',
    description: 'The default storefront cannot be deleted. Its records are reassigned to the default storefront.',
  })
  @ApiOkResponse({ description: 'Storefront deleted.' })
  @ApiNotFoundResponse({ description: 'Storefront not found.' })
  remove(@CurrentUser() user: User, @Param('id') id: string) {
    return this.storefrontsService.remove(user.id, id);
  }
}
