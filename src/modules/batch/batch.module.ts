import { Module } from '@nestjs/common';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UsersModule } from '../users/users.module';
import { BatchAuthGuard } from './batch-auth.guard';
import { BatchController } from './batch.controller';
import { BatchService } from './batch.service';

@Module({
  imports: [ApiKeysModule, UsersModule],
  controllers: [BatchController],
  providers: [BatchService, BatchAuthGuard, JwtAuthGuard],
})
export class BatchModule {}
