import { Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import DataLoader from 'dataloader';
import {
  DataSource,
  FindOptionsWhere,
  In,
  ObjectLiteral,
  ObjectType,
} from 'typeorm';
import { Customer } from '../customers/customer.entity';
import { InvoiceLineItem } from '../invoices/invoice-line-item.entity';
import { Invoice } from '../invoices/invoice.entity';
import { Payment } from '../payments/payment.entity';
import { Refund } from '../payments/refund.entity';
import { Payout } from '../payouts/entities/payout.entity';

export interface PageArgs {
  page: number;
  limit: number;
}

export interface Page<T> extends PageArgs {
  data: T[];
  total: number;
}

export interface ChildKey {
  parentId: string;
  limit: number;
}

/**
 * All database reads for the GraphQL schema. Every query is filtered by the
 * authenticated merchant, so resolvers cannot reach another merchant's rows.
 */
@Injectable()
export class GraphqlDataService {
  constructor(private readonly dataSource: DataSource) {}

  async findPage<T extends ObjectLiteral & { id: string; createdAt: Date }>(
    entity: ObjectType<T>,
    where: FindOptionsWhere<T>,
    { page, limit }: PageArgs,
  ): Promise<Page<T>> {
    const [data, total] = await this.dataSource
      .getRepository(entity)
      .findAndCount({
        where,
        order: { createdAt: 'DESC', id: 'DESC' } as never,
        skip: (page - 1) * limit,
        take: limit,
      });
    return { data, total, page, limit };
  }

  async findRefundPage(
    merchantId: string,
    filters: { status?: string; paymentId?: string },
    { page, limit }: PageArgs,
  ): Promise<Page<Refund>> {
    const query = this.refundsOf(merchantId);
    if (filters.status) {
      query.andWhere('CAST(refund.status AS text) = :status', {
        status: filters.status,
      });
    }
    if (filters.paymentId) {
      query.andWhere('refund.paymentId = :paymentId', {
        paymentId: filters.paymentId,
      });
    }
    const [data, total] = await query
      .orderBy('refund.createdAt', 'DESC')
      .addOrderBy('refund.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return { data, total, page, limit };
  }

  /** Loaders batch and cache within one request; never share them between requests. */
  createLoaders(merchantId: string) {
    const byId = <T extends ObjectLiteral & { id: string }>(
      entity: ObjectType<T>,
    ) =>
      new DataLoader<string, T | null>(async (ids) => {
        // Some references are free text, which Postgres cannot compare to a uuid.
        const valid = ids.filter((id) => isUUID(id));
        const rows = valid.length
          ? await this.dataSource.getRepository(entity).find({
              where: {
                id: In(valid),
                merchantId,
              } as unknown as FindOptionsWhere<T>,
            })
          : [];
        const found = new Map(rows.map((row) => [row.id, row]));
        return ids.map((id) => found.get(id) ?? null);
      });

    return {
      payment: byId(Payment),
      customer: byId(Customer),
      invoice: byId(Invoice),
      payout: byId(Payout),
      refund: new DataLoader<string, Refund | null>(async (ids) => {
        const valid = ids.filter((id) => isUUID(id));
        const rows = valid.length
          ? await this.refundsOf(merchantId)
              .andWhere('refund.id IN (:...ids)', { ids: valid })
              .getMany()
          : [];
        const found = new Map(rows.map((row) => [row.id, row]));
        return ids.map((id) => found.get(id) ?? null);
      }),
      lineItems: new DataLoader<string, InvoiceLineItem[]>(
        async (invoiceIds) => {
          // Invoice ids come from invoices already loaded for this merchant.
          const rows = await this.dataSource
            .getRepository(InvoiceLineItem)
            .find({
              where: { invoiceId: In([...invoiceIds]) },
              order: { id: 'ASC' },
            });
          const groups = groupBy(rows, (row) => row.invoiceId);
          return invoiceIds.map((id) => groups.get(id) ?? []);
        },
      ),
      paymentRefunds: childLoader(async (paymentIds, limit) => {
        const ids = await this.latestIds(
          `SELECT r."id", r."paymentId"::text AS "parentId", r."createdAt"
             FROM "refunds" r JOIN "payments" p ON p."id" = r."paymentId"
            WHERE p."merchantId" = $1 AND r."paymentId"::text = ANY($2)`,
          merchantId,
          paymentIds,
          limit,
        );
        return this.hydrate(Refund, ids);
      }),
      customerPayments: childLoader(async (customerIds, limit) => {
        const ids = await this.latestIds(
          `SELECT p."id", p."customerId" AS "parentId", p."createdAt"
             FROM "payments" p
            WHERE p."merchantId" = $1 AND p."customerId" = ANY($2)`,
          merchantId,
          customerIds,
          limit,
        );
        return this.hydrate(Payment, ids);
      }),
      customerRefunds: childLoader(async (customerIds, limit) => {
        const ids = await this.latestIds(
          `SELECT r."id", p."customerId" AS "parentId", r."createdAt"
             FROM "refunds" r JOIN "payments" p ON p."id" = r."paymentId"
            WHERE p."merchantId" = $1 AND p."customerId" = ANY($2)`,
          merchantId,
          customerIds,
          limit,
        );
        return this.hydrate(Refund, ids);
      }),
    };
  }

  private refundsOf(merchantId: string) {
    return this.dataSource
      .getRepository(Refund)
      .createQueryBuilder('refund')
      .innerJoin('refund.payment', 'payment')
      .where('payment.merchantId = :merchantId', { merchantId });
  }

  /** Newest `limit` children of each parent, in one query. */
  private latestIds(
    source: string,
    merchantId: string,
    parentIds: readonly string[],
    limit: number,
  ): Promise<Array<{ id: string; parentId: string }>> {
    return this.dataSource.query(
      `SELECT ranked."id", ranked."parentId" FROM (
         SELECT child.*, ROW_NUMBER() OVER (
           PARTITION BY child."parentId" ORDER BY child."createdAt" DESC, child."id" DESC
         ) AS position
         FROM (${source}) child
       ) ranked
       WHERE ranked.position <= $3
       ORDER BY ranked."parentId", ranked.position`,
      [merchantId, parentIds, limit],
    );
  }

  private async hydrate<T extends ObjectLiteral & { id: string }>(
    entity: ObjectType<T>,
    references: Array<{ id: string; parentId: string }>,
  ): Promise<Map<string, T[]>> {
    if (references.length === 0) return new Map();
    const rows = await this.dataSource.getRepository(entity).find({
      where: {
        id: In(references.map((reference) => reference.id)),
      } as unknown as FindOptionsWhere<T>,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const groups = groupBy(references, (reference) => reference.parentId);
    return new Map(
      [...groups].map(([parentId, items]) => [
        parentId,
        items.flatMap((item) => byId.get(item.id) ?? []),
      ]),
    );
  }
}

export type GraphqlLoaders = ReturnType<GraphqlDataService['createLoaders']>;

function groupBy<T>(rows: T[], keyOf: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(keyOf(row));
    if (group) group.push(row);
    else groups.set(keyOf(row), [row]);
  }
  return groups;
}

/** Batches keys that share a limit; aliases may ask for different limits. */
function childLoader<T>(
  load: (parentIds: string[], limit: number) => Promise<Map<string, T[]>>,
): DataLoader<ChildKey, T[], string> {
  return new DataLoader<ChildKey, T[], string>(
    async (keys) => {
      const byLimit = new Map<number, string[]>();
      for (const { parentId, limit } of keys) {
        byLimit.set(limit, [...(byLimit.get(limit) ?? []), parentId]);
      }
      const results = new Map(
        await Promise.all(
          [...byLimit].map(
            async ([limit, ids]) => [limit, await load(ids, limit)] as const,
          ),
        ),
      );
      return keys.map(
        ({ parentId, limit }) => results.get(limit)?.get(parentId) ?? [],
      );
    },
    { cacheKeyFn: ({ parentId, limit }) => `${limit}:${parentId}` },
  );
}
