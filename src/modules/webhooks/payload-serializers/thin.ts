import { randomUUID } from 'crypto';

export const WEBHOOK_PAYLOAD_STYLES = ['snapshot', 'thin'] as const;
export type WebhookPayloadStyle = (typeof WEBHOOK_PAYLOAD_STYLES)[number];
export const DEFAULT_PAYLOAD_STYLE: WebhookPayloadStyle = 'snapshot';

export interface ObjectReference {
  type: string;
  id: string | null;
}

export interface ThinPayload {
  id: string;
  type: string;
  object: ObjectReference;
  created: string;
}

/** Event prefix → object type and the snapshot field holding its id. */
const EVENT_OBJECTS: Array<{ prefix: string; type: string; idField: string }> =
  [
    { prefix: 'payment.', type: 'payment', idField: 'paymentId' },
    { prefix: 'refund.', type: 'refund', idField: 'refundId' },
    { prefix: 'dispute.', type: 'dispute', idField: 'disputeId' },
    {
      prefix: 'transaction.',
      type: 'multisig_transaction',
      idField: 'transactionId',
    },
    { prefix: 'settlement.', type: 'settlement', idField: 'settlementId' },
    { prefix: 'recurring.', type: 'recurring_payment', idField: 'planId' },
    { prefix: 'payout.', type: 'payout', idField: 'payoutId' },
    { prefix: 'invoice.', type: 'invoice', idField: 'invoiceId' },
    { prefix: 'customer.', type: 'customer', idField: 'customerId' },
    {
      prefix: 'checkout.session.',
      type: 'checkout_session',
      idField: 'sessionId',
    },
    {
      prefix: 'anchor.withdrawal.',
      type: 'anchor_withdrawal',
      idField: 'withdrawalId',
    },
    { prefix: 'test', type: 'webhook_endpoint', idField: 'endpointId' },
  ];

export function resolveObjectReference(
  event: string,
  data: any,
): ObjectReference {
  const match = EVENT_OBJECTS.find(({ prefix }) => event.startsWith(prefix));
  if (!match) return { type: event.split('.')[0], id: data?.id ?? null };

  // Refund events carry whole entities rather than ids.
  const id = data?.[match.idField] ?? data?.[match.type]?.id ?? data?.id;
  if (id) return { type: match.type, id };
  // A refund that failed before it was recorded can only point at its payment.
  if (data?.payment?.id) return { type: 'payment', id: data.payment.id };
  return { type: match.type, id: null };
}

export function buildThinPayload(
  event: string,
  data: any,
  eventId?: string,
): ThinPayload {
  return {
    id: eventId ?? randomUUID(),
    type: event,
    object: resolveObjectReference(event, data),
    created: new Date().toISOString(),
  };
}

/** Snapshot payloads name the event `event`; thin payloads name it `type`. */
export function payloadEventType(
  payload: Record<string, any> | null | undefined,
): string | null {
  const type: unknown = payload?.event ?? payload?.type;
  return typeof type === 'string' ? type : null;
}
