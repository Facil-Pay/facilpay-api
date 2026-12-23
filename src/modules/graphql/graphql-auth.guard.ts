import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Optional,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiKeyAuthGuard } from '../api-keys/api-key-auth.guard';
import type { ApiKey } from '../api-keys/api-key.entity';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OAuthService } from '../auth/oauth/oauth.service';

export interface GraphqlRequest extends Request {
  user: { id: string };
  apiKey?: ApiKey;
  /** Scopes granted to an API key or OAuth token; null for a merchant session. */
  graphqlScopes: string[] | null;
}

/**
 * Accepts the same credentials as REST: a merchant JWT, an API key or an OAuth
 * access token. Scopes are recorded here and checked per resource by the
 * resolvers, because one query can read several resources.
 */
@Injectable()
export class GraphqlAuthGuard implements CanActivate {
  constructor(
    private readonly jwtGuard: JwtAuthGuard,
    private readonly apiKeyGuard: ApiKeyAuthGuard,
    @Optional() private readonly oauth?: OAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<GraphqlRequest>();
    const authorization = request.headers.authorization ?? '';

    if (authorization.startsWith('Bearer fp_oauth_access_') && this.oauth) {
      const user = await this.oauth.validateAccessToken(
        authorization.slice('Bearer '.length),
      );
      request.user = user as unknown as GraphqlRequest['user'];
      request.graphqlScopes = user.scopes;
      return true;
    }
    if (authorization.startsWith('ApiKey ') || request.headers['x-api-key']) {
      await this.apiKeyGuard.canActivate(context);
      request.graphqlScopes = request.apiKey?.scopes ?? [];
      return true;
    }
    request.graphqlScopes = null;
    return (await this.jwtGuard.canActivate(context)) as boolean;
  }
}
