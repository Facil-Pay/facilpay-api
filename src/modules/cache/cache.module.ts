import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CacheService } from './cache.service';

/**
 * Provides and exports `CacheService` globally so any module can inject it
 * without importing `CacheModule` explicitly.
 *
 * Marked `@Global` because the service is used by both the HTTP cache
 * interceptor (registered as a global APP_INTERCEPTOR in AppModule) and
 * individual feature services that perform cache invalidation.
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [CacheService],
  exports: [CacheService],
})
export class CacheModule {}
