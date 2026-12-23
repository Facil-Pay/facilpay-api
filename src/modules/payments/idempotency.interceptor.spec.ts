import { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import {
  IdempotencyInterceptor,
  IDEMPOTENT_REPLAYED_HEADER,
} from './idempotency.interceptor';
import { IdempotencyService } from './idempotency.service';

describe('IdempotencyInterceptor', () => {
  let service: jest.Mocked<
    Pick<IdempotencyService, 'checkOrClaimKey' | 'updateResponse' | 'deleteKey'>
  >;
  let interceptor: IdempotencyInterceptor;
  let response: { setHeader: jest.Mock };

  const contextFor = (headers: Record<string, string>, body: unknown = { amount: 10 }) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers, body }),
        getResponse: () => response,
      }),
    }) as unknown as ExecutionContext;

  const handler = (value: unknown): CallHandler => ({ handle: jest.fn(() => of(value)) });

  beforeEach(() => {
    service = {
      checkOrClaimKey: jest.fn(),
      updateResponse: jest.fn().mockResolvedValue(undefined),
      deleteKey: jest.fn().mockResolvedValue(undefined),
    };
    response = { setHeader: jest.fn() };
    interceptor = new IdempotencyInterceptor(service as unknown as IdempotencyService);
  });

  it('passes through without touching the store or headers when no key is sent', async () => {
    const next = handler({ id: 'p1' });
    const result = await lastValueFrom(await interceptor.intercept(contextFor({}), next));

    expect(result).toEqual({ id: 'p1' });
    expect(service.checkOrClaimKey).not.toHaveBeenCalled();
    expect(response.setHeader).not.toHaveBeenCalled();
  });

  it('does not set Idempotent-Replayed on first execution and stores the response', async () => {
    service.checkOrClaimKey.mockResolvedValue(null);
    const next = handler({ id: 'p1' });

    const result = await lastValueFrom(
      await interceptor.intercept(contextFor({ 'idempotency-key': 'k1' }), next),
    );

    expect(result).toEqual({ id: 'p1' });
    expect(next.handle).toHaveBeenCalledTimes(1);
    expect(response.setHeader).not.toHaveBeenCalled();
    expect(service.updateResponse).toHaveBeenCalledWith('k1', { id: 'p1' });
  });

  it('sets Idempotent-Replayed: true and skips the handler when a stored response is replayed', async () => {
    service.checkOrClaimKey.mockResolvedValue({ id: 'stored' });
    const next = handler({ id: 'fresh' });

    const result = await lastValueFrom(
      await interceptor.intercept(contextFor({ 'idempotency-key': 'k1' }), next),
    );

    expect(result).toEqual({ id: 'stored' });
    expect(next.handle).not.toHaveBeenCalled();
    expect(response.setHeader).toHaveBeenCalledWith(IDEMPOTENT_REPLAYED_HEADER, 'true');
    expect(IDEMPOTENT_REPLAYED_HEADER).toBe('Idempotent-Replayed');
  });

  it('releases the key and sets no header when the handler fails', async () => {
    service.checkOrClaimKey.mockResolvedValue(null);
    const next: CallHandler = { handle: () => throwError(() => new Error('boom')) };

    await expect(
      lastValueFrom(await interceptor.intercept(contextFor({ 'idempotency-key': 'k1' }), next)),
    ).rejects.toThrow('boom');

    expect(service.deleteKey).toHaveBeenCalledWith('k1');
    expect(response.setHeader).not.toHaveBeenCalled();
  });

  it('propagates key-reuse errors from the store without setting the header', async () => {
    service.checkOrClaimKey.mockRejectedValue(new Error('Idempotency key reused with different request body'));

    await expect(
      interceptor.intercept(contextFor({ 'idempotency-key': 'k1' }), handler({})),
    ).rejects.toThrow('different request body');
    expect(response.setHeader).not.toHaveBeenCalled();
  });
});
