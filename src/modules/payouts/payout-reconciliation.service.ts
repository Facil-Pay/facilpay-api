import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  And,
  DataSource,
  In,
  LessThan,
  MoreThanOrEqual,
  Repository,
} from 'typeorm';
import { UserRole } from '../../common/constants/roles';
import {
  LedgerAccount,
  LedgerEntry,
  LedgerReferenceType,
} from '../ledger/ledger-entry.entity';
import {
  InAppNotification,
  InAppNotificationType,
} from '../notifications/in-app-notification.entity';
import {
  OnChainTransaction,
  StellarTransactionLookupService,
} from '../stellar/stellar-transaction-lookup.service';
import { User } from '../users/user.entity';
import {
  PayoutOnChainStatus,
  PayoutReconciliationQueryDto,
  PayoutReconciliationReportDto,
  PayoutReconciliationRowDto,
} from './dto/payout-reconciliation.dto';
import {
  PayoutMismatchType,
  PayoutReconciliationMismatch,
} from './entities/payout-reconciliation-mismatch.entity';
import { Payout, PayoutStatus } from './entities/payout.entity';
import { fromUnits, toUnits } from './payout-amount.util';

/** Multi-sig payouts can legitimately wait this long without a transaction. */
const SUBMITTED_GRACE_MS = 24 * 60 * 60 * 1000;
/** Horizon servers can lag briefly behind the one that accepted a transaction. */
const HORIZON_LAG_MS = 5 * 60 * 1000;
/** Keeps each export batch to a bounded number of Horizon requests. */
const MAX_EXPORT_BATCH = 100;
const MAX_LISTED_MISMATCHES = 10;

@Injectable()
export class PayoutReconciliationService {
  private readonly logger = new Logger(PayoutReconciliationService.name);

  constructor(
    @InjectRepository(Payout)
    private readonly payoutRepo: Repository<Payout>,
    private readonly dataSource: DataSource,
    private readonly transactionLookup: StellarTransactionLookupService,
  ) {}

  async getReport(
    merchantId: string,
    query: PayoutReconciliationQueryDto,
  ): Promise<PayoutReconciliationReportDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [payouts, total] = await this.payoutRepo.findAndCount({
      where: { merchantId, ...createdBetween(query.from, query.to) },
      order: { createdAt: 'ASC', id: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return {
      data: await this.reconcile(merchantId, payouts),
      total,
      page,
      limit,
    };
  }

  /** Flat rows for the `payout_reconciliation` export, oldest first. */
  async *streamExportRows(
    merchantId: string,
    filters: { from?: string; to?: string },
    batchSize: number,
  ): AsyncIterable<Record<string, unknown>[]> {
    const take = Math.min(batchSize, MAX_EXPORT_BATCH);
    const where = { merchantId, ...createdBetween(filters.from, filters.to) };
    for (let skip = 0; ; skip += take) {
      const payouts = await this.payoutRepo.find({
        where,
        order: { createdAt: 'ASC', id: 'ASC' },
        skip,
        take,
      });
      if (payouts.length === 0) return;
      const rows = await this.reconcile(merchantId, payouts);
      yield rows.map(({ ledgerEntry, mismatches, ...row }) => ({
        ...row,
        ledgerEntryId: ledgerEntry?.id ?? null,
        ledgerTransactionId: ledgerEntry?.transactionId ?? null,
        ledgerAmount: ledgerEntry?.amount ?? null,
        mismatches: mismatches.join(';'),
      }));
      if (payouts.length < take) return;
    }
  }

  private async reconcile(
    merchantId: string,
    payouts: Payout[],
  ): Promise<PayoutReconciliationRowDto[]> {
    if (payouts.length === 0) return [];
    const [entries, transactions] = await Promise.all([
      this.dataSource.getRepository(LedgerEntry).find({
        where: {
          merchantId,
          account: LedgerAccount.PAYOUT,
          referenceType: LedgerReferenceType.PAYOUT,
          referenceId: In(payouts.map((payout) => payout.id)),
        },
        order: { createdAt: 'ASC' },
      }),
      this.transactionLookup.findMany(
        payouts.flatMap((payout) => payout.transactionHash ?? []),
      ),
    ]);

    const entriesByPayout = new Map<string, LedgerEntry[]>();
    for (const entry of entries) {
      const group = entriesByPayout.get(entry.referenceId);
      if (group) group.push(entry);
      else entriesByPayout.set(entry.referenceId, [entry]);
    }
    const rows = payouts.map((payout) =>
      buildRow(
        payout,
        entriesByPayout.get(payout.id) ?? [],
        payout.transactionHash
          ? transactions.get(payout.transactionHash)
          : undefined,
      ),
    );

    // A notification problem must not hide the report itself.
    await this.syncMismatches(merchantId, rows).catch((error: unknown) =>
      this.logger.error(
        'Failed to record payout reconciliation mismatches',
        error,
      ),
    );
    return rows;
  }

  /** Stores open mismatches and notifies administrators about new ones. */
  private async syncMismatches(
    merchantId: string,
    rows: PayoutReconciliationRowDto[],
  ): Promise<void> {
    // An unreachable Horizon neither confirms nor clears a problem.
    const checked = rows.filter(
      (row) => row.onChainStatus !== PayoutOnChainStatus.UNKNOWN,
    );
    if (checked.length === 0) return;

    const open = await this.dataSource
      .getRepository(PayoutReconciliationMismatch)
      .find({
        where: { payoutId: In(checked.map((row) => row.payoutId)) },
      });
    const key = (payoutId: string, type: string) => `${payoutId}:${type}`;
    const openKeys = new Set(open.map((item) => key(item.payoutId, item.type)));
    const current = checked.flatMap((row) =>
      row.mismatches.map((type) => ({
        payoutId: row.payoutId,
        merchantId,
        type,
      })),
    );
    const currentKeys = new Set(
      current.map((item) => key(item.payoutId, item.type)),
    );
    const added = current.filter(
      (item) => !openKeys.has(key(item.payoutId, item.type)),
    );
    const resolved = open.filter(
      (item) => !currentKeys.has(key(item.payoutId, item.type)),
    );
    if (added.length === 0 && resolved.length === 0) return;

    await this.dataSource.transaction(async (manager) => {
      if (resolved.length > 0) {
        await manager.delete(
          PayoutReconciliationMismatch,
          resolved.map((item) => item.id),
        );
      }
      if (added.length === 0) return;

      const admins = await manager
        .createQueryBuilder(User, 'user')
        .select('user.id')
        .where(':role = ANY(user.roles)', { role: UserRole.ADMIN })
        .andWhere('user.isActive = true')
        .andWhere('user.deletedAt IS NULL')
        .getMany();
      if (admins.length === 0) {
        // Leave the mismatches unrecorded so a later run can still notify.
        this.logger.warn(
          `${added.length} payout mismatch(es) found but there is no administrator`,
        );
        return;
      }

      // Concurrent reports may insert the same rows; only the winner notifies.
      const inserted = await manager
        .createQueryBuilder()
        .insert()
        .into(PayoutReconciliationMismatch)
        .values(added)
        .orIgnore()
        .returning(['payoutId', 'type'])
        .execute();
      const created = inserted.raw as Array<{ payoutId: string; type: string }>;
      if (created.length === 0) return;

      const listed = created
        .slice(0, MAX_LISTED_MISMATCHES)
        .map((item) => `${item.payoutId} (${item.type})`)
        .join(', ');
      const more = created.length - MAX_LISTED_MISMATCHES;
      await manager.insert(
        InAppNotification,
        admins.map((admin) => ({
          userId: admin.id,
          type: InAppNotificationType.PAYOUT_RECONCILIATION_MISMATCH,
          title: 'Payout reconciliation mismatch',
          body:
            `${created.length} new mismatch(es) for merchant ${merchantId}: ${listed}` +
            (more > 0 ? ` and ${more} more` : ''),
          link: null,
        })),
      );
    });
  }
}

function createdBetween(from?: string, to?: string) {
  const start = from ? new Date(from) : undefined;
  const end = to ? new Date(to) : undefined;
  if (start && end && start >= end) {
    throw new BadRequestException('from must be earlier than to');
  }
  if (start && end)
    return { createdAt: And(MoreThanOrEqual(start), LessThan(end)) };
  if (start) return { createdAt: MoreThanOrEqual(start) };
  if (end) return { createdAt: LessThan(end) };
  return {};
}

function buildRow(
  payout: Payout,
  entries: LedgerEntry[],
  transaction: OnChainTransaction | undefined,
): PayoutReconciliationRowDto {
  const amount = toUnits(payout.amount);
  const ledgerAmount = entries.reduce(
    (sum, entry) => sum + toUnits(entry.amount),
    0n,
  );
  const onChainAmount =
    transaction?.status === 'success'
      ? transaction.transfers
          .filter(
            (transfer) =>
              transfer.destination === payout.destination &&
              transfer.assetCode === payout.currency,
          )
          .reduce((sum, transfer) => sum + toUnits(transfer.amount), 0n)
      : null;

  let onChainStatus = transaction
    ? (transaction.status as PayoutOnChainStatus)
    : PayoutOnChainStatus.NOT_SUBMITTED;
  if (
    onChainStatus === PayoutOnChainStatus.NOT_FOUND &&
    payout.completedAt &&
    Date.now() - payout.completedAt.getTime() < HORIZON_LAG_MS
  ) {
    onChainStatus = PayoutOnChainStatus.UNKNOWN;
  }

  const mismatches = new Set<PayoutMismatchType>();
  const hasTransaction =
    onChainStatus !== PayoutOnChainStatus.NOT_SUBMITTED &&
    onChainStatus !== PayoutOnChainStatus.NOT_FOUND;

  if (payout.status === PayoutStatus.COMPLETED) {
    if (entries.length === 0)
      mismatches.add(PayoutMismatchType.MISSING_LEDGER_ENTRY);
    else if (ledgerAmount !== amount)
      mismatches.add(PayoutMismatchType.WRONG_AMOUNT);
    if (!hasTransaction) mismatches.add(PayoutMismatchType.MISSING_TX);
    if (onChainStatus === PayoutOnChainStatus.FAILED)
      mismatches.add(PayoutMismatchType.FAILED_TX);
    if (onChainAmount !== null && onChainAmount !== amount) {
      mismatches.add(PayoutMismatchType.WRONG_AMOUNT);
    }
  } else if (payout.status === PayoutStatus.SUBMITTED) {
    const since = (payout.submittedAt ?? payout.createdAt).getTime();
    if (!hasTransaction && Date.now() - since > SUBMITTED_GRACE_MS) {
      mismatches.add(PayoutMismatchType.MISSING_TX);
    }
  } else if (onChainStatus === PayoutOnChainStatus.SUCCESS) {
    mismatches.add(PayoutMismatchType.UNEXPECTED_TX);
  }

  return {
    payoutId: payout.id,
    reference: payout.reference,
    status: payout.status,
    amount: payout.amount,
    currency: payout.currency,
    destination: payout.destination,
    ledgerEntry: entries[0]
      ? {
          id: entries[0].id,
          transactionId: entries[0].transactionId,
          amount: fromUnits(ledgerAmount),
          createdAt: entries[0].createdAt,
        }
      : null,
    transactionHash: payout.transactionHash,
    onChainStatus,
    onChainAmount: onChainAmount === null ? null : fromUnits(onChainAmount),
    reconciled:
      payout.status === PayoutStatus.COMPLETED &&
      onChainStatus === PayoutOnChainStatus.SUCCESS &&
      mismatches.size === 0,
    mismatches: [...mismatches],
    createdAt: payout.createdAt,
    completedAt: payout.completedAt,
  };
}
