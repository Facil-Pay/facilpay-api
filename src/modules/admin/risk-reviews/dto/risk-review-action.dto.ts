import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class RiskReviewActionDto {
  @ApiProperty({
    description:
      'Why the review is being resolved or escalated. Stored on the review and in the audit log.',
    example:
      'Spike explained by a scheduled product launch; volume verified with the merchant.',
    maxLength: 2000,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  note: string;
}
