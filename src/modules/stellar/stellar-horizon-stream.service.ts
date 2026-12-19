import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as StellarSdk from '@stellar/stellar-sdk';
import { Payment, PaymentStatus } from '../payments/payment.entity';
import {
  PaymentAttempt,
  PaymentAttemptOutcome,
} from '../payments/payment-attempt.entity';
import { StellarHorizonClientService } from './stellar-horizon-client.service';
import { UnmatchedTransactionsService } from '../unmatched-transactions/unmatched-transactions.service';

@Injectable()
export class StellarHorizonStreamService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StellarHorizonStreamService.name);
  private readonly merchantAccountId: string;
  private streamClose: (() => void) | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private isDestroyed = false;
  private _connected = false;

  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private currentDelayMs: number;
  private failureCount = 0;
  private lastCursor = 'now';

  constructor(
    private readonly configService: ConfigService,
    @InjectRepository(Payment)
    private readonly paymentRepository: Repository<Payment>,
    @InjectRepository(PaymentAttempt)
    private readonly paymentAttemptRepository: Repository<PaymentAttempt>,
    private readonly horizonClientService: StellarHorizonClientService,
    private readonly unmatchedTransactionsService: UnmatchedTransactionsService,
  ) {
    this.merchantAccountId =
      this.configService.get<string>('STELLAR_MERCHANT_ACCOUNT_ID') || '';
    this.baseDelayMs = this.configService.get<number>('STELLAR_RECONNECT_BASE_DELAY_MS', 1000);
    this.maxDelayMs = this.configService.get<number>('STELLAR_RECONNECT_MAX_DELAY_MS', 60000);
    this.currentDelayMs = this.baseDelayMs;
  }

  onModuleInit(): void {
    if (!this.merchantAccountId) {
      this.logger.warn(
        'STELLAR_MERCHANT_ACCOUNT_ID not set — Horizon SSE stream disabled',
      );
      return;
    }
    this.startStream();
  }

  onModuleDestroy(): void {
    this.isDestroyed = true;
    this.closeStream();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  get connected(): boolean {
    return this._connected;
  }

  private startStream(): void {
    try {
      const server = this.horizonClientService.getHealthyServer();
      const close = server
        .payments()
        .forAccount(this.merchantAccountId)
        .cursor(this.lastCursor)
        .stream({
          onmessage: (record: any) => void this.handleRecord(record),
          onerror: (error: any) => {
            this._connected = false;
            this.logger.error(
              { err: error instanceof Error ? error : new Error(String(error)) },
              'Horizon SSE stream error — scheduling reconnect',
            );
            this.closeStream();
            this.scheduleReconnect();
          },
        }) as unknown as () => void;

      this.streamClose = close;
      this._connected = true;
      this.failureCount = 0;
      this.currentDelayMs = this.baseDelayMs;
      this.logger.log(
        `Horizon SSE stream started for account ${this.merchantAccountId}`,
      );
    } catch (error) {
      this._connected = false;
      this.logger.error(
        { err: error instanceof Error ? error : new Error(String(error)) },
        'Failed to start Horizon SSE stream — scheduling reconnect',
      );
      this.scheduleReconnect();
    }
  }

  private closeStream(): void {
    if (this.streamClose) {
      try {
        this.streamClose();
      } catch {
        // ignore close errors
      }
      this.streamClose = null;
    }
    this._connected = false;
  }

  private scheduleReconnect(): void {
    if (this.isDestroyed) return;
    const jitter = Math.random() * this.currentDelayMs;
    const delay = Math.min(this.currentDelayMs + jitter, this.maxDelayMs);
    this.failureCount += 1;
    this.currentDelayMs = Math.min(this.baseDelayMs * 2 ** this.failureCount, this.maxDelayMs);
    this.reconnectTimer = setTimeout(() => {
      if (!this.isDestroyed) {
        this.logger.log('Reconnecting to Horizon SSE stream...');
        this.startStream();
      }
    }, delay);
  }

  private async handleRecord(record: any): Promise<void> {
    if (record.type !== 'payment') return;

    // Update cursor for stream resumption
    this.lastCursor = record.paging_token || this.lastCursor;

    const destination: string = record.to ?? '';
    if (destination !== this.merchantAccountId) return;

    const amount: string = record.amount ?? '0';
    const amountNum = parseFloat(amount);
    if (isNaN(amountNum)) return;

    const txHash: string = record.transaction_hash ?? record.id;
    const asset: string = record.asset_code
      ? record.asset_issuer
        ? `${record.asset_code}:${record.asset_issuer}`
        : record.asset_code
      : 'XLM';

    // Muxed accounts are matched first: the embedded uint64 ID identifies the
    // payment without requiring the payer to include a memo.
    const muxedId =
      record.to_muxed_id !== undefined && record.to_muxed_id !== null
        ? String(record.to_muxed_id)
        : null;

    if (muxedId) {
      const muxedPayment = await this.findPendingByMuxedId(muxedId);
      if (muxedPayment) {
        // The muxed ID unambiguously identifies this payment. If it is
        // underpaid we stop here rather than resolving a different payment
        // through the memo fallback.
        if (this.isUnderpaid(muxedPayment, amountNum)) {
          this.logger.warn(
            {
              expected: Number(muxedPayment.amount),
              received: amountNum,
              muxedId,
            },
            'Muxed account matched but amount underpaid — transaction not auto-confirmed',
          );
          await this.recordAttempt({
            paymentId: muxedPayment.id,
            txHash,
            asset,
            amount,
            outcome: PaymentAttemptOutcome.REJECTED,
            reason: 'underpaid',
          });
          return;
        }
        await this.recordAttempt({
          paymentId: muxedPayment.id,
          txHash,
          asset,
          amount,
          outcome: PaymentAttemptOutcome.MATCHED,
          reason: null,
        });
        await this.confirmPayment(muxedPayment, txHash);
        return;
      }
      this.logger.warn(
        { muxedId, hash: record.transaction_hash },
        'Muxed ID did not match any pending payment — falling back to memo',
      );
    }

    const memo = await this.fetchMemo(record);
    const payment = await this.findMatch(amountNum, memo);

    if (payment) {
      await this.recordAttempt({
        paymentId: payment.id,
        txHash,
        asset,
        amount,
        outcome: PaymentAttemptOutcome.MATCHED,
        reason: null,
      });
      await this.confirmPayment(payment, txHash);
    } else {
      // If a pending payment exists for this memo but was rejected (e.g.
      // underpaid), record the rejected attempt against that payment.
      const rejectedPayment = await this.findRejectedCandidate(amountNum, memo);
      if (rejectedPayment) {
        await this.recordAttempt({
          paymentId: rejectedPayment.id,
          txHash,
          asset,
          amount,
          outcome: PaymentAttemptOutcome.REJECTED,
          reason: 'underpaid',
        });
      }
      this.logger.warn(
        {
          amount,
          memo,
          muxedId,
          hash: record.transaction_hash,
          from: record.from,
        },
        'Unmatched Stellar transaction — no pending payment found for muxed ID or amount+memo',
      );

      // Store for manual reconciliation
      await this.unmatchedTransactionsService.store({
        transactionHash: record.transaction_hash ?? record.id,
        fromAddress: record.from ?? '',
        amount,
        assetCode: record.asset_code ?? 'XLM',
        memo,
      });
    }
  }

  private async fetchMemo(record: any): Promise<string | null> {
    try {
      const tx = await record.transaction();
      return tx.memo ?? null;
    } catch {
      this.logger.warn(
        { hash: record.transaction_hash },
        'Could not fetch transaction memo — cannot fall back to memo matching',
      );
      return null;
    }
  }

  private findPendingByMuxedId(muxedId: string): Promise<Payment | null> {
    return this.paymentRepository.findOne({
      where: {
        status: PaymentStatus.PENDING,
        muxedId,
      },
    });
  }

  private isUnderpaid(payment: Payment, received: number): boolean {
    return received < Number(payment.amount) - 0.001;
  }

  private async findRejectedCandidate(
    amountNum: number,
    memo: string | null,
  ): Promise<Payment | null> {
    if (!memo) return null;

    const payment = await this.paymentRepository.findOne({
      where: {
        status: PaymentStatus.PENDING,
        externalReference: memo,
      },
    });

    if (!payment) return null;

    if (this.isUnderpaid(payment, amountNum)) {
      return payment;
    }

    return null;
  }

  private async recordAttempt(params: {
    paymentId: string;
    txHash: string;
    asset: string;
    amount: string;
    outcome: PaymentAttemptOutcome;
    reason: string | null;
  }): Promise<void> {
    try {
      await this.paymentAttemptRepository
        .createQueryBuilder()
        .insert()
        .into(PaymentAttempt)
        .values({
          paymentId: params.paymentId,
          txHash: params.txHash,
          asset: params.asset,
          amount: params.amount,
          outcome: params.outcome,
          reason: params.reason,
        })
        .orIgnore()
        .execute();
    } catch (error) {
      this.logger.error(
        {
          err: error instanceof Error ? error : new Error(String(error)),
          paymentId: params.paymentId,
          txHash: params.txHash,
        },
        'Failed to record payment attempt from Horizon stream',
      );
    }
  }

  private async findMatch(
    amountNum: number,
    memo: string | null,
  ): Promise<Payment | null> {
    if (!memo) return null;

    const payment = await this.paymentRepository.findOne({
      where: {
        status: PaymentStatus.PENDING,
        externalReference: memo,
      },
    });

    if (!payment) return null;

    if (this.isUnderpaid(payment, amountNum)) {
      this.logger.warn(
        { expected: Number(payment.amount), received: amountNum, memo },
        'Memo matched but amount underpaid — transaction not auto-confirmed',
      );
      return null;
    }

    return payment;
  }

  private async confirmPayment(
    payment: Payment,
    transactionHash: string,
  ): Promise<void> {
    try {
      const received = Number(payment.receivedAmount ?? payment.amount);
      const expected = Number(payment.amount);
      const overpaid = received - expected;

      payment.status = PaymentStatus.COMPLETED;
      if (!payment.externalReference) {
        payment.externalReference = transactionHash;
      }

      if (overpaid > 0.001) {
        payment.overpaidAmount = overpaid;
        this.logger.warn(
          { paymentId: payment.id, expected, received, overpaid },
          'Overpayment detected on Stellar payment',
        );
      }

      await this.paymentRepository.save(payment);
      this.logger.log(
        { paymentId: payment.id, transactionHash },
        'Payment auto-confirmed via Horizon SSE stream',
      );
    } catch (error) {
      this.logger.error(
        {
          err: error instanceof Error ? error : new Error(String(error)),
          paymentId: payment.id,
          transactionHash,
        },
        'Failed to auto-confirm payment from Horizon stream',
      );
    }
  }
}
