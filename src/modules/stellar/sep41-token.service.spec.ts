import * as StellarSdk from '@stellar/stellar-sdk';
import { Sep41TokenService } from './sep41-token.service';
import { PaymentStatus } from '../payments/payment.entity';

describe('Sep41TokenService', () => {
  const contractId = 'CCJZ5DGASBWQXR5MPFCJXMBI333XE5U3FSJTNQU7RIKE3P5GN2K2WYD5';
  const merchantAccountId = StellarSdk.Keypair.random().publicKey();

  const createService = () => {
    const tokenRepository = {
      find: jest.fn(),
      findOne: jest.fn(),
      create: jest.fn((token) => token),
      save: jest.fn(async (token) => token),
    };
    const paymentRepository = {
      findOne: jest.fn(),
      save: jest.fn(async (payment) => payment),
    };
    const configService = {
      get: jest.fn((key: string, defaultValue?: string) => {
        const values: Record<string, string> = {
          STELLAR_NETWORK: 'TESTNET',
          STELLAR_SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
          STELLAR_MERCHANT_ACCOUNT_ID: merchantAccountId,
        };
        return values[key] ?? defaultValue;
      }),
    };
    const service = new Sep41TokenService(
      configService as any,
      tokenRepository as any,
      paymentRepository as any,
    );
    return { service, tokenRepository, paymentRepository };
  };

  it('enables a SEP-41 contract using the symbol and decimals returned by Soroban RPC', async () => {
    const { service, tokenRepository } = createService();
    const rpc = (service as any).rpcServer;
    jest
      .spyOn(rpc, 'simulateTransaction')
      .mockResolvedValueOnce({
        result: { retval: StellarSdk.nativeToScVal('TOK', { type: 'symbol' }) },
      })
      .mockResolvedValueOnce({
        result: { retval: StellarSdk.nativeToScVal(6, { type: 'u32' }) },
      });
    jest
      .spyOn(rpc, 'getAccount')
      .mockResolvedValue(new StellarSdk.Account(merchantAccountId, '0'));
    jest.spyOn(rpc, 'getLatestLedger').mockResolvedValue({
      id: 'latest-ledger',
      sequence: 456,
      protocolVersion: '21',
    });

    await service.enableToken('merchant-1', contractId);

    expect(tokenRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        merchantId: 'merchant-1',
        contractId,
        symbol: 'TOK',
        decimals: 6,
        isEnabled: true,
        lastProcessedLedger: '456',
      }),
    );
    expect(tokenRepository.save).toHaveBeenCalled();
  });

  it('reads the payment memo from the Soroban transaction envelope', async () => {
    const { service } = createService();
    const transaction = new StellarSdk.TransactionBuilder(
      new StellarSdk.Account(merchantAccountId, '1'),
      {
        fee: '100',
        networkPassphrase: StellarSdk.Networks.TESTNET,
      },
    )
      .addOperation(
        StellarSdk.Operation.manageData({
          name: 'reference',
          value: 'order-456',
        }),
      )
      .addMemo(StellarSdk.Memo.text('order-456'))
      .setTimeout(30)
      .build();
    const rpc = (service as any).rpcServer;
    jest.spyOn(rpc, 'getTransaction').mockResolvedValue({
      status: StellarSdk.rpc.Api.GetTransactionStatus.SUCCESS,
      envelopeXdr: StellarSdk.xdr.TransactionEnvelope.fromXDR(
        transaction.toXDR(),
        'base64',
      ),
    } as any);

    await expect(
      (service as any).readTransactionMemo('soroban-transaction-hash'),
    ).resolves.toBe('order-456');
  });

  it('uses the token decimals to convert transfer units before matching payment amount and memo', async () => {
    const { service, tokenRepository, paymentRepository } = createService();
    const token = {
      merchantId: 'merchant-1',
      contractId,
      symbol: 'TOK',
      decimals: 6,
      isEnabled: true,
      lastProcessedLedger: '100',
      cursor: null,
    };
    tokenRepository.find.mockResolvedValue([token]);
    const transfer = {
      contractId: new StellarSdk.Contract(contractId),
      topic: [
        StellarSdk.nativeToScVal('transfer', { type: 'symbol' }),
        StellarSdk.nativeToScVal(StellarSdk.Keypair.random().publicKey(), {
          type: 'address',
        }),
        StellarSdk.nativeToScVal(merchantAccountId, {
          type: 'address',
        }),
      ],
      value: StellarSdk.nativeToScVal(BigInt(1_234_567), {
        type: 'i128',
      }),
      txHash: 'soroban-transaction-hash',
    };
    const rpc = (service as any).rpcServer;
    jest.spyOn(rpc, 'getEvents').mockResolvedValue({
      events: [transfer],
      cursor: '',
      latestLedger: 101,
      latestLedgerCloseTime: '2026-01-01T00:00:00Z',
      oldestLedger: 1,
      oldestLedgerCloseTime: '2025-01-01T00:00:00Z',
    } as any);
    jest
      .spyOn(service as any, 'readTransactionMemo')
      .mockResolvedValue('order-123');
    const payment = {
      id: 'payment-1',
      status: PaymentStatus.PENDING,
      amount: '1.23',
      currency: 'EUR',
      merchantId: 'merchant-1',
      externalReference: 'order-123',
      overpaidAmount: 0,
    };
    paymentRepository.findOne.mockResolvedValue(payment);

    await service.pollTokenTransfers();

    expect(paymentRepository.findOne).toHaveBeenCalledWith({
      where: {
        status: PaymentStatus.PENDING,
        externalReference: 'order-123',
        merchantId: 'merchant-1',
      },
    });
    expect(payment.status).toBe(PaymentStatus.COMPLETED);
    expect(payment.overpaidAmount).toBeCloseTo(0.004567);
    expect(token.lastProcessedLedger).toBe('101');
    expect(paymentRepository.save).toHaveBeenCalledWith(payment);
  });

  it('ignores events from unknown contracts and transfers to another recipient', async () => {
    const { service, tokenRepository, paymentRepository } = createService();
    const token = {
      merchantId: 'merchant-1',
      contractId,
      symbol: 'TOK',
      decimals: 6,
      isEnabled: true,
      lastProcessedLedger: '100',
      cursor: null,
    };
    tokenRepository.find.mockResolvedValue([token]);
    const transferTopic = StellarSdk.nativeToScVal('transfer', {
      type: 'symbol',
    });
    const fromTopic = StellarSdk.nativeToScVal(
      StellarSdk.Keypair.random().publicKey(),
      { type: 'address' },
    );
    const otherRecipient = StellarSdk.nativeToScVal(
      StellarSdk.Keypair.random().publicKey(),
      { type: 'address' },
    );
    const rpc = (service as any).rpcServer;
    jest.spyOn(rpc, 'getEvents').mockResolvedValue({
      events: [
        {
          contractId: new StellarSdk.Contract(
            'CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ',
          ),
          topic: [transferTopic, fromTopic, otherRecipient],
          value: StellarSdk.nativeToScVal(BigInt(1_000_000), {
            type: 'i128',
          }),
          txHash: 'untrusted-event',
        },
        {
          contractId: new StellarSdk.Contract(contractId),
          topic: [transferTopic, fromTopic, otherRecipient],
          value: StellarSdk.nativeToScVal(BigInt(1_000_000), {
            type: 'i128',
          }),
          txHash: 'wrong-recipient',
        },
      ],
      cursor: '',
      latestLedger: 101,
      latestLedgerCloseTime: '2026-01-01T00:00:00Z',
      oldestLedger: 1,
      oldestLedgerCloseTime: '2025-01-01T00:00:00Z',
    } as any);

    await service.pollTokenTransfers();

    expect(paymentRepository.findOne).not.toHaveBeenCalled();
  });

  it('does not request events for disabled tokens', async () => {
    const { service, tokenRepository } = createService();
    const getEvents = jest.spyOn((service as any).rpcServer, 'getEvents');
    tokenRepository.find.mockResolvedValue([]);

    await service.pollTokenTransfers();

    expect(tokenRepository.find).toHaveBeenCalledWith({
      where: { isEnabled: true },
    });
    expect(getEvents).not.toHaveBeenCalled();
  });
});
