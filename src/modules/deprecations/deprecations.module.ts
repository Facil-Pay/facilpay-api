import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationsModule } from '../notifications/notifications.module';
import { DeprecatedEndpointUsage } from './deprecated-endpoint-usage.entity';
import { DeprecationInterceptor } from './deprecation.interceptor';
import { DeprecationNotice } from './deprecation-notice.entity';
import { DeprecationsService } from './deprecations.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([DeprecatedEndpointUsage, DeprecationNotice]),
    NotificationsModule,
  ],
  providers: [
    DeprecationsService,
    { provide: APP_INTERCEPTOR, useClass: DeprecationInterceptor },
  ],
})
export class DeprecationsModule {}
