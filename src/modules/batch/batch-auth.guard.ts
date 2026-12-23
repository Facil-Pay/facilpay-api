import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
} from '@nestjs/common';
import type { Request } from 'express';
import { getBatchContext } from '../../common/batch/batch-context';
import { ApiKeyAuthGuard } from '../api-keys/api-key-auth.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OAuthService } from '../auth/oauth/oauth.service';

/**
 * Authenticates the batch call with whichever credential the caller sent.
 * Scopes are not checked here: every sub-request runs its own route's guards.
 */
@Injectable()
export class BatchAuthGuard implements CanActivate {
  constructor(
    private readonly apiKeyGuard: ApiKeyAuthGuard,
    private readonly jwtGuard: JwtAuthGuard,
    @Optional() private readonly oauth?: OAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    // Path validation already rejects nested batches; this holds even if a path slips past it.
    if (getBatchContext(request)) {
      throw new ForbiddenException('Batch requests cannot be nested');
    }

    const authorization = request.headers.authorization ?? '';
    if (authorization.startsWith('Bearer fp_oauth_access_') && this.oauth) {
      request.user = await this.oauth.validateAccessToken(
        authorization.slice('Bearer '.length),
      );
      return true;
    }
    if (request.headers['x-api-key'] || authorization.startsWith('ApiKey ')) {
      return this.apiKeyGuard.canActivate(context);
    }
    return (await this.jwtGuard.canActivate(context)) as boolean;
  }
}
