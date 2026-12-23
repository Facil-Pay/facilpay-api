import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UsersModule } from '../../users/users.module';
import { OAuthClient, OAuthCredential, OAuthDeviceCode, OAuthGrant } from './oauth.entity';
import { OAuthController } from './oauth.controller';
import { OAuthService } from './oauth.service';
import { OAuthDeviceService } from './oauth-device.service';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([OAuthClient, OAuthGrant, OAuthCredential, OAuthDeviceCode]), UsersModule],
  controllers: [OAuthController], providers: [OAuthService, OAuthDeviceService], exports: [OAuthService],
})
export class OAuthModule {}
