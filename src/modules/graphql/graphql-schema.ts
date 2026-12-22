import { isUUID } from 'class-validator';
import {
  GraphQLEnumType,
  GraphQLError,
  GraphQLFieldConfig,
  GraphQLFieldConfigMap,
  GraphQLID,
  GraphQLInt,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLOutputType,
  GraphQLScalarType,
  GraphQLSchema,
  GraphQLString,
} from 'graphql';
import type { FindOptionsWhere } from 'typeorm';
import { Customer } from '../customers/customer.entity';
import { InvoiceLineItem } from '../invoices/invoice-line-item.entity';
import { Invoice, InvoiceStatus } from '../invoices/invoice.entity';
import { Payment, PaymentStatus } from '../payments/payment.entity';
import { Refund } from '../payments/refund.entity';
import { Payout, PayoutStatus } from '../payouts/entities/payout.entity';
import type {
  GraphqlDataService,
  GraphqlLoaders,
  Page,
  PageArgs,
} from './graphql-data.service';
import type { MaxItems } from './query-limits';

export interface GraphqlContext {
  merchantId: string;
  /** Null for a merchant session, which can read everything it owns. */
  scopes: string[] | null;
  data: GraphqlDataService;
  loaders: GraphqlLoaders;
}

type Resource = 'payments' | 'customers' | 'invoices' | 'refunds' | 'payouts';
type Fields = GraphQLFieldConfigMap<any, GraphqlContext>;
type Field = GraphQLFieldConfig<any, GraphqlContext>;

const MAX_PAGE_LIMIT = 100;
const DEFAULT_PAGE_LIMIT = 20;
const MAX_CHILD_LIMIT = 50;
const DEFAULT_CHILD_LIMIT = 10;
/** Assumed length of lists that take no limit, for complexity only. */
const ASSUMED_LINE_ITEMS = 10;

const DateTime = new GraphQLScalarType<string | null, string>({
  name: 'DateTime',
  description: 'ISO 8601 timestamp in UTC.',
  serialize: (value) =>
    (value instanceof Date ? value : new Date(value as string)).toISOString(),
});

const Json = new GraphQLScalarType({
  name: 'JSON',
  description: 'Free-form JSON value.',
  serialize: (value) => value,
});

/** Decimals stay strings so amounts keep their precision. */
const Decimal = new GraphQLScalarType<string, string>({
  name: 'Decimal',
  description: 'Exact decimal number, sent as a string.',
  serialize: (value) => String(value),
});

const required = (type: GraphQLOutputType) =>
  new GraphQLNonNull(type as never) as GraphQLOutputType;
const listOf = (type: GraphQLObjectType) =>
  new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(type)));
const stringList = new GraphQLNonNull(
  new GraphQLList(new GraphQLNonNull(GraphQLString)),
);

const statusEnum = (name: string, values: Record<string, string>) =>
  new GraphQLEnumType({
    name,
    values: Object.fromEntries(
      Object.values(values).map((value) => [value, { value }]),
    ),
  });

function requireScope(context: GraphqlContext, resource: Resource): void {
  const scope = `${resource}:read`;
  if (context.scopes && !context.scopes.includes(scope)) {
    throw new GraphQLError(`Missing required scope: ${scope}`, {
      extensions: { code: 'FORBIDDEN', scope },
    });
  }
}

function assertRange(name: string, value: number, max: number): void {
  if (value < 1 || value > max) {
    throw new GraphQLError(`${name} must be between 1 and ${max}`, {
      extensions: { code: 'BAD_USER_INPUT' },
    });
  }
}

/** Wraps a resolver with the scope check of the resource it returns. */
function scoped(resource: Resource, field: Field): Field {
  const resolve = field.resolve!;
  return {
    ...field,
    resolve: (source, args, context, info) => {
      requireScope(context, resource);
      return resolve(source, args, context, info);
    },
  };
}

function children(
  resource: Resource,
  type: GraphQLObjectType,
  load: (
    parentId: string,
    limit: number,
    loaders: GraphqlLoaders,
  ) => Promise<unknown[]>,
): Field {
  const maxItems: MaxItems = (args) => args.limit as number;
  return scoped(resource, {
    type: listOf(type),
    description: `Newest first, at most ${MAX_CHILD_LIMIT}.`,
    args: {
      limit: {
        type: new GraphQLNonNull(GraphQLInt),
        defaultValue: DEFAULT_CHILD_LIMIT,
      },
    },
    extensions: { maxItems },
    resolve: (parent: { id: string }, args, context) => {
      const limit = args.limit as number;
      assertRange('limit', limit, MAX_CHILD_LIMIT);
      return load(parent.id, limit, context.loaders);
    },
  });
}

function reference(
  resource: Resource,
  type: GraphQLObjectType,
  load: (parent: any, loaders: GraphqlLoaders) => Promise<unknown> | null,
): Field {
  return scoped(resource, {
    type,
    resolve: (parent, _args, context) => load(parent, context.loaders),
  });
}

function single(
  resource: Resource,
  type: GraphQLObjectType,
  load: (id: string, loaders: GraphqlLoaders) => Promise<unknown>,
): Field {
  return scoped(resource, {
    type,
    args: { id: { type: new GraphQLNonNull(GraphQLID) } },
    resolve: (_source, args, context) =>
      load(args.id as string, context.loaders),
  });
}

function page(
  resource: Resource,
  type: GraphQLObjectType,
  filters: NonNullable<Field['args']>,
  load: (
    filters: Record<string, string | undefined>,
    page: PageArgs,
    context: GraphqlContext,
  ) => Promise<Page<unknown>>,
): Field {
  const maxItems: MaxItems = (args) => args.limit as number;
  return scoped(resource, {
    type: new GraphQLNonNull(
      new GraphQLObjectType({
        name: `${type.name}Page`,
        fields: {
          data: { type: listOf(type) },
          total: { type: new GraphQLNonNull(GraphQLInt) },
          page: { type: new GraphQLNonNull(GraphQLInt) },
          limit: { type: new GraphQLNonNull(GraphQLInt) },
        },
      }),
    ),
    args: {
      page: { type: new GraphQLNonNull(GraphQLInt), defaultValue: 1 },
      limit: {
        type: new GraphQLNonNull(GraphQLInt),
        defaultValue: DEFAULT_PAGE_LIMIT,
      },
      ...filters,
    },
    extensions: { maxItems },
    resolve: (_source, args, context) => {
      const {
        page: number,
        limit,
        ...rest
      } = args as { page: number; limit: number };
      assertRange('page', number, 1_000_000);
      assertRange('limit', limit, MAX_PAGE_LIMIT);
      // An explicit null means "no filter".
      const given = Object.fromEntries(
        Object.entries(rest as Record<string, string | null>).flatMap(
          ([name, value]) => (value === null ? [] : [[name, value]]),
        ),
      );
      return load(given, { page: number, limit }, context);
    },
  });
}

/** Read-only schema: there is no mutation or subscription type. */
export function createGraphqlSchema(): GraphQLSchema {
  const PaymentType: GraphQLObjectType = new GraphQLObjectType<
    Payment,
    GraphqlContext
  >({
    name: 'Payment',
    fields: (): Fields => ({
      id: { type: required(GraphQLID) },
      amount: { type: required(Decimal) },
      currency: { type: required(GraphQLString) },
      status: { type: required(GraphQLString) },
      description: { type: GraphQLString },
      externalReference: { type: GraphQLString },
      refundedAmount: { type: required(Decimal) },
      feeAmount: { type: required(Decimal) },
      netAmount: { type: required(Decimal) },
      discountAmount: { type: required(Decimal) },
      customerId: { type: GraphQLString },
      invoiceId: { type: GraphQLID },
      settlementId: { type: GraphQLString },
      paymentLinkId: { type: GraphQLString },
      payerEmail: { type: GraphQLString },
      payerName: { type: GraphQLString },
      metadata: { type: Json },
      tags: { type: stringList },
      expiresAt: { type: DateTime },
      createdAt: { type: required(DateTime) },
      updatedAt: { type: required(DateTime) },
      customer: reference(
        'customers',
        CustomerType,
        (payment: Payment, loaders) =>
          payment.customerId ? loaders.customer.load(payment.customerId) : null,
      ),
      invoice: reference(
        'invoices',
        InvoiceType,
        (payment: Payment, loaders) =>
          payment.invoiceId ? loaders.invoice.load(payment.invoiceId) : null,
      ),
      refunds: children('refunds', RefundType, (parentId, limit, loaders) =>
        loaders.paymentRefunds.load({ parentId, limit }),
      ),
    }),
  });

  const CustomerType: GraphQLObjectType = new GraphQLObjectType<
    Customer,
    GraphqlContext
  >({
    name: 'Customer',
    fields: (): Fields => ({
      id: { type: required(GraphQLID) },
      email: { type: required(GraphQLString) },
      name: { type: GraphQLString },
      phone: { type: GraphQLString },
      metadata: { type: Json },
      tags: { type: stringList },
      createdAt: { type: required(DateTime) },
      updatedAt: { type: required(DateTime) },
      payments: children('payments', PaymentType, (parentId, limit, loaders) =>
        loaders.customerPayments.load({ parentId, limit }),
      ),
      refunds: children('refunds', RefundType, (parentId, limit, loaders) =>
        loaders.customerRefunds.load({ parentId, limit }),
      ),
    }),
  });

  const RefundType: GraphQLObjectType = new GraphQLObjectType<
    Refund,
    GraphqlContext
  >({
    name: 'Refund',
    fields: (): Fields => ({
      id: { type: required(GraphQLID) },
      paymentId: { type: required(GraphQLID) },
      amount: { type: required(Decimal) },
      status: { type: GraphQLString },
      reasonCode: { type: required(GraphQLString) },
      reason: { type: GraphQLString },
      stellarTransactionHash: { type: GraphQLString },
      createdAt: { type: required(DateTime) },
      payment: reference('payments', PaymentType, (refund: Refund, loaders) =>
        loaders.payment.load(refund.paymentId),
      ),
    }),
  });

  const LineItemType: GraphQLObjectType = new GraphQLObjectType<
    InvoiceLineItem,
    GraphqlContext
  >({
    name: 'InvoiceLineItem',
    fields: {
      id: { type: required(GraphQLID) },
      type: { type: required(GraphQLString) },
      description: { type: required(GraphQLString) },
      quantity: { type: required(Decimal) },
      unitPrice: { type: required(Decimal) },
      amount: { type: required(Decimal) },
      productId: { type: GraphQLID },
    },
  });

  // publicToken is left out: it grants access to the hosted invoice page.
  const InvoiceType: GraphQLObjectType = new GraphQLObjectType<
    Invoice,
    GraphqlContext
  >({
    name: 'Invoice',
    fields: (): Fields => ({
      id: { type: required(GraphQLID) },
      number: { type: required(GraphQLInt) },
      poNumber: { type: GraphQLString },
      status: { type: required(GraphQLString) },
      customerEmail: { type: required(GraphQLString) },
      customerName: { type: GraphQLString },
      currency: { type: required(GraphQLString) },
      subtotal: { type: required(Decimal) },
      taxRate: { type: required(Decimal) },
      taxAmount: { type: required(Decimal) },
      total: { type: required(Decimal) },
      amountPaid: { type: required(Decimal) },
      discountApplied: { type: required(Decimal) },
      dueDate: { type: required(DateTime) },
      sentAt: { type: DateTime },
      paymentId: { type: GraphQLID },
      createdAt: { type: required(DateTime) },
      updatedAt: { type: required(DateTime) },
      lineItems: {
        type: listOf(LineItemType),
        extensions: { maxItems: (() => ASSUMED_LINE_ITEMS) satisfies MaxItems },
        resolve: (invoice: Invoice, _args, context) =>
          context.loaders.lineItems.load(invoice.id),
      },
      payment: reference(
        'payments',
        PaymentType,
        (invoice: Invoice, loaders) =>
          invoice.paymentId ? loaders.payment.load(invoice.paymentId) : null,
      ),
    }),
  });

  const PayoutType: GraphQLObjectType = new GraphQLObjectType<
    Payout,
    GraphqlContext
  >({
    name: 'Payout',
    fields: {
      id: { type: required(GraphQLID) },
      batchId: { type: GraphQLID },
      reference: { type: required(GraphQLString) },
      amount: { type: required(Decimal) },
      currency: { type: required(GraphQLString) },
      destination: { type: required(GraphQLString) },
      memo: { type: GraphQLString },
      status: { type: required(GraphQLString) },
      transactionHash: { type: GraphQLString },
      failureReason: { type: GraphQLString },
      submittedAt: { type: DateTime },
      completedAt: { type: DateTime },
      failedAt: { type: DateTime },
      createdAt: { type: required(DateTime) },
      updatedAt: { type: required(DateTime) },
    },
  });

  const query = new GraphQLObjectType<unknown, GraphqlContext>({
    name: 'Query',
    fields: {
      payment: single('payments', PaymentType, (id, loaders) =>
        loaders.payment.load(id),
      ),
      payments: page(
        'payments',
        PaymentType,
        {
          status: { type: statusEnum('PaymentStatus', PaymentStatus) },
          currency: { type: GraphQLString },
          customerId: { type: GraphQLString },
        },
        (filters, args, { data, merchantId }) =>
          data.findPage(
            Payment,
            { ...(filters as FindOptionsWhere<Payment>), merchantId },
            args,
          ),
      ),
      customer: single('customers', CustomerType, (id, loaders) =>
        loaders.customer.load(id),
      ),
      customers: page(
        'customers',
        CustomerType,
        {
          email: {
            type: GraphQLString,
            description: 'Exact match, ignoring case.',
          },
        },
        (filters, args, { data, merchantId }) =>
          data.findPage(
            Customer,
            {
              merchantId,
              // Emails are stored in lower case.
              ...(filters.email
                ? { email: filters.email.trim().toLowerCase() }
                : {}),
            },
            args,
          ),
      ),
      invoice: single('invoices', InvoiceType, (id, loaders) =>
        loaders.invoice.load(id),
      ),
      invoices: page(
        'invoices',
        InvoiceType,
        {
          status: { type: statusEnum('InvoiceStatus', InvoiceStatus) },
          customerEmail: { type: GraphQLString },
        },
        (filters, args, { data, merchantId }) =>
          data.findPage(
            Invoice,
            {
              merchantId,
              ...(filters.status
                ? { status: filters.status as InvoiceStatus }
                : {}),
              ...(filters.customerEmail
                ? { customerEmail: filters.customerEmail.trim().toLowerCase() }
                : {}),
            },
            args,
          ),
      ),
      refund: single('refunds', RefundType, (id, loaders) =>
        loaders.refund.load(id),
      ),
      refunds: page(
        'refunds',
        RefundType,
        { status: { type: GraphQLString }, paymentId: { type: GraphQLID } },
        (filters, args, { data, merchantId }) => {
          if (filters.paymentId && !isUUID(filters.paymentId)) {
            throw new GraphQLError('paymentId must be a UUID', {
              extensions: { code: 'BAD_USER_INPUT' },
            });
          }
          return data.findRefundPage(merchantId, filters, args);
        },
      ),
      payout: single('payouts', PayoutType, (id, loaders) =>
        loaders.payout.load(id),
      ),
      payouts: page(
        'payouts',
        PayoutType,
        {
          status: { type: statusEnum('PayoutStatus', PayoutStatus) },
          currency: { type: GraphQLString },
        },
        (filters, args, { data, merchantId }) =>
          data.findPage(
            Payout,
            { ...(filters as FindOptionsWhere<Payout>), merchantId },
            args,
          ),
      ),
    },
  });

  return new GraphQLSchema({ query });
}
