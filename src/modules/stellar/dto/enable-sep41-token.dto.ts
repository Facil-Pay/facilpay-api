import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';

export class EnableSep41TokenDto {
  @ApiProperty({
    description: 'Stellar Soroban contract ID for a SEP-41 token.',
    example: 'CCJZ5DGASBWQXR5MPFCJXMBI333XE5U3FSJTNQU7RIKE3P5GN2K2WYD5',
  })
  @IsString()
  @Matches(/^C[A-Z2-7]{55}$/, {
    message: 'contractId must be a valid Stellar contract ID',
  })
  contractId: string;
}
