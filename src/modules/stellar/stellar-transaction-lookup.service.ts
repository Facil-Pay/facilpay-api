import { Injectable, Logger } from '@nestjs/common';
import { StellarHorizonClientService } from './stellar-horizon-client.service';

export type OnChainLookupStatus =
  | 'success'
  | 'failed'
  | 'not_found'
  | 'unknown';

export interface OnChainTransfer {
  destination: string;
  assetCode: string;
  amount: string;
}

export interface OnChainTransaction {
  hash: string;
  /** `unknown` means Horizon could not be reached; the transaction may exist. */
  status: OnChainLookupStatus;
  transfers: OnChainTransfer[];
}

/** Horizon has no multi-hash endpoint, so this many requests run at once. */
const BATCH_SIZE = 10;
const CACHE_MAX = 10_000;
/** Applied transactions never change. */
const SETTLED_TTL_MS = 24 * 60 * 60 * 1000;
const NOT_FOUND_TTL_MS = 60 * 1000;
const MAX_OPERATIONS_PER_TRANSACTION = 100;

interface HorizonOperation {
  type: string;
  transaction_successful: boolean;
  to?: string;
  account?: string;
  amount?: string;
  starting_balance?: string;
  asset?: string;
  asset_type?: string;
  asset_code?: string;
  claimants?: Array<{ destination: string }>;
}

@Injectable()
export class StellarTransactionLookupService {
  private readonly logger = new Logger(StellarTransactionLookupService.name);
  private readonly cache = new Map<
    string,
    { expiresAt: number; transaction: OnChainTransaction }
  >();

  constructor(private readonly horizonClient: StellarHorizonClientService) {}

  /** Looks up transactions by hash, one Horizon request per uncached hash. */
  async findMany(hashes: string[]): Promise<Map<string, OnChainTransaction>> {
    const found = new Map<string, OnChainTransaction>();
    const pending: string[] = [];
    const now = Date.now();
    for (const hash of new Set(hashes)) {
      const cached = this.cache.get(hash);
      if (cached && cached.expiresAt > now) {
        found.set(hash, cached.transaction);
      } else {
        this.cache.delete(hash);
        pending.push(hash);
      }
    }

    for (let start = 0; start < pending.length; start += BATCH_SIZE) {
      const batch = await Promise.all(
        pending
          .slice(start, start + BATCH_SIZE)
          .map((hash) => this.fetch(hash)),
      );
      for (const transaction of batch) {
        found.set(transaction.hash, transaction);
        this.remember(transaction);
      }
    }
    return found;
  }

  private async fetch(hash: string): Promise<OnChainTransaction> {
    try {
      // Operations carry both the transfer details and the transaction result,
      // so one request answers everything.
      const page = await this.horizonClient
        .getHealthyServer()
        .operations()
        .forTransaction(hash)
        .includeFailed(true)
        .limit(MAX_OPERATIONS_PER_TRANSACTION)
        .call();
      const operations = page.records as unknown as HorizonOperation[];
      this.horizonClient.recordSuccess();
      if (operations.length === 0)
        return { hash, status: 'not_found', transfers: [] };
      return {
        hash,
        status: operations.every(
          (operation) => operation.transaction_successful,
        )
          ? 'success'
          : 'failed',
        transfers: operations.flatMap(toTransfer),
      };
    } catch (error) {
      if (
        (error as { response?: { status?: number } })?.response?.status === 404
      ) {
        return { hash, status: 'not_found', transfers: [] };
      }
      this.horizonClient.recordFailure();
      this.logger.warn(
        `Horizon lookup failed for ${hash}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { hash, status: 'unknown', transfers: [] };
    }
  }

  private remember(transaction: OnChainTransaction): void {
    if (transaction.status === 'unknown') return;
    if (this.cache.size >= CACHE_MAX) {
      this.cache.delete(this.cache.keys().next().value!);
    }
    const ttl =
      transaction.status === 'not_found' ? NOT_FOUND_TTL_MS : SETTLED_TTL_MS;
    this.cache.set(transaction.hash, {
      expiresAt: Date.now() + ttl,
      transaction,
    });
  }
}

function toTransfer(operation: HorizonOperation): OnChainTransfer[] {
  switch (operation.type) {
    case 'payment':
    case 'path_payment_strict_send':
    case 'path_payment_strict_receive':
      return [
        {
          destination: operation.to ?? '',
          assetCode:
            operation.asset_type === 'native'
              ? 'XLM'
              : (operation.asset_code ?? ''),
          amount: operation.amount ?? '0',
        },
      ];
    case 'create_account':
      return [
        {
          destination: operation.account ?? '',
          assetCode: 'XLM',
          amount: operation.starting_balance ?? '0',
        },
      ];
    // Sent instead of a payment when the recipient has no trustline. The sender
    // is usually a second claimant, so the balance is listed for each of them.
    case 'create_claimable_balance':
      return (operation.claimants ?? []).map(({ destination }) => ({
        destination,
        assetCode:
          operation.asset === 'native'
            ? 'XLM'
            : (operation.asset ?? '').split(':')[0],
        amount: operation.amount ?? '0',
      }));
    default:
      return [];
  }
}
