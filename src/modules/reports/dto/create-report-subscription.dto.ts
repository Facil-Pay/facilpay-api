import {
  IsEnum,
  IsArray,
  IsDefined,
  IsEmail,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  ArrayMaxSize,
  ArrayMinSize,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ReportFrequency } from '../entities/report-subscription.entity';
import {
  REPORT_TYPES,
  ReportDestination,
  type ReportType,
} from '../destinations/destination.types';
import { S3DestinationDto, SftpDestinationDto } from './report-destination.dto';

const goesTo =
  (destination: ReportDestination) =>
  (dto: { destination?: ReportDestination }) =>
    (dto.destination ?? ReportDestination.EMAIL) === destination;

export class CreateReportSubscriptionDto {
  @ApiProperty({ enum: ReportFrequency })
  @IsEnum(ReportFrequency)
  frequency: ReportFrequency;

  @ApiPropertyOptional({
    enum: ReportDestination,
    default: ReportDestination.EMAIL,
    description: 'Where reports are delivered',
  })
  @IsOptional()
  @IsEnum(ReportDestination)
  destination?: ReportDestination;

  @ApiPropertyOptional({
    enum: REPORT_TYPES,
    default: 'payments',
    description:
      'Records in the CSV uploaded to sftp and s3 destinations. Email reports always summarise payments.',
  })
  @IsOptional()
  @IsIn(REPORT_TYPES)
  reportType?: ReportType;

  @ApiPropertyOptional({
    type: SftpDestinationDto,
    description: 'Required when destination is sftp',
  })
  @ValidateIf(
    (dto: CreateReportSubscriptionDto) =>
      goesTo(ReportDestination.SFTP)(dto) || dto.sftp !== undefined,
  )
  @IsDefined()
  @ValidateNested()
  @Type(() => SftpDestinationDto)
  sftp?: SftpDestinationDto;

  @ApiPropertyOptional({
    type: S3DestinationDto,
    description: 'Required when destination is s3',
  })
  @ValidateIf(
    (dto: CreateReportSubscriptionDto) =>
      goesTo(ReportDestination.S3)(dto) || dto.s3 !== undefined,
  )
  @IsDefined()
  @ValidateNested()
  @Type(() => S3DestinationDto)
  s3?: S3DestinationDto;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 5,
    example: ['finance@merchant.example'],
    description:
      'Required for email. For sftp and s3, extra addresses alerted when a delivery fails.',
  })
  @ValidateIf(
    (dto: CreateReportSubscriptionDto) =>
      goesTo(ReportDestination.EMAIL)(dto) || dto.recipients !== undefined,
  )
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @IsEmail({}, { each: true })
  recipients?: string[];

  @ApiPropertyOptional({ default: 'UTC', example: 'America/New_York' })
  @IsOptional()
  @IsString()
  timezone?: string;

  @ApiPropertyOptional({
    default: false,
    description: 'Attach a CSV to email reports',
  })
  @IsOptional()
  @IsBoolean()
  includeCsv?: boolean;
}
