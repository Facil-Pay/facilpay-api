import { AsyncLocalStorage } from 'async_hooks';

export interface MerchantRlsScope {
  merchantId?: string;
  /** Admin and background jobs that need to see every merchant's rows. */
  bypass?: boolean;
}

const storage = new AsyncLocalStorage<MerchantRlsScope>();

/** Runs `fn` with the given merchant scope visible to `getMerchantRlsScope`. */
export function runWithMerchantRlsScope<T>(
  scope: MerchantRlsScope,
  fn: () => T,
): T {
  return storage.run(scope, fn);
}

/** Returns the scope of the current request or job, if one was set. */
export function getMerchantRlsScope(): MerchantRlsScope | undefined {
  return storage.getStore();
}
