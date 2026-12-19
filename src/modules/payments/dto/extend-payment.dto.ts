import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsPositive, Min } from 'class-validator';

export class ExtendPaymentDto {
  @ApiProperty({
    description: 'Number of seconds to extend the payment expiry by',
    example: 300,
    minimum: 1,
  })
  @IsInt()
  @IsPositive()
  @Min(1)
  extendBySeconds: number;
}