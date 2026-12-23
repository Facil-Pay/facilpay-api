import { Module } from '@nestjs/common';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { AuthModule } from '../auth/auth.module';
import { GraphqlAuthGuard } from './graphql-auth.guard';
import { GraphqlController } from './graphql.controller';
import { GraphqlDataService } from './graphql-data.service';
import { GraphqlService } from './graphql.service';

@Module({
  imports: [AuthModule, ApiKeysModule],
  controllers: [GraphqlController],
  providers: [GraphqlAuthGuard, GraphqlDataService, GraphqlService],
})
export class GraphqlModule {}
