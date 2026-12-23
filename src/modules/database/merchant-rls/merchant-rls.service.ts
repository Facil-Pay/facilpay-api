import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MERCHANT_RLS_SETTING = 'app.merchant_id';
export const MERCHANT_RLS_BYPASS_ROLE = 'facilpay_rls_bypass';

/**
 * Runs database work inside a transaction whose row-level security context is set,
 * so the `merchant_isolation` policies (see migration 1795600000000) apply to it.
 */
@Injectable()
export class MerchantRlsService {
  constructor(private readonly dataSource: DataSource) {}

  /** Runs `work` in a transaction where only rows for `merchantId` are visible. */
  async withMerchant<T>(
    merchantId: string,
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    if (!UUID_PATTERN.test(merchantId)) {
      throw new BadRequestException('merchantId must be a UUID');
    }
    return this.dataSource.transaction(async (manager) => {
      // set_config(..., true) is transaction-local, so the setting cannot leak to other requests.
      await manager.query('SELECT set_config($1, $2, true)', [
        MERCHANT_RLS_SETTING,
        merchantId,
      ]);
      return work(manager);
    });
  }

  /** Runs `work` as the bypass role for admin and background jobs. */
  async withBypass<T>(
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query(`SET LOCAL ROLE ${MERCHANT_RLS_BYPASS_ROLE}`);
      return work(manager);
    });
  }
}
