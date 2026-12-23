import { SetMetadata } from '@nestjs/common';

export const MAX_BATCH_REQUESTS = 20;
export const BATCH_THROTTLE_KEY = 'batchThrottle';

/** Makes MerchantThrottlerGuard charge a handler once per sub-request. */
export const ThrottleAsBatch = () => SetMetadata(BATCH_THROTTLE_KEY, true);

export interface BatchContext {
  /** The batch call itself carried a valid request signature. */
  signatureVerified: boolean;
}

// Keyed by the request object, so clients cannot forge a context through headers.
const contexts = new WeakMap<object, BatchContext>();

export function setBatchContext(request: object, context: BatchContext): void {
  contexts.set(request, context);
}

/** Returns the context of a batch sub-request, or undefined for a direct request. */
export function getBatchContext(request: object): BatchContext | undefined {
  return contexts.get(request);
}

/** Rate-limit cost of a batch body. Runs before validation, so the input is untrusted. */
export function countBatchRequests(body: unknown): number {
  const requests = (body as { requests?: unknown } | null | undefined)
    ?.requests;
  if (!Array.isArray(requests)) return 1;
  return Math.min(Math.max(requests.length, 1), MAX_BATCH_REQUESTS);
}
