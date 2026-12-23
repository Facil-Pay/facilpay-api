import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { ThrottleAsBatch } from '../../common/batch/batch-context';
import { BatchAuthGuard } from './batch-auth.guard';
import { BatchService } from './batch.service';
import { BatchRequestDto, BatchResponseDto } from './dto/batch.dto';

@ApiTags('batch')
@ApiBearerAuth('bearer')
@ApiSecurity('api-key')
@Controller('v1/batch')
export class BatchController {
  constructor(private readonly batchService: BatchService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @UseGuards(BatchAuthGuard)
  @ThrottleAsBatch()
  // Only the general limit applies to the batch itself; sub-requests keep their routes' limits.
  @SkipThrottle({
    default: false,
    auth: true,
    bulk: true,
    webhook: true,
    qr: true,
    verify: true,
  })
  @ApiOperation({
    summary: 'Run up to 20 API requests in one call',
    description:
      'Runs each sub-request in order through its normal authentication, validation and rate limits, ' +
      'using the credentials of the batch call. Sub-requests are independent: one failing does not stop ' +
      'or roll back the others, so check every `status`. A batch of N counts as N requests for rate limiting. ' +
      'Sub-requests cannot call /v1/batch.',
  })
  @ApiOkResponse({
    description: 'All sub-requests were processed; each has its own status.',
    type: BatchResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'A path is outside /v1/ or calls /v1/batch. Nothing was run.',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Invalid batch, more than 20 sub-requests, or a repeated idempotency key. Nothing was run.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid credentials.' })
  @ApiTooManyRequestsResponse({
    description: 'The batch exceeds the remaining rate limit. Nothing was run.',
  })
  async run(
    @Body() dto: BatchRequestDto,
    @Req() request: Request,
  ): Promise<BatchResponseDto> {
    return {
      responses: await this.batchService.execute(dto.requests, request),
    };
  }
}
