import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, Matches } from 'class-validator';

export class AddTrustlineDto {
  @ApiProperty({ description: 'Issued asset code.', example: 'USDC' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^[A-Za-z0-9]{1,12}$/)
  assetCode: string;

  @ApiProperty({ description: 'Stellar issuer account public key.', example: 'GAX3...' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^G[A-Z2-7]{55}$/)
  assetIssuer: string;

  @ApiPropertyOptional({
    description: 'Required to enable an asset when the issuer home domain does not list it.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  confirmUnverified?: boolean;
}
