import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsISO8601, IsOptional, Max, Min } from 'class-validator';
import { PayoutStatus } from '../entities/payout.entity';
import { PayoutMismatchType } from '../entities/payout-reconciliation-mismatch.entity';

export class PayoutReconciliationQueryDto {
  @ApiProperty({
    description: 'Include payouts created at or after this ISO 8601 date.',
    example: '2026-12-01',
  })
  @IsISO8601({ strict: true })
  from: string;

  @ApiProperty({
    description: 'Exclude payouts created at or after this ISO 8601 date.',
    example: '2027-01-01',
  })
  @IsISO8601({ strict: true })
  to: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit?: number = 20;
}

export enum PayoutOnChainStatus {
  SUCCESS = 'success',
  FAILED = 'failed',
  NOT_FOUND = 'not_found',
  /** Horizon could not be reached; try again later. */
  UNKNOWN = 'unknown',
  /** No transaction has been recorded for this payout. */
  NOT_SUBMITTED = 'not_submitted',
}

export class PayoutLedgerEntryDto {
  @ApiProperty({ description: 'Ledger entry ID' })
  id: string;

  @ApiProperty({
    description: 'Groups the balanced ledger lines of this movement',
  })
  transactionId: string;

  @ApiProperty({ example: '125.5000000' })
  amount: string;

  @ApiProperty()
  createdAt: Date;
}

export class PayoutReconciliationRowDto {
  @ApiProperty()
  payoutId: string;

  @ApiProperty()
  reference: string;

  @ApiProperty({ enum: PayoutStatus })
  status: PayoutStatus;

  @ApiProperty({ example: '125.5000000' })
  amount: string;

  @ApiProperty({ example: 'USDC' })
  currency: string;

  @ApiProperty()
  destination: string;

  @ApiProperty({ type: PayoutLedgerEntryDto, nullable: true })
  ledgerEntry: PayoutLedgerEntryDto | null;

  @ApiProperty({ type: String, nullable: true })
  transactionHash: string | null;

  @ApiProperty({ enum: PayoutOnChainStatus })
  onChainStatus: PayoutOnChainStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Total the transaction sent to the payout destination in the payout currency',
  })
  onChainAmount: string | null;

  @ApiProperty({
    description: 'True when the payout, ledger and chain all agree',
  })
  reconciled: boolean;

  @ApiProperty({ enum: PayoutMismatchType, isArray: true })
  mismatches: PayoutMismatchType[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ type: Date, nullable: true })
  completedAt: Date | null;
}

export class PayoutReconciliationReportDto {
  @ApiProperty({ type: [PayoutReconciliationRowDto] })
  data: PayoutReconciliationRowDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  limit: number;
}
