import { StellarTransactionLookupService } from './stellar-transaction-lookup.service';

describe('StellarTransactionLookupService', () => {
  function setup(respond: (hash: string) => Promise<unknown>) {
    let active = 0;
    const stats = { calls: 0, peak: 0 };
    const client = {
      recordSuccess: jest.fn(),
      recordFailure: jest.fn(),
      getHealthyServer: () => ({
        operations: () => {
          let hash = '';
          const builder: any = {
            forTransaction: (value: string) => {
              hash = value;
              return builder;
            },
            includeFailed: () => builder,
            limit: () => builder,
            call: async () => {
              stats.calls++;
              stats.peak = Math.max(stats.peak, ++active);
              await new Promise((resolve) => setImmediate(resolve));
              active--;
              return respond(hash);
            },
          };
          return builder;
        },
      }),
    };
    return {
      service: new StellarTransactionLookupService(client as any),
      stats,
    };
  }
  const payment = (ok = true) => ({
    records: [
      {
        type: 'payment',
        transaction_successful: ok,
        to: 'G1',
        amount: '5.0000000',
        asset_type: 'credit_alphanum4',
        asset_code: 'USDC',
      },
    ],
  });

  it('deduplicates, limits concurrency and caches settled transactions', async () => {
    const { service, stats } = setup(async () => payment());
    const hashes = Array.from({ length: 25 }, (_, i) => `h${i}`);
    const found = await service.findMany([...hashes, 'h0']);
    expect(found.get('h0')).toEqual({
      hash: 'h0',
      status: 'success',
      transfers: [
        { destination: 'G1', assetCode: 'USDC', amount: '5.0000000' },
      ],
    });
    expect(stats).toEqual({ calls: 25, peak: 10 });
    await service.findMany(hashes);
    expect(stats.calls).toBe(25);
  });

  it('tells failed, missing and unreachable apart, and never caches the last', async () => {
    const { service, stats } = setup(async (hash) => {
      if (hash === 'failed') return payment(false);
      throw hash === 'missing'
        ? { response: { status: 404 } }
        : new Error('timeout');
    });
    const found = await service.findMany(['failed', 'missing', 'down']);
    expect([...found.values()].map((item) => item.status)).toEqual([
      'failed',
      'not_found',
      'unknown',
    ]);
    await service.findMany(['failed', 'missing', 'down']);
    expect(stats.calls).toBe(4);
  });
});
