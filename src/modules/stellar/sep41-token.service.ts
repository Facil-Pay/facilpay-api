import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as StellarSdk from '@stellar/stellar-sdk';
import { Repository } from 'typeorm';
import { Payment, PaymentStatus } from '../payments/payment.entity';
import { Sep41Token } from './entities/sep41-token.entity';
import { SingletonCron } from '../cron/singleton-cron.decorator';

interface SorobanEvent {
  contractId?: StellarSdk.Contract;
  topic: StellarSdk.xdr.ScVal[];
  value: StellarSdk.xdr.ScVal;
  txHash: string;
}

@Injectable()
export class Sep41TokenService implements OnModuleInit {
  private readonly logger = new Logger(Sep41TokenService.name);
  private readonly rpcServer: StellarSdk.rpc.Server;
  private readonly merchantAccountId: string;
  private readonly networkPassphrase: string;
  private polling = false;

  constructor(
    private readonly configService: ConfigService,
    @InjectRepository(Sep41Token)
    private readonly tokenRepository: Repository<Sep41Token>,
    @InjectRepository(Payment)
    private readonly paymentRepository: Repository<Payment>,
  ) {
    const isPublic =
      this.configService.get<string>('STELLAR_NETWORK') === 'PUBLIC';
    const defaultRpcUrl = isPublic
      ? 'https://soroban-rpc.mainnet.stellar.org'
      : 'https://soroban-testnet.stellar.org';
    this.rpcServer = new StellarSdk.rpc.Server(
      this.configService.get<string>('STELLAR_SOROBAN_RPC_URL', defaultRpcUrl),
    );
    this.merchantAccountId =
      this.configService.get<string>('STELLAR_MERCHANT_ACCOUNT_ID') ?? '';
    this.networkPassphrase = isPublic
      ? StellarSdk.Networks.PUBLIC
      : StellarSdk.Networks.TESTNET;
  }

  onModuleInit(): void {
    if (!this.merchantAccountId) {
      this.logger.warn(
        'STELLAR_MERCHANT_ACCOUNT_ID not set — Soroban event polling disabled',
      );
    }
  }

  async listTokens(merchantId: string): Promise<Sep41Token[]> {
    return this.tokenRepository.find({
      where: { merchantId },
      order: { createdAt: 'ASC' },
    });
  }

  async enableToken(
    merchantId: string,
    contractId: string,
  ): Promise<Sep41Token> {
    if (!StellarSdk.StrKey.isValidContract(contractId)) {
      throw new BadRequestException('Invalid Soroban contract ID');
    }

    const [symbol, decimals, latestLedger] = await Promise.all([
      this.readTokenValue(contractId, 'symbol'),
      this.readTokenValue(contractId, 'decimals'),
      this.rpcServer.getLatestLedger(),
    ]);

    if (
      typeof symbol !== 'string' ||
      !/^[A-Za-z0-9._-]{1,12}$/.test(symbol) ||
      typeof decimals !== 'number' ||
      !Number.isInteger(decimals) ||
      decimals < 0 ||
      decimals > 18
    ) {
      throw new BadRequestException(
        'Contract does not expose valid SEP-41 symbol and decimals values',
      );
    }

    let token = await this.tokenRepository.findOne({
      where: { merchantId, contractId },
    });
    if (!token) {
      token = this.tokenRepository.create({
        merchantId,
        contractId,
        symbol,
        decimals,
        isEnabled: true,
        lastProcessedLedger: String(latestLedger.sequence),
        cursor: null,
      });
    } else {
      token.symbol = symbol;
      token.decimals = decimals;
      token.isEnabled = true;
      token.lastProcessedLedger = String(latestLedger.sequence);
      token.cursor = null;
    }
    return this.tokenRepository.save(token);
  }

  async disableToken(merchantId: string, contractId: string): Promise<void> {
    const token = await this.tokenRepository.findOne({
      where: { merchantId, contractId },
    });
    if (!token) {
      throw new NotFoundException('SEP-41 token not found');
    }
    token.isEnabled = false;
    await this.tokenRepository.save(token);
  }

  @SingletonCron('*/10 * * * * *')
  async pollTokenTransfers(): Promise<void> {
    if (this.polling || !this.merchantAccountId) return;
    this.polling = true;
    try {
      const tokens = await this.tokenRepository.find({
        where: { isEnabled: true },
      });
      for (const token of tokens) {
        await this.pollToken(token);
      }
    } catch (error) {
      this.logger.error(
        `Failed to poll SEP-41 token events: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.polling = false;
    }
  }

  private async pollToken(token: Sep41Token): Promise<void> {
    const transferTopic = StellarSdk.nativeToScVal('transfer', {
      type: 'symbol',
    }).toXDR('base64');
    const recipientTopic = StellarSdk.nativeToScVal(this.merchantAccountId, {
      type: 'address',
    }).toXDR('base64');
    const request = token.cursor
      ? {
          filters: [
            {
              type: 'contract' as const,
              contractIds: [token.contractId],
              topics: [[transferTopic, '*', recipientTopic]],
            },
          ],
          cursor: token.cursor,
          limit: 100,
        }
      : {
          startLedger: Number(token.lastProcessedLedger) + 1,
          filters: [
            {
              type: 'contract' as const,
              contractIds: [token.contractId],
              topics: [[transferTopic, '*', recipientTopic]],
            },
          ],
          limit: 100,
        };
    const response = await this.rpcServer.getEvents({
      ...request,
    });

    for (const event of response.events as unknown as SorobanEvent[]) {
      if (event.contractId?.contractId() !== token.contractId) continue;
      await this.processTransfer(token, event);
    }

    if (response.cursor) {
      token.cursor = response.cursor;
    } else {
      token.cursor = null;
      token.lastProcessedLedger = String(response.latestLedger);
    }
    await this.tokenRepository.save(token);
  }

  private async processTransfer(
    token: Sep41Token,
    event: SorobanEvent,
  ): Promise<void> {
    if (
      event.topic.length < 3 ||
      StellarSdk.scValToNative(event.topic[0]) !== 'transfer' ||
      StellarSdk.scValToNative(event.topic[2]) !== this.merchantAccountId
    ) {
      return;
    }

    const rawAmount = StellarSdk.scValToNative(event.value);
    const amount = this.toTokenAmount(rawAmount, token.decimals);
    if (amount === null) return;

    const memo = await this.readTransactionMemo(event.txHash);
    if (!memo) return;

    const payment = await this.paymentRepository.findOne({
      where: {
        status: PaymentStatus.PENDING,
        externalReference: memo,
        merchantId: token.merchantId,
      },
    });
    if (!payment || amount < Number(payment.amount) - 0.001) {
      return;
    }

    const overpaid = amount - Number(payment.amount);
    payment.status = PaymentStatus.COMPLETED;
    if (!payment.externalReference) payment.externalReference = event.txHash;
    if (overpaid > 0.001) {
      payment.overpaidAmount = overpaid;
    }
    await this.paymentRepository.save(payment);
    this.logger.log(
      { paymentId: payment.id, transactionHash: event.txHash },
      'Payment auto-confirmed via SEP-41 token transfer',
    );
  }

  private async readTransactionMemo(
    transactionHash: string,
  ): Promise<string | null> {
    const transactionResult =
      await this.rpcServer.getTransaction(transactionHash);
    if (
      transactionResult.status !==
      StellarSdk.rpc.Api.GetTransactionStatus.SUCCESS
    ) {
      return null;
    }
    const envelopeXdr = transactionResult.envelopeXdr;
    const transactionEnvelope = StellarSdk.TransactionBuilder.fromXDR(
      envelopeXdr.toXDR('base64'),
      this.networkPassphrase,
    );
    const stellarTransaction =
      transactionEnvelope instanceof StellarSdk.FeeBumpTransaction
        ? transactionEnvelope.innerTransaction
        : transactionEnvelope;
    const memo = stellarTransaction.memo;
    if (!memo || memo.type === 'none' || !memo.value) return null;
    return typeof memo.value === 'string'
      ? memo.value
      : memo.value.toString('utf8');
  }

  private async readTokenValue(
    contractId: string,
    method: 'symbol' | 'decimals',
  ): Promise<unknown> {
    if (!this.merchantAccountId) {
      throw new BadRequestException(
        'STELLAR_MERCHANT_ACCOUNT_ID is required to enable Soroban tokens',
      );
    }
    const sourceAccount = await this.rpcServer.getAccount(
      this.merchantAccountId,
    );
    const transaction = new StellarSdk.TransactionBuilder(sourceAccount, {
      fee: '100',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(new StellarSdk.Contract(contractId).call(method))
      .setTimeout(30)
      .build();
    const simulation = await this.rpcServer.simulateTransaction(transaction);
    if (
      StellarSdk.rpc.Api.isSimulationError(simulation) ||
      !simulation.result?.retval
    ) {
      throw new BadRequestException(
        `Unable to read SEP-41 ${method}() from contract`,
      );
    }
    return StellarSdk.scValToNative(simulation.result.retval);
  }

  private toTokenAmount(value: unknown, decimals: number): number | null {
    if (
      (typeof value !== 'bigint' &&
        typeof value !== 'number' &&
        typeof value !== 'string') ||
      !/^\d+$/.test(String(value))
    ) {
      return null;
    }
    const raw = BigInt(value);
    const digits = raw.toString().padStart(decimals + 1, '0');
    const amount =
      decimals === 0
        ? digits
        : `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
    const parsed = Number(amount);
    return Number.isFinite(parsed) ? parsed : null;
  }
}
