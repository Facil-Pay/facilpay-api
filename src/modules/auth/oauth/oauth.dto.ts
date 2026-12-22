import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateIf } from 'class-validator';
import { GRANULAR_SCOPE_PATTERN } from '../../api-keys/scopes';

/** RFC 8628 §3.4 grant type for polling the token endpoint with a device code. */
export const DEVICE_CODE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code';
const TOKEN_GRANT_TYPES = ['authorization_code', 'refresh_token', DEVICE_CODE_GRANT_TYPE] as const;
export type OAuthGrantType = (typeof TOKEN_GRANT_TYPES)[number];

export class RegisterOAuthAppDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(255) name: string;
  @ApiProperty({ type: [String], description: 'Exact HTTPS redirect URIs, without fragments or credentials' })
  @IsArray() @ArrayNotEmpty() @ArrayUnique() @IsString({ each: true }) redirectUris: string[];
  @ApiProperty({ type: [String], example: ['customers:read', 'webhooks:write'] })
  @IsArray() @ArrayNotEmpty() @ArrayUnique() @Matches(GRANULAR_SCOPE_PATTERN, { each: true }) scopes: string[];
}

export class OAuthAuthorizationDto {
  @ApiProperty({ enum: ['code'] }) @IsIn(['code']) response_type: 'code';
  @ApiProperty() @IsUUID() client_id: string;
  @ApiProperty() @IsString() @MaxLength(2048) redirect_uri: string;
  @ApiProperty({ description: 'Space-separated API key scopes' }) @IsString() @IsNotEmpty() @MaxLength(2048) scope: string;
  @ApiProperty() @Matches(/^[A-Za-z0-9_-]{43}$/) code_challenge: string;
  @ApiProperty({ enum: ['S256'] }) @IsIn(['S256']) code_challenge_method: 'S256';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2048) state?: string;
}

export class ApproveOAuthDto extends OAuthAuthorizationDto {
  @ApiProperty({ description: 'Explicit merchant consent; false returns access_denied' }) @IsBoolean() approved: boolean;
}

export class OAuthTokenDto {
  @ApiProperty({ enum: TOKEN_GRANT_TYPES }) @IsIn(TOKEN_GRANT_TYPES) grant_type: OAuthGrantType;
  @ApiProperty() @IsUUID() client_id: string;
  @ApiPropertyOptional({ description: 'Required for authorization_code and refresh_token. Optional for the device_code grant (public clients such as CLIs); verified when sent.' })
  @ValidateIf((dto: OAuthTokenDto) => dto.grant_type !== DEVICE_CODE_GRANT_TYPE || dto.client_secret !== undefined)
  @IsString() @IsNotEmpty() @MaxLength(512) client_secret?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(512) code?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2048) redirect_uri?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[A-Za-z0-9._~-]{43,128}$/) code_verifier?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(512) refresh_token?: string;
  @ApiPropertyOptional({ description: `Required when grant_type is ${DEVICE_CODE_GRANT_TYPE}` })
  @ValidateIf((dto: OAuthTokenDto) => dto.grant_type === DEVICE_CODE_GRANT_TYPE)
  @IsString() @IsNotEmpty() @MaxLength(512) device_code?: string;
}

export class DeviceAuthorizationRequestDto {
  @ApiProperty() @IsUUID() client_id: string;
  @ApiPropertyOptional({ description: 'Confidential clients (e.g. POS terminals) may authenticate; public CLI clients omit it.' })
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(512) client_secret?: string;
  @ApiProperty({ description: 'Space-separated scopes; each must be registered for the app', example: 'customers:read events:read' })
  @IsString() @IsNotEmpty() @MaxLength(2048) scope: string;
}

export class DeviceUserCodeQueryDto {
  @ApiProperty({ description: 'Code shown on the device; case and dashes are ignored', example: 'WDJB-MJHT' })
  @IsString() @IsNotEmpty() @MaxLength(32) user_code: string;
}

export class DeviceApprovalDto extends DeviceUserCodeQueryDto {
  @ApiProperty({ description: 'Explicit merchant consent; false makes the device receive access_denied' }) @IsBoolean() approved: boolean;
}
