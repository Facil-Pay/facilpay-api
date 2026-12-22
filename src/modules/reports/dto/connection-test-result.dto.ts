import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ConnectionTestResultDto {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiPropertyOptional({
    description: 'Why the test failed',
    example: 'All configured authentication methods failed',
  })
  error?: string;
}
