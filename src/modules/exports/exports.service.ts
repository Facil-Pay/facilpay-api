import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { promises as fs } from 'fs';
import { join } from 'path';
import { Queue, Worker, Job } from 'bullmq';
import { createReadStream } from 'fs';
import { Injectable, Logger, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ReplicaService } from '../database/replica.service';

export type ExportType =
  | 'payments'
  | 'customers'
  | 'invoices'
  | 'refunds'
  | 'ledger'
  | 'checkout_sessions'
  | 'payout_reconciliation'
  | 'quickbooks_iif'
  | 'quickbooks_csv'
  | 'xero_csv';

type AccountingExportType = 'quickbooks_iif' | 'quickbooks_csv' | 'xero_csv';

/** Exports read straight from one table. */
type StandardExportType = Exclude<
  ExportType,
  AccountingExportType | 'payout_reconciliation'
>;

/**
 * Supported output formats for an export.
 */
export type ExportFormat = 'csv' | 'pdf' | 'iif';

export interface AccountingAccountMap {
  payments: string;
  fees: string;
  refunds: string;
  payouts: string;
  clearing: string;
}

export interface AccountingAccountMappings {
  quickbooks: AccountingAccountMap;
  xero: AccountingAccountMap;
}

export interface AccountingEntry {
  transactionId: string;
  date: string;
  account: string;
  amount: string;
  description: string;
  reference: string;
  currency: string;
}

/**
 * Filters accepted by an export. Kept intentionally loose so the
 * caller can pass through the same query params used by the sync endpoint.
 */
export interface ExportFilters {
  from?: string;
  to?: string;
  status?: string;
  currency?: string;
  /** Restrict customer exports to members of a dynamic customer segment. */
  segmentId?: string;
  [key: string]: unknown;
}

/**
 * Public status of an export job.
 */
export type ExportStatus = 'queued' | 'processing' | 'completed' | 'failed';

/**
 * Shape returned by POST /v1/exports and GET /v1/exports/:id.
 */
export interface ExportJobView {
  id: string;
  type: ExportType;
  format: ExportFormat;
  status: ExportStatus;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
  rowCount?: number;
  error?: string;
  downloadUrl?: string;
  expiresAt?: string;
}

/**
 * Internal record persisted alongside the job. Kept in memory here; a real
 * deployment would back this with the same store used for the queue.
 */
interface ExportRecord {
  id: string;
  type: ExportType;
  format: ExportFormat;
  filters: ExportFilters;
  ownerId: string;
  status: ExportStatus;
  createdAt: string;
  updatedAt: string;
  rowCount?: number;
  error?: string;
  filePath?: string;
  expiresAt?: string;
}

/**
 * Pluggable storage adapter. The default writes to local disk; callers can
 * swap in S3/GCS by providing their own implementation.
 */
export interface ExportStorageAdapter {
  save(key: string, data: Buffer | string): Promise<string>;
  remove(key: string): Promise<void>;
}

/**
 * Minimal local-disk storage adapter used by default.
 */
export class LocalDiskStorageAdapter implements ExportStorageAdapter {
  constructor(private readonly baseDir: string) {}

  async save(key: string, data: Buffer | string): Promise<string> {
    await fs.mkdir(this.baseDir, { recursive: true });
    const filePath = join(this.baseDir, key);
    await fs.writeFile(filePath, data);
    return filePath;
  }

  async remove(key: string): Promise<void> {
    const filePath = join(this.baseDir, key);
    await fs.rm(filePath, { force: true });
  }
}

/**
 * Source of payment rows. The payments module provides an implementation that
 * streams rows in batches so exports never load the full result set at once.
 */
export interface ExportsSource {
  /**
   * Stream rows for a resource matching the filters in batches. Implementations must
   * yield plain objects; the exporter serialises them to the requested format.
   */
  streamRows(
    resource: ExportType,
    filters: ExportFilters,
    batchSize: number,
  ): AsyncIterable<Record<string, unknown>[]>;
  getAccountMappings?(merchantId: string): Promise<AccountingAccountMappings | null>;
  saveAccountMappings?(
    merchantId: string,
    mappings: AccountingAccountMappings,
  ): Promise<AccountingAccountMappings>;
}

/**
 * Allowlisted fields and operators for dynamic customer segment rules.
 * Mirrors the validation performed by the customer segments module so the
 * export filter can reuse the same membership SQL.
 */
export const SEGMENT_RULE_FIELDS = [
  'spend',
  'paymentCount',
  'tags',
  'country',
  'lastPayment',
] as const;

export type SegmentRuleField = (typeof SEGMENT_RULE_FIELDS)[number];

export const SEGMENT_RULE_OPERATORS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'contains',
] as const;

export type SegmentRuleOperator = (typeof SEGMENT_RULE_OPERATORS)[number];

export interface SegmentRule {
  field: SegmentRuleField;
  operator: SegmentRuleOperator;
  value: unknown;
}

export interface CustomerSegmentRecord {
  id: string;
  merchantId: string;
  name: string;
  rules: SegmentRule[];
}

const SEGMENT_RULE_FIELD_SET: ReadonlySet<string> = new Set(SEGMENT_RULE_FIELDS);
const SEGMENT_RULE_OPERATOR_SET: ReadonlySet<string> = new Set(SEGMENT_RULE_OPERATORS);

/**
 * Validate a raw segment rule set against the allowlist. Throws a
 * BadRequestException when a rule references an unknown field or operator.
 */
export function validateSegmentRules(rules: unknown): SegmentRule[] {
  if (!Array.isArray(rules)) {
    throw new BadRequestException('Segment rules must be an array');
  }
  return rules.map((rule, index) => {
    if (!rule || typeof rule !== 'object') {
      throw new BadRequestException(`Segment rule at index ${index} must be an object`);
    }
    const { field, operator, value } = rule as Record<string, unknown>;
    if (typeof field !== 'string' || !SEGMENT_RULE_FIELD_SET.has(field)) {
      throw new BadRequestException(`Unsupported segment rule field: ${String(field)}`);
    }
    if (typeof operator !== 'string' || !SEGMENT_RULE_OPERATOR_SET.has(operator)) {
      throw new BadRequestException(`Unsupported segment rule operator: ${String(operator)}`);
    }
    if (value === undefined || value === null) {
      throw new BadRequestException(`Segment rule at index ${index} requires a value`);
    }
    return {
      field: field as SegmentRuleField,
      operator: operator as SegmentRuleOperator,
      value,
    };
  });
}

/**
 * Build the SQL predicate (and bound parameters) that selects customers
 * belonging to a segment. Membership is computed entirely in SQL so the
 * export never loads the full customer set into memory.
 *
 * The returned fragment references the customer alias `c` and expects the
 * merchant id to be bound as the first parameter.
 */
export function buildSegmentMembershipSql(
  rules: SegmentRule[],
  merchantParamIndex: number,
): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const merchantRef = `$${merchantParamIndex}`;
  const clauses: string[] = [];

  for (const rule of rules) {
    switch (rule.field) {
      case 'spend': {
        const amount = Number(rule.value);
        if (!Number.isFinite(amount)) {
          throw new BadRequestException('Segment spend rule requires a numeric value');
        }
        params.push(amount);
        const ref = `$${merchantParamIndex + params.length}`;
        const op = comparisonOperator(rule.operator);
        clauses.push(
          `(SELECT COALESCE(SUM(p."amount"), 0) FROM "payments" p WHERE p."customerId" = c."id" AND p."merchantId" = ${merchantRef} AND p."status" = 'COMPLETED') ${op} ${ref}`,
        );
        break;
      }
      case 'paymentCount': {
        const count = Number(rule.value);
        if (!Number.isFinite(count)) {
          throw new BadRequestException('Segment paymentCount rule requires a numeric value');
        }
        params.push(count);
        const ref = `$${merchantParamIndex + params.length}`;
        const op = comparisonOperator(rule.operator);
        clauses.push(
          `(SELECT COUNT(*) FROM "payments" p WHERE p."customerId" = c."id" AND p."merchantId" = ${merchantRef} AND p."status" = 'COMPLETED') ${op} ${ref}`,
        );
        break;
      }
      case 'tags': {
        if (rule.operator === 'in' || rule.operator === 'eq') {
          const values = Array.isArray(rule.value) ? rule.value : [rule.value];
          if (values.length === 0) {
            throw new BadRequestException('Segment tags rule requires at least one value');
          }
          params.push(values.map((v) => String(v)));
          const ref = `$${merchantParamIndex + params.length}`;
          clauses.push(`c."tags" && ${ref}::text[]`);
        } else if (rule.operator === 'contains') {
          params.push(String(rule.value));
          const ref = `$${merchantParamIndex + params.length}`;
          clauses.push(`${ref} = ANY(c."tags")`);
        } else {
          throw new BadRequestException(`Unsupported operator for tags: ${rule.operator}`);
        }
        break;
      }
      case 'country': {
        if (rule.operator === 'in') {
          const values = Array.isArray(rule.value) ? rule.value : [rule.value];
          params.push(values.map((v) => String(v)));
          const ref = `$${merchantParamIndex + params.length}`;
          clauses.push(`c."country" = ANY(${ref}::text[])`);
        } else {
          params.push(String(rule.value));
          const ref = `$${merchantParamIndex + params.length}`;
          const op = comparisonOperator(rule.operator);
          clauses.push(`c."country" ${op} ${ref}`);
        }
        break;
      }
      case 'lastPayment': {
        params.push(String(rule.value));
        const ref = `$${merchantParamIndex + params.length}`;
        const op = comparisonOperator(rule.operator);
        clauses.push(
          `(SELECT MAX(p."createdAt") FROM "payments" p WHERE p."customerId" = c."id" AND p."merchantId" = ${merchantRef} AND p."status" = 'COMPLETED') ${op} ${ref}::timestamptz`,
        );
        break;
      }
      default:
        throw new BadRequestException(`Unsupported segment rule field: ${String(rule.field)}`);
    }
  }

  return {
    sql: clauses.length > 0 ? clauses.join(' AND ') : 'TRUE',
    params,
  };
}

function comparisonOperator(operator: SegmentRuleOperator): string {
  switch (operator) {
    case 'eq':
      return '=';
    case 'neq':
      return '<>';
    case 'gt':
      return '>';
    case 'gte':
      return '>=';
    case 'lt':
      return '<';
    case 'lte':
      return '<=';
    default:
      throw new BadRequestException(`Unsupported comparison operator: ${operator}`);
  }
}

export class DatabaseExportsSource implements ExportsSource {
  constructor(
    private readonly dataSource: DataSource,
    private readonly payoutReconciliation?: PayoutReconciliationExportSource,
  ) {}

  async getAccountMappings(
    merchantId: string,
  ): Promise<AccountingAccountMappings | null> {
    const rows = await this.replicaQuery(
      'SELECT "mappings" FROM "merchant_account_mappings" WHERE "merchantId" = $1',
      [merchantId],
    );
    return rows[0]?.mappings ?? null;
  }

  async saveAccountMappings(
    merchantId: string,
    mappings: AccountingAccountMappings,
  ): Promise<AccountingAccountMappings> {
    const rows = await this.dataSource.query(
      `INSERT INTO "merchant_account_mappings" ("merchantId", "mappings")
       VALUES ($1, $2::jsonb)
       ON CONFLICT ("merchantId") DO UPDATE
       SET "mappings" = EXCLUDED."mappings", "updatedAt" = now()
       RETURNING "mappings"`,
      [merchantId, JSON.stringify(mappings)],
    );
    return rows[0].mappings as AccountingAccountMappings;
  }

  async *streamRows(
    resource: ExportType,
    filters: ExportFilters,
    batchSize: number,
  ): AsyncIterable<Record<string, unknown>[]> {
    const merchantId = filters.merchantId;
    if (typeof merchantId !== 'string' || merchantId.length === 0) {
      throw new BadRequestException('A merchant ID is required for exports');
    }

    if (isAccountingExport(resource)) {
      yield* this.streamAccountingRows(filters, batchSize, merchantId);
      return;
    }
    if (resource === 'payout_reconciliation') {
      if (!this.payoutReconciliation) {
        throw new Error('Payout reconciliation exports are not configured');
      }
      yield* this.payoutReconciliation.streamExportRows(merchantId, filters, batchSize);
      return;
    }

    const queries: Record<StandardExportType, { select: string; from: string; alias: string; currency: boolean; status: boolean }> = {
      payments: {
        select: 'p."id", p."merchantId", p."amount", p."currency", p."status", p."createdAt"',
        from: '"payments" p', alias: 'p', currency: true, status: true,
      },
      customers: {
        select: 'c."id", c."merchantId", c."email", c."name", c."phone", c."createdAt", c."updatedAt"',
        from: '"customers" c', alias: 'c', currency: false, status: false,
      },
      invoices: {
        select: 'i."id", i."merchantId", i."number", i."poNumber", i."customFields", i."customerEmail", i."customerName", i."currency", i."subtotal", i."taxRate", i."taxAmount", i."total", i."dueDate", i."status", i."paymentId", i."createdAt", i."updatedAt"',
        from: '"invoices" i', alias: 'i', currency: true, status: true,
      },
      refunds: {
        select: 'r."id", r."paymentId", r."amount", r."reason", r."reasonCode", r."initiatedBy", r."createdAt"',
        from: '"refunds" r JOIN "payments" p ON p."id" = r."paymentId"', alias: 'r', currency: true, status: false,
      },
      ledger: {
        select:
          'l."id", l."createdAt", l."currency", l."account", l."amount", l."referenceType", l."referenceId", l."transactionId"',
        from: '"ledger_entries" l',
        alias: 'l',
        currency: true,
        status: false,
      },
      checkout_sessions: {
        select:
          'cs."id", cs."merchantId", cs."status", cs."currency", cs."amount", cs."consentCollection", cs."termsUrl", cs."consentGivenAt", cs."consentIp", cs."createdAt", cs."updatedAt"',
        from: '"checkout_sessions" cs',
        alias: 'cs',
        currency: true,
        status: true,
      },
    };
    const query = queries[resource];
    const conditions = [resource === 'refunds' ? 'p."merchantId" = $1' : `${query.alias}."merchantId" = $1`];
    const params: unknown[] = [merchantId];
    if (resource === 'invoices' && typeof filters.poNumber === 'string') {
      params.push(filters.poNumber);
      conditions.push('i."poNumber" = $' + params.length);
    }

    if (resource === 'customers') conditions.push('c."deletedAt" IS NULL');
    if (filters.from) {
      params.push(filters.from);
      conditions.push(`${query.alias}."createdAt" >= $${params.length}`);
    }
    if (filters.to) {
      params.push(filters.to);
      conditions.push(`${query.alias}."createdAt" < $${params.length}`);
    }
    if (query.status && typeof filters.status === 'string') {
      params.push(filters.status);
      conditions.push(`${query.alias}."status" = $${params.length}`);
    }
    if (query.currency && typeof filters.currency === 'string') {
      params.push(filters.currency);
      const currencyAlias =
        resource === 'invoices' ? 'i' : resource === 'ledger' ? 'l' : 'p';
      conditions.push(`${currencyAlias}."currency" = $${params.length}`);
    }

    if (resource === 'customers' && filters.segmentId !== undefined) {
      const segmentId = filters.segmentId;
      if (typeof segmentId !== 'string' || segmentId.trim().length === 0) {
        throw new BadRequestException('segmentId must be a non-empty string');
      }
      const segment = await this.loadSegment(segmentId, merchantId);
      const rules = validateSegmentRules(segment.rules);
      const membership = buildSegmentMembershipSql(rules, 1);
      params.push(...membership.params);
      conditions.push(`(${membership.sql})`);
    }

    const orderAlias = query.alias;
    const sql = `SELECT ${query.select}
                   FROM ${query.from}
                  WHERE ${conditions.join(' AND ')}
                  ORDER BY ${orderAlias}."createdAt" ASC, ${orderAlias}."id" ASC
                  LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    let offset = 0;
    while (true) {
      const rows: Record<string, unknown>[] = await this.replicaQuery(sql, [...params, batchSize, offset]);
      if (rows.length === 0) return;
      yield rows;
      offset += rows.length;
      if (rows.length < batchSize) return;
    }
  }

  /**
   * Load a customer segment and verify it belongs to the merchant. Throws a
   * BadRequestException for unknown or foreign segments so the caller gets a
   * clear 400 rather than an empty export.
   */
  private async loadSegment(
    segmentId: string,
    merchantId: string,
  ): Promise<CustomerSegmentRecord> {
    const rows = await this.dataSource.query(
      'SELECT "id", "merchantId", "name", "rules" FROM "customer_segments" WHERE "id" = $1',
      [segmentId],
    );
    const segment = rows[0] as CustomerSegmentRecord | undefined;
    if (!segment) {
      throw new BadRequestException(`Unknown customer segment: ${segmentId}`);
    }
    if (segment.merchantId !== merchantId) {
      throw new BadRequestException('Customer segment belongs to another merchant');
    }
    return segment;
  }

  private async *streamAccountingRows(
    filters: ExportFilters,
    batchSize: number,
    merchantId: string,
  ): AsyncIterable<Record<string, unknown>[]> {
    const union = `
        SELECT p."id"::text AS "id", p."createdAt" AS "date", 'PAYMENT' AS "type",
               COALESCE(p."externalReference", p."id"::text) AS "reference",
               COALESCE(p."description", 'Payment') AS "description",
               p."amount"::text AS "amount", COALESCE(p."feeAmount", 0)::text AS "feeAmount",
               COALESCE(NULLIF(p."netAmount", 0), p."amount" - p."feeAmount")::text AS "netAmount",
               p."currency" AS "currency", p."status"::text AS "status"
          FROM "payments" p
         WHERE p."merchantId" = $1 AND p."status" IN ('COMPLETED', 'REFUNDED', 'PARTIALLY_REFUNDED')
        UNION ALL
        SELECT r."id"::text, r."createdAt", 'REFUND',
               r."id"::text, COALESCE(r."reason", 'Refund'),
               r."amount"::text, '0', '0',
               p."currency", 'COMPLETED'
          FROM "refunds" r
          JOIN "payments" p ON p."id" = r."paymentId"
         WHERE p."merchantId" = $1
        UNION ALL
        SELECT py."id"::text, py."createdAt", 'PAYOUT',
               py."reference", COALESCE(py."memo", 'Payout'),
               py."amount"::text, '0', '0',
               py."currency", py."status"::text
          FROM "payouts" py
         WHERE py."merchantId" = $1 AND py."status" = 'COMPLETED'
    `;
    const conditions = ['1 = 1'];
    const params: unknown[] = [merchantId];
    if (filters.from) {
      params.push(filters.from);
      conditions.push(`accounting."date" >= $${params.length}`);
    }
    if (filters.to) {
      params.push(filters.to);
      conditions.push(`accounting."date" < $${params.length}`);
    }
    if (typeof filters.status === 'string') {
      params.push(filters.status);
      conditions.push(`accounting."status" = $${params.length}`);
    }
    if (typeof filters.currency === 'string') {
      params.push(filters.currency);
      conditions.push(`accounting."currency" = $${params.length}`);
    }

    const sql = `SELECT * FROM (${union}) accounting
                    WHERE ${conditions.join(' AND ')}
                    ORDER BY accounting."date" ASC, accounting."id" ASC, accounting."type" ASC
                    LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    let offset = 0;
    while (true) {
      const rows: Record<string, unknown>[] = await this.replicaQuery(sql, [
        ...params,
        batchSize,
        offset,
      ]);
      if (rows.length === 0) return;
      yield rows;
      offset += rows.length;
      if (rows.length < batchSize) return;
    }
  }
}

/**
 * Notifier used to email the owner when an export finishes. Optional so the
 * service can run without a mailer configured (e.g. in tests).
 */
export interface ExportNotifier {
  notifyExportReady(ownerId: string, job: ExportJobView): Promise<void>;
}

/**
 * Options for the exports service. All are optional so the module can be
 * wired with sensible defaults.
 */
export interface ExportsServiceOptions {
  queueName?: string;
  connection?: { host?: string; port?: number };
  storage?: ExportStorageAdapter;
  storageDir?: string;
  source?: ExportsSource;
  notifier?: ExportNotifier;
  /** Number of days a generated file remains downloadable. */
  retentionDays?: number;
  /** Rows fetched per batch while streaming. */
  batchSize?: number;
  /** Secret used to sign download URLs. */
  signingSecret?: string;
  /** Base URL used when building download links. */
  publicBaseUrl?: string;
}

const DEFAULT_RETENTION_DAYS = 7;
const DEFAULT_BATCH_SIZE = 1000;
const DEFAULT_QUEUE_NAME = 'exports';
const DEFAULT_STORAGE_DIR = join(process.cwd(), 'tmp', 'exports');
const DEFAULT_SIGNING_SECRET = 'exports-dev-secret';
const DEFAULT_PUBLIC_BASE_URL = '';

export const EXPORT_COLUMNS: Record<ExportType, string[]> = {
  payments: ['id', 'merchantId', 'amount', 'currency', 'status', 'createdAt'],
  customers: ['id', 'merchantId', 'email', 'name', 'phone', 'createdAt', 'updatedAt'],
  invoices: [
    'poNumber',
    'customFields',
    'id',
    'merchantId',
    'number',
    'customerEmail',
    'customerName',
    'currency',
    'subtotal',
    'taxRate',
    'taxAmount',
    'total',
    'dueDate',
    'status',
    'paymentId',
    'createdAt',
    'updatedAt',
  ],
  refunds: [
    'id',
    'paymentId',
    'amount',
    'reason',
    'reasonCode',
    'initiatedBy',
    'createdAt',
  ],
  ledger: [
    'id',
    'createdAt',
    'currency',
    'account',
    'amount',
    'referenceType',
    'referenceId',
    'transactionId',
  ],
  checkout_sessions: [
    'id',
    'merchantId',
    'status',
    'currency',
    'amount',
    'consentCollection',
    'termsUrl',
    'consentGivenAt',
    'consentIp',
    'createdAt',
    'updatedAt',
  ],
  quickbooks_iif: [],
  quickbooks_csv: [],
  xero_csv: [],
};

const ACCOUNTING_COLUMNS: Record<
  Exclude<
    ExportType,
    'payments' | 'customers' | 'invoices' | 'refunds' | 'ledger' | 'checkout_sessions'
  >,
  string[]
> = {
  quickbooks_iif: [],
  quickbooks_csv: [
    'Journal No.',
    'Journal Date',
    'Account Name',
    'Debits',
    'Credits',
    'Description',
    'Name',
  ],
  xero_csv: [
    '*Narration',
    '*Date',
    '*AccountCode',
    '*TaxRate',
    '*Amount',
    '*Description',
    '*TrackingName1',
    '*TrackingOption1',
    '*TrackingName2',
    '*TrackingOption2',
    '*Currency',
  ],
};

const ACCOUNTING_TYPES: ReadonlySet<ExportType> = new Set([
  'quickbooks_iif',
  'quickbooks_csv',
  'xero_csv',
]);

function isAccountingExport(
  type: ExportType,
): type is keyof typeof ACCOUNTING_COLUMNS {
  return ACCOUNTING_TYPES.has(type);
}

export function buildAccountingEntries(
  rows: Record<string, unknown>[],
  mappings: AccountingAccountMap,
): AccountingEntry[] {
  const entries: AccountingEntry[] = [];
  for (const row of rows) {
    const amount = String(row.amount ?? '0');
    const feeAmount = String(row.feeAmount ?? '0');
    const dateValue = row.date instanceof Date ? row.date.toISOString() : String(row.date ?? '');
    const date = dateValue.slice(0, 10);
    const description = String(row.description ?? '');
    const reference = String(row.reference ?? row.id ?? '');
    const currency = String(row.currency ?? '');
    const type = String(row.type ?? '').toUpperCase();
    const transactionId = String(row.id ?? reference);
    const add = (account: string, value: string, suffix: string) => {
      entries.push({
        transactionId,
        date,
        account,
        amount: value,
        description: suffix ? `${description} (${suffix})` : description,
        reference,
        currency,
      });
    };

    if (type === 'PAYMENT') {
      const netAmount = String(row.netAmount ?? amount);
      add(mappings.clearing, netAmount, 'net payment');
      if (!/^-?0+(?:\.0+)?$/.test(feeAmount)) {
        add(mappings.fees, feeAmount, 'processing fee');
      }
      add(mappings.payments, `-${amount}`, 'payment income');
    } else if (type === 'REFUND') {
      add(mappings.refunds, amount, 'refund');
      add(mappings.clearing, `-${amount}`, 'refund settlement');
    } else if (type === 'PAYOUT') {
      add(mappings.payouts, amount, 'payout');
      add(mappings.clearing, `-${amount}`, 'payout settlement');
    }
  }
  return entries;
}

function safeIifCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+@]/.test(text) || (/^-/.test(text) && !/^-\d+(\.\d+)?$/.test(text))) {
    text = `'${text}`;
  }
  return text.replace(/[\t\r\n]/g, ' ');
}

function formatAccountingDate(date: string): string {
  const [year, month, day] = date.slice(0, 10).split('-');
  return `${month}/${day}/${year}`;
}

export function buildQuickBooksIif(entries: AccountingEntry[]): string {
  const lines = [
    '!TRNS\tTRNSTYPE\tDATE\tACCNT\tAMOUNT\tDOCNUM\tMEMO',
    '!SPL\tTRNSTYPE\tDATE\tACCNT\tAMOUNT\tDOCNUM\tMEMO',
    '!ENDTRNS\t',
  ];
  const groups = new Map<string, AccountingEntry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.transactionId) ?? [];
    group.push(entry);
    groups.set(entry.transactionId, group);
  }
  for (const group of groups.values()) {
    group.forEach((entry, index) => {
      const date = formatAccountingDate(entry.date);
      const memo = `${entry.description} [${entry.currency}]`;
      const recordType = index === 0 ? 'TRNS' : 'SPL';
      lines.push(
        `${recordType}\tGENERAL JOURNAL\t${date}\t${safeIifCell(entry.account)}\t${safeIifCell(entry.amount)}\t${safeIifCell(entry.reference)}\t${safeIifCell(memo)}`,
      );
    });
    lines.push('ENDTRNS');
  }
  return lines.join('\n') + '\n';
}

export function buildQuickBooksCsv(entries: AccountingEntry[]): string {
  const rows = entries.map((entry) => {
    const isCredit = entry.amount.startsWith('-');
    const absoluteAmount = isCredit ? entry.amount.slice(1) : entry.amount;
    return {
      'Journal No.': entry.transactionId,
      'Journal Date': formatAccountingDate(entry.date),
      'Account Name': entry.account,
      Debits: isCredit ? '' : absoluteAmount,
      Credits: isCredit ? absoluteAmount : '',
      Description: `${entry.description} [${entry.currency}] (${entry.reference})`,
      Name: '',
    };
  });
  return buildCsv(ACCOUNTING_COLUMNS.quickbooks_csv, rows);
}

export function buildXeroCsv(entries: AccountingEntry[]): string {
  const rows = entries.map((entry) => ({
    '*Narration': entry.transactionId,
    '*Date': entry.date,
    '*AccountCode': entry.account,
    '*TaxRate': 'No VAT',
    '*Amount': entry.amount,
    '*Description': `${entry.description} [${entry.currency}] (${entry.reference})`,
    '*TrackingName1': '',
    '*TrackingOption1': '',
    '*TrackingName2': '',
    '*TrackingOption2': '',
    '*Currency': entry.currency,
  }));
  return buildCsv(ACCOUNTING_COLUMNS.xero_csv, rows);
}

/**
 * Flatten checkout session consent fields so they are exported as scalar
 * columns (consentCollection, termsUrl, consentGivenAt, consentIp) rather than
 * nested JSON.
 */
export function normalizeCheckoutSessionRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const consentCollection = row.consentCollection;
  const termsOfService =
    consentCollection && typeof consentCollection === 'object'
      ? (consentCollection as Record<string, unknown>).termsOfService
      : consentCollection;
  return {
    ...row,
    consentCollection:
      termsOfService === undefined || termsOfService === null
        ? ''
        : typeof termsOfService === 'string'
          ? termsOfService
          : JSON.stringify(termsOfService),
    termsUrl: row.termsUrl ?? '',
    consentGivenAt: row.consentGivenAt ?? '',
    consentIp: row.consentIp ?? '',
  };
}

export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = value instanceof Date ? value.toISOString() : String(value);
  // Plain signed numbers (e.g. ledger deltas like -92.50) cannot execute as formulas.
  if (/^[=+\-@]/.test(str) && !/^-\d+(\.\d+)?$/.test(str)) str = `'${str}`;
  if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

/**
 * Flatten checkout session consent fields so they are exported as scalar
 * columns (consentCollection, termsUrl, consentGivenAt, consentIp) rather than
 * nested JSON.
 */
export function buildCsv(columns: string[], rows: object[]): string {
  const lines = [columns.map(sanitizeCsvCell).join(',')];
  for (const row of rows) {
    const record = row as Record<string, unknown>;
    lines.push(
      columns.map((column) => sanitizeCsvCell(record[column])).join(','),
    );
  }
  return lines.join('\n') + '\n';
}

/**
 * ExportsService owns the lifecycle of asynchronous resource exports:
 *
 *  - POST /v1/exports enqueues a job and returns its id.
 *  - GET  /v1/exports/:id returns status for the owner.
 *  - GET  /v1/exports/:id/download streams the file for a valid signed link.
 *
 * The heavy lifting runs in a BullMQ worker so the request thread never builds
 * the file. Rows are streamed in batches to keep memory bounded regardless of
  how many records match the filters.
 */
@Injectable()
export class ExportsService {
  private readonly logger = new Logger(ExportsService.name);
  private readonly records = new Map<string, ExportRecord>();
  private readonly queue: Queue;
  private readonly worker: Worker;
  private readonly storage: ExportStorageAdapter;
  private readonly source?: ExportsSource;
  private readonly notifier?: ExportNotifier;
  private readonly retentionDays: number;
  private readonly batchSize: number;
  private readonly signingSecret: string;
  private readonly publicBaseUrl: string;

  constructor(options: ExportsServiceOptions = {}) {
    this.retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.signingSecret = options.signingSecret ?? DEFAULT_SIGNING_SECRET;
    this.publicBaseUrl = options.publicBaseUrl ?? DEFAULT_PUBLIC_BASE_URL;
    this.storage = options.storage ?? new LocalDiskStorageAdapter(options.storageDir ?? DEFAULT_STORAGE_DIR);
    this.source = options.source;
    this.notifier = options.notifier;

    const connection = options.connection ?? { host: '127.0.0.1', port: 6379 };
    this.queue = new Queue(options.queueName ?? DEFAULT_QUEUE_NAME, { connection });
    this.worker = new Worker(
      options.queueName ?? DEFAULT_QUEUE_NAME,
      async (job: Job) => this.processJob(job),
      { connection },
    );
    this.worker.on('failed', (job, err) => {
      if (!job) return;
      this.markFailed(job.data.id, err?.message ?? 'export failed');
    });
  }

  /**
   * Enqueue a new export. Returns the job view immediately so the caller can
   * poll GET /v1/exports/:id.
   */
  async createExport(input: {
    type: ExportType;
    format?: ExportFormat;
    filters?: ExportFilters;
    ownerId: string;
  }): Promise<ExportJobView> {
    if (!Object.hasOwn(EXPORT_COLUMNS, input.type)) {
      throw new BadRequestException(`Unsupported export type: ${input.type}`);
    }
    const accountingFormat: ExportFormat =
      input.type === 'quickbooks_iif' ? 'iif' : 'csv';
    const format = input.format ?? (isAccountingExport(input.type) ? accountingFormat : 'csv');
    if (format !== 'csv' && format !== 'pdf' && format !== 'iif') {
      throw new BadRequestException(`Unsupported export format: ${format}`);
    }
    if (isAccountingExport
