import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable, of } from 'rxjs';
import { tap } from 'rxjs/operators';
import { IdempotencyService } from './idempotency.service';

/** Response header set when a stored idempotent response is returned. */
export const IDEMPOTENT_REPLAYED_HEADER = 'Idempotent-Replayed';

/** Swagger response-header definition shared by idempotent routes. */
export const IDEMPOTENT_REPLAYED_SWAGGER_HEADER = {
  [IDEMPOTENT_REPLAYED_HEADER]: {
    description:
      'Present with value `true` only when this response is a stored result replayed for a repeated Idempotency-Key. Absent on first execution.',
    schema: { type: 'string', enum: ['true'] },
  },
};

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly idempotencyService: IdempotencyService) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<any>> {
    const request = context.switchToHttp().getRequest();
    const idempotencyKey = request.headers['idempotency-key'];

    if (!idempotencyKey) {
      return next.handle();
    }

    const cachedResponse = await this.idempotencyService.checkOrClaimKey(
      idempotencyKey,
      request.body,
    );

    if (cachedResponse !== null) {
      const response = context.switchToHttp().getResponse();
      response?.setHeader?.(IDEMPOTENT_REPLAYED_HEADER, 'true');
      return of(cachedResponse);
    }

    return next.handle().pipe(
      tap({
        next: async (response) => {
          await this.idempotencyService.updateResponse(
            idempotencyKey,
            response,
          );
        },
        error: async (err) => {
          await this.idempotencyService.deleteKey(idempotencyKey);
        },
      }),
    );
  }
}
