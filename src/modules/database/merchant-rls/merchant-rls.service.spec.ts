import { BadRequestException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  getMerchantRlsScope,
  runWithMerchantRlsScope,
} from './merchant-rls.context';
import { MerchantRlsService } from './merchant-rls.service';

const MERCHANT_ID = '3f2b8c1e-5d4a-4b6e-9c7f-1a2b3c4d5e6f';

function createService() {
  const manager = { query: jest.fn().mockResolvedValue([]) };
  const dataSource = {
    transaction: jest.fn((work: (m: EntityManager) => Promise<unknown>) =>
      work(manager as unknown as EntityManager),
    ),
  };
  const service = new MerchantRlsService(dataSource as unknown as DataSource);
  return { service, manager, dataSource };
}

describe('MerchantRlsService', () => {
  describe('withMerchant', () => {
    it('sets app.merchant_id transaction-locally before the work runs', async () => {
      const { service, manager } = createService();
      const work = jest.fn().mockResolvedValue('rows');

      await expect(service.withMerchant(MERCHANT_ID, work)).resolves.toBe(
        'rows',
      );

      expect(manager.query).toHaveBeenCalledWith(
        'SELECT set_config($1, $2, true)',
        ['app.merchant_id', MERCHANT_ID],
      );
      expect(work).toHaveBeenCalledWith(manager);
      const setOrder = manager.query.mock.invocationCallOrder[0];
      expect(setOrder).toBeLessThan(work.mock.invocationCallOrder[0]);
    });

    it('rejects a merchantId that is not a UUID before opening a transaction', async () => {
      const { service, dataSource } = createService();

      await expect(
        service.withMerchant("' OR 1=1 --", jest.fn()),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });
  });

  describe('withBypass', () => {
    it('switches to the bypass role inside the transaction', async () => {
      const { service, manager } = createService();
      const work = jest.fn().mockResolvedValue(3);

      await expect(service.withBypass(work)).resolves.toBe(3);

      expect(manager.query).toHaveBeenCalledWith(
        'SET LOCAL ROLE facilpay_rls_bypass',
      );
      expect(work).toHaveBeenCalledWith(manager);
    });

    it('does not set a merchant id', async () => {
      const { service, manager } = createService();

      await service.withBypass(jest.fn());

      expect(manager.query).not.toHaveBeenCalledWith(
        'SELECT set_config($1, $2, true)',
        expect.anything(),
      );
    });
  });
});

describe('merchant RLS context', () => {
  it('exposes the scope only inside runWithMerchantRlsScope', async () => {
    expect(getMerchantRlsScope()).toBeUndefined();

    await runWithMerchantRlsScope({ merchantId: MERCHANT_ID }, async () => {
      await Promise.resolve();
      expect(getMerchantRlsScope()).toEqual({ merchantId: MERCHANT_ID });
    });

    expect(getMerchantRlsScope()).toBeUndefined();
  });

  it('keeps concurrent scopes apart', async () => {
    const other = '11111111-2222-4333-8444-555555555555';
    const seen = await Promise.all([
      runWithMerchantRlsScope({ merchantId: MERCHANT_ID }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return getMerchantRlsScope()?.merchantId;
      }),
      runWithMerchantRlsScope({ merchantId: other }, () =>
        Promise.resolve(getMerchantRlsScope()?.merchantId),
      ),
    ]);

    expect(seen).toEqual([MERCHANT_ID, other]);
  });
});
