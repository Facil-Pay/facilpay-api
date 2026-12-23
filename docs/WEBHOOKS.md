# Webhooks

## Overview

FacilPay delivers real-time HTTP POST notifications to merchant-registered endpoints whenever key events occur (payments, refunds, disputes). Each delivery includes a cryptographic signature so receivers can verify authenticity without sharing credentials over the wire.

All webhook management endpoints live under `/v1/webhooks` and require a valid JWT.

> **Related:** Every webhook delivery is backed by a persisted event record. You can query, filter, and paginate these records directly via the [Events API](EVENTS.md).

## Supported Event Types

| Event                    | Fired when                                   |
| ------------------------ | -------------------------------------------- |
| `payment.created`        | A new payment is initiated                   |
| `payment.updated`        | Mutable payment details are updated          |
| `payment.completed`      | A payment settles successfully               |
| `payment.failed`         | A payment attempt fails                      |
| `payment.expired`        | A payment expires without completion         |
| `payment.split_processed`| A split payment is processed                 |
| `refund.issued`          | A full or partial refund is committed        |
| `refund.failed`          | A refund's Stellar submission fails          |
| `dispute.opened`         | A dispute is opened on a payment             |
| `dispute.updated`        | A dispute changes status                     |
| `dispute.resolved`       | A dispute is resolved                        |
| `dispute.closed`         | A dispute is closed                          |
| `transaction.multisig_required`  | A multi-sig transaction is pending additional signatures (threshold not yet met) |
| `transaction.multisig_completed`  | A multi-sig transaction has gathered all required signatures and been submitted   |
| `settlement.created`     | A settlement is created                      |
| `settlement.completed`   | A settlement payout completes successfully   |
| `settlement.failed`      | A settlement payout fails                    |
| `invoice.sent`           | An invoice transitions from `DRAFT` to `OPEN` (sent to customer) |
| `invoice.paid`           | An invoice is marked `PAID` after a linked payment completes    |
| `invoice.overdue`        | An open invoice passes its due date and becomes `OVERDUE`       |
| `invoice.voided`         | An invoice is voided (via delete on draft or void on open/overdue) |
| `customer.created`       | A new customer is created for a merchant                              |
| `customer.updated`       | An existing customer's details are updated                            |
| `customer.deleted`       | A customer is soft-deleted                                           |
| `checkout.session.completed` | A hosted checkout session completes and a payment is created   |
| `checkout.session.expired`  | A checkout session expires (manually or via the 10-minute cron) |

## Endpoint Management

All routes require `Authorization: Bearer <jwt>`. Merchants can only manage their own endpoints.

### Register an Endpoint

```
POST /v1/webhooks
```

**Request Body**

```json
{
  "url": "https://merchant.example.com/webhooks",
  "events": ["payment.created", "payment.completed"]
}
```

| Field    | Type       | Required | Description                                              |
| -------- | ---------- | -------- | -------------------------------------------------------- |
| `url`    | `string`   | Yes      | HTTPS URL that will receive POST requests                |
| `events` | `string[]` | Yes      | One or more supported event types to subscribe to        |
| `payloadStyle` | `string` | No | `snapshot` (default) or `thin`; see [Thin payloads](#thin-payloads) |

**Response — `201 Created`**

```json
{
  "id": "123e4567-e89b-12d3-a456-426614174000",
  "merchantId": "abc123",
  "url": "https://merchant.example.com/webhooks",
  "events": ["payment.created", "payment.completed"],
  "isActive": true,
  "secret": "whsec_abc123...",
  "createdAt": "2026-01-26T10:00:00.000Z",
  "updatedAt": "2026-01-26T10:00:00.000Z"
}
```

> **Important:** The `secret` is only returned in full when the endpoint is created (and after a secret rotation). Store it securely — it cannot be retrieved again.

**Error Responses**

| Status | Condition                                        |
| ------ | ------------------------------------------------ |
| `400`  | Invalid URL, unknown event type or invalid filter |
| `401`  | Missing or invalid JWT                           |

---

### List Endpoints

```
GET /v1/webhooks
```

Returns all webhook endpoints belonging to the authenticated merchant, ordered by creation date (newest first).

**Response — `200 OK`**

```json
[
  {
    "id": "123e4567-e89b-12d3-a456-426614174000",
    "merchantId": "abc123",
    "url": "https://merchant.example.com/webhooks",
    "events": ["payment.created", "payment.completed"],
    "isActive": true,
    "secret": "whsec_abc123...",
    "createdAt": "2026-01-26T10:00:00.000Z",
    "updatedAt": "2026-01-26T10:00:00.000Z"
  }
]
```

---

### Update an Endpoint

```
PATCH /v1/webhooks/:id
```

Update the URL, event subscriptions, or active status. All fields are optional — only supplied fields are changed.

**Request Body**

```json
{
  "url": "https://merchant.example.com/webhooks/v2",
  "events": ["payment.completed", "refund.issued"],
  "isActive": false
}
```

| Field      | Type       | Required | Description                                         |
| ---------- | ---------- | -------- | --------------------------------------------------- |
| `url`      | `string`   | No       | New HTTPS URL                                       |
| `events`   | `string[]` | No       | Replacement set of event subscriptions               |
| `isActive` | `boolean`  | No       | Enable or disable without deleting                  |
| `filter`   | `string` or `null` | No | New [event filter](#event-filters); `null` removes it |

**Response — `200 OK`**

Returns the full updated endpoint object.

**Error Responses**

| Status | Condition                            |
| ------ | ------------------------------------ |
| `400`  | Validation failed                    |
| `401`  | Missing or invalid JWT               |
| `403`  | Endpoint belongs to another merchant |
| `404`  | Endpoint not found                   |

---

### Delete an Endpoint

```
DELETE /v1/webhooks/:id
```

Permanently removes the webhook endpoint and cascades to its delivery records.

**Response — `204 No Content`**

**Error Responses**

| Status | Condition                            |
| ------ | ------------------------------------ |
| `401`  | Missing or invalid JWT               |
| `403`  | Endpoint belongs to another merchant |
| `404`  | Endpoint not found                   |

---

### Rotate Signing Secret

```
POST /v1/webhooks/:id/rotate-secret
```

Generates a new `whsec_` signing secret. The new secret is returned exactly once in the response — store it securely.

To give you time to deploy the new secret, the previous secret keeps signing deliveries for a **grace period** (24 hours by default). While the period is open every delivery carries two signatures in `X-FacilPay-Signature` — see [Signature Verification](#signature-verification). Once it ends the previous secret is dropped and only the new one signs.

**Request Body (optional)**

```json
{
  "gracePeriodHours": 48
}
```

| Field              | Type      | Required | Description                                                                                         |
| ------------------ | --------- | -------- | --------------------------------------------------------------------------------------------------- |
| `gracePeriodHours` | `integer` | No       | Whole hours, `0`–`168`. Defaults to `24` (override the default with `WEBHOOK_SECRET_GRACE_PERIOD_HOURS`). `0` switches to the new secret immediately. |

Rotating again while a grace period is open starts a new one for the secret that was current at that moment; the older secret stops signing right away.

**Response — `200 OK`**

Returns the full endpoint object with the new `secret`. `previousSecretExpiresAt` is the instant the grace period ends (`null` when there is none); the previous secret itself is never returned (`previousSecret` is masked).

```json
{
  "id": "123e4567-e89b-12d3-a456-426614174000",
  "secret": "whsec_newsecret123...",
  "previousSecret": "********",
  "previousSecretExpiresAt": "2026-01-27T12:00:00.000Z"
}
```

**Error Responses**

| Status | Condition                            |
| ------ | ------------------------------------ |
| `400`  | `gracePeriodHours` is not an integer between 0 and 168 |
| `401`  | Missing or invalid JWT               |
| `403`  | Endpoint belongs to another merchant |
| `404`  | Endpoint not found                   |

---

### List Delivery Attempts

```
GET /v1/webhooks/:id/deliveries
```

Lists the deliveries for one of your endpoints, newest first, so you can find a failing delivery and retry it by ID.

**Query Parameters**

| Parameter   | Type     | Description                                                        |
| ----------- | -------- | ------------------------------------------------------------------ |
| `page`      | `int`    | Page number (default `1`)                                          |
| `limit`     | `int`    | Items per page (default `20`, max `100`)                           |
| `status`    | `string` | `pending`, `success`, `failed` or `dead-letter`                    |
| `eventType` | `string` | Only deliveries for this event, e.g. `payment.completed`           |
| `from`      | ISO 8601 | Only deliveries created at or after this time                      |
| `to`        | ISO 8601 | Only deliveries created at or before this time                     |

**Response — `200 OK`**

```json
{
  "data": [
    {
      "id": "5f0c7a3e-6b52-4f4e-9d3b-0d6f1c2f9a10",
      "eventType": "payment.completed",
      "status": "failed",
      "attempts": 2,
      "responseCode": 500,
      "latencyMs": 182,
      "responseBody": "{\"error\":\"upstream timeout\"}",
      "error": "Request failed with status code 500",
      "lastAttemptAt": "2026-01-26T10:00:05.000Z",
      "createdAt": "2026-01-26T10:00:00.000Z"
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 20
}
```

`responseCode`, `latencyMs` and `responseBody` describe the latest attempt and are `null` until one has been made (or when the endpoint could not be reached). `responseBody` is cut to its first 1024 characters. Deliveries made before this field existed have no stored body.

**Error Responses**

| Status | Condition                                     |
| ------ | --------------------------------------------- |
| `400`  | Invalid filter, or `from` is after `to`       |
| `401`  | Missing or invalid JWT                        |
| `403`  | Endpoint belongs to another merchant          |
| `404`  | Endpoint not found                            |

## Event Filters

An endpoint can have a `filter`, so that it only receives events it cares about:

```json
{
  "url": "https://merchant.example.com/webhooks",
  "events": ["payment.completed", "refund.issued"],
  "filter": "amount > 1000 AND currency = \"USD\""
}
```

A filter is one or more comparisons (`field operator value`) joined with `AND` and `OR`. `AND` binds tighter than `OR`; use parentheses to group.

| Field | Type | Operators |
| --- | --- | --- |
| `amount` | number | `=` `!=` `>` `>=` `<` `<=` |
| `event`, `status`, `currency`, `reason`, `reference` | text, in single or double quotes | `=` `!=` |

- Text comparisons are case-sensitive.
- `amount` is the payment, refund, invoice or disputed amount, depending on the event. For refunds, `currency` is the payment's currency.
- A comparison on a field the event does not have never matches, not even with `!=`.
- Filters are checked when you save the endpoint. Unknown fields and syntax errors return `400` with the reason.
- Limits: 500 characters, 20 comparisons, 10 levels of parentheses.

Events that do not match are not sent. They appear in the delivery list with status `skipped`, and do not count in delivery stats. Replays (`POST /v1/webhooks/:id/replay`) apply the endpoint's current filter too, and replay progress reports the number `skipped`.

## Payload Envelope

Every webhook delivery uses the same envelope:

```json
{
  "event": "payment.completed",
  "timestamp": "2026-01-26T10:05:00.000Z",
  "data": {
    "...event-specific fields..."
  }
}
```

| Field       | Type     | Description                                  |
| ----------- | -------- | -------------------------------------------- |
| `event`     | `string` | The event type (e.g. `payment.completed`)    |
| `timestamp` | `string` | ISO-8601 UTC timestamp of when the event was dispatched |
| `data`      | `object` | Event-specific payload (entity snapshots)    |

The `data` object mirrors the persisted entity state at the moment of dispatch — consumers can use it directly without a follow-up API call.

### Thin Payloads

Set `payloadStyle` to `thin` when creating or updating an endpoint to receive only a reference to the object. Fetch the object from the API when you need its current state.

```json
{
  "id": "0b8f6c52-6a0e-4c0e-9a55-1f7f0f0b7c11",
  "type": "payment.completed",
  "object": { "type": "payment", "id": "123e4567-e89b-12d3-a456-426614174000" },
  "created": "2026-01-26T10:05:00.000Z"
}
```

The event name is in `type`, not `event`. `object.id` is `null` when the event has no single object. A refund that failed before it was recorded refers to its payment.

Signatures are computed the same way for both styles. Thin payloads look the same in every API version; the endpoint's version is still sent in `X-FacilPay-Api-Version`. REST hook subscriptions always receive snapshots.

### Dispute and Refund Lifecycle Payloads

Dispute lifecycle events use this payload shape:

```json
{
  "event": "dispute.updated",
  "timestamp": "2026-01-26T13:00:00.000Z",
  "data": {
    "disputeId": "789e4567-e89b-12d3-a456-426614174000",
    "paymentId": "123e4567-e89b-12d3-a456-426614174000",
    "status": "under_review",
    "reason": "fraud",
    "disputedAmount": "100.00",
    "timestamp": "2026-01-26T13:00:00.000Z"
  }
}
```

`dispute.resolved` and `dispute.closed` use the same shape with the corresponding terminal status. A status transition emits `dispute.updated` and, for those terminal states, the matching terminal event.

Refund lifecycle events use this payload shape:

```json
{
  "event": "refund.failed",
  "timestamp": "2026-01-26T11:00:00.000Z",
  "data": {
    "payment": { "id": "123e4567-e89b-12d3-a456-426614174000", "currency": "USD", "status": "PARTIALLY_REFUNDED" },
    "refund": { "id": "456e7890-e89b-12d3-a456-426614174000", "amount": "50.00", "reasonCode": "REQUESTED_BY_CUSTOMER", "reason": "Customer requested refund" },
    "status": "failed",
    "failureReason": "Stellar transaction rejected",
    "timestamp": "2026-01-26T11:00:00.000Z"
  }
}
```

### Invoice Lifecycle Payloads

All four `invoice.*` events share the same payload shape — the `status` field reflects the new state:

```json
{
  "event": "invoice.sent",
  "timestamp": "2026-01-26T10:05:00.000Z",
  "data": {
    "invoiceId": "123e4567-e89b-12d3-a456-426614174000",
    "number": "INV-000001",
    "customerEmail": "buyer@example.com",
    "customerName": "Buyer",
    "currency": "USD",
    "subtotal": "100.00",
    "taxRate": "10.00",
    "taxAmount": "10.00",
    "total": "110.00",
    "dueDate": "2030-01-01T00:00:00.000Z",
    "status": "OPEN",
    "paymentId": null,
    "lineItems": [
      {
        "description": "Consulting",
        "quantity": "2",
        "unitPrice": "50.00",
        "amount": "100.00",
        "productId": null
      }
    ]
  }
}
```

| Event             | `status` value | Fired when                                                        |
| ----------------- | -------------- | ----------------------------------------------------------------- |
| `invoice.sent`    | `OPEN`         | `POST /v1/invoices/:id/send` transitions a draft invoice to open |
| `invoice.paid`    | `PAID`         | A linked payment completes and marks the invoice paid            |
| `invoice.overdue` | `OVERDUE`      | An open invoice passes its due date (lazy on read or daily cron) |
| `invoice.voided`  | `VOID`         | `DELETE /v1/invoices/:id` (draft) or `POST /v1/invoices/:id/void` |

### Customer Lifecycle Payloads

All three `customer.*` events share the same payload shape:

```json
{
  "event": "customer.created",
  "timestamp": "2026-01-26T10:05:00.000Z",
  "data": {
    "customerId": "123e4567-e89b-12d3-a456-426614174000",
    "merchantId": "abc123-merchant-uuid",
    "email": "buyer@example.com",
    "name": "Jane Doe",
    "phone": "+1234567890",
    "metadata": { "tier": "gold" },
    "createdAt": "2026-01-26T10:00:00.000Z",
    "updatedAt": "2026-01-26T10:05:00.000Z"
  }
}
```

| Event               | Fired when                                            |
| ------------------- | ---------------------------------------------------- |
| `customer.created`  | `POST /v1/customers` creates a new customer          |
| `customer.updated`  | `PATCH /v1/customers/:id` updates customer details   |
| `customer.deleted`  | `DELETE /v1/customers/:id` soft-deletes a customer   |

### Checkout Session Payloads

Both `checkout.session.*` events use a lightweight payload referencing the session and (for completion) the resulting payment:

```json
{
  "event": "checkout.session.completed",
  "timestamp": "2026-01-26T10:05:00.000Z",
  "data": {
    "sessionId": "123e4567-e89b-12d3-a456-426614174000",
    "publicId": "abc123def456ghi789jkl012",
    "paymentId": "pay_abc123",
    "completedAt": "2026-01-26T10:05:00.000Z",
    "customerEmail": "buyer@example.com"
  }
}
```

| Event                       | Fired when                                                    |
| --------------------------- | ------------------------------------------------------------ |
| `checkout.session.completed` | `POST /v1/checkout/sessions/:publicId/complete` creates a payment and marks the session `COMPLETE` |
| `checkout.session.expired`  | Manual `POST /v1/checkout/sessions/:id/expire` or the 10-minute cron marks an `OPEN` session `EXPIRED` |

The `expired` payload replaces `paymentId`/`completedAt`/`customerEmail` with `expiredAt`.

## Request Headers

Every delivery includes these headers:

| Header                  | Description                                                                     |
| ----------------------- | ------------------------------------------------------------------------------- |
| `Content-Type`          | Always `application/json`                                                       |
| `X-FacilPay-Event`      | The event name (e.g. `payment.completed`)                                       |
| `X-FacilPay-Signature`  | Hex-encoded HMAC-SHA256 of the raw JSON body, keyed with the endpoint's `secret`. During a [secret rotation](#rotate-signing-secret) grace period: two comma-separated digests, new secret first |

## Signature Verification

FacilPay signs every delivery so you can verify that it came from us and wasn't tampered with.

### How It Works

1. The raw JSON body is serialized with `JSON.stringify(payload)`.
2. An HMAC-SHA256 digest is computed using the endpoint's `secret` (the `whsec_...` value returned at creation) as the key.
3. The hex-encoded result is sent in the `X-FacilPay-Signature` header.
4. While a secret rotation grace period is open, the header holds one digest per active secret, separated by commas and newest secret first (`<digest for new secret>,<digest for previous secret>`). Treat the delivery as authentic if **any** of them matches the digest you compute with a secret you hold. Outside a grace period the header is a single digest.

Because of step 4, split the header on `,` before comparing. A verifier that compares the whole header to a single digest rejects deliveries during the grace period.

### Verifying in Node.js

```javascript
const crypto = require('crypto');

function verifyWebhook(rawBody, signatureHeader, secret) {
  const expected = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest();

  // The header holds several comma-separated digests during a secret rotation.
  return String(signatureHeader)
    .split(',')
    .some((signature) => {
      const candidate = Buffer.from(signature.trim(), 'hex');
      // timingSafeEqual throws on different lengths, and keeps the comparison constant-time
      return (
        candidate.length === expected.length &&
        crypto.timingSafeEqual(candidate, expected)
      );
    });
}

// In your Express handler:
app.post('/webhooks', express.text({ type: 'application/json' }), (req, res) => {
  const signatureHeader = req.headers['x-facilpay-signature'];
  const isValid = verifyWebhook(req.body, signatureHeader, process.env.WEBHOOK_SECRET);

  if (!isValid) {
    return res.status(401).send('Invalid signature');
  }

  // Process the event...
  res.status(200).send('OK');
});
```

### Verifying in Python

```python
import hmac
import hashlib

def verify_webhook(raw_body: bytes, signature_header: str, secret: str) -> bool:
    expected = hmac.new(
        secret.encode(),
        raw_body,
        hashlib.sha256,
    ).hexdigest()
    # The header holds several comma-separated digests during a secret rotation.
    return any(
        hmac.compare_digest(signature.strip(), expected)
        for signature in signature_header.split(',')
    )
```

> **Security note:** Always use constant-time comparison (`crypto.timingSafeEqual` / `hmac.compare_digest`) to prevent timing attacks. Do **not** use `===` or `==` for signature comparison.

## Delivery Pipeline

### Architecture

Webhook deliveries are processed asynchronously via a **BullMQ** queue (named `webhooks`), backed by Redis. This decouples event emission from HTTP delivery and provides built-in retry capabilities.

**Flow:**

```
Event emitted
  → WebhooksService creates a WebhookDelivery record (status: pending)
  → Job added to BullMQ "webhooks" queue
  → WebhooksProcessor picks up the job
  → POST to endpoint URL with signed payload
  → Success? → status: success
  → Failure? → retry with exponential backoff (up to 5 retries)
  → All retries exhausted? → status: dead-letter
```

### Retry & Backoff Behavior

| Setting           | Value                                     |
| ----------------- | ----------------------------------------- |
| Max attempts      | **6** (1 initial + 5 retries)             |
| Backoff type      | Exponential                               |
| Base delay        | 1 second                                  |
| Timeout per attempt | 10 seconds                              |

Approximate retry schedule:

| Attempt | Delay after previous failure |
| ------- | ---------------------------- |
| 1       | (immediate)                  |
| 2       | ~1 s                         |
| 3       | ~2 s                         |
| 4       | ~4 s                         |
| 5       | ~8 s                         |
| 6       | ~16 s                        |

A delivery is treated as failed if the endpoint returns a non-2xx status code, times out (> 10 s), or a connection error occurs.

### Delivery Statuses

| Status        | Description                                                    |
| ------------- | -------------------------------------------------------------- |
| `pending`     | Delivery created, awaiting processing or retrying              |
| `success`     | Endpoint returned a 2xx response                               |
| `failed`      | Most recent attempt failed; more retries may follow            |
| `dead-letter` | All 6 attempts exhausted — delivery will not retry automatically |
| `skipped`     | Not sent because the event did not match the endpoint's filter |

### Dead-Lettering

After 6 consecutive failures a delivery is marked `dead-letter` and removed from the automatic retry cycle. Dead-lettered deliveries remain in the database for inspection and can be manually re-queued (see below).

## Manual Retry

```
POST /v1/webhooks/deliveries/:deliveryId/retry
```

Re-queues a `failed` or `dead-letter` delivery for a fresh 6-attempt cycle. The delivery status is reset to `pending`.

**Response — `200 OK`**

**Error Responses**

| Status | Condition                                          |
| ------ | -------------------------------------------------- |
| `403`  | Delivery is not in `failed` or `dead-letter` status |
| `404`  | Delivery not found                                 |

**Example**

```bash
curl -X POST https://api.facilpay.com/v1/webhooks/deliveries/456e7890-e89b-12d3-a456-426614174000/retry \
  -H "Authorization: Bearer <jwt>"
```

## Test Delivery

```
POST /v1/webhooks/:id/test
```

Fires a synthetic `test` event to the registered URL. Use this to verify your endpoint is reachable and your signature verification logic works correctly.

The test delivery goes through the same BullMQ pipeline (including signature and retries) as real deliveries.

**Sample Payload**

```json
{
  "event": "test",
  "timestamp": "2026-01-26T12:00:00.000Z",
  "data": {
    "message": "This is a test event from FacilPay",
    "endpointId": "123e4567-e89b-12d3-a456-426614174000"
  }
}
```

**Response — `200 OK`**

```json
{
  "delivered": false,
  "statusCode": null,
  "error": "Queued for delivery"
}
```

> **Note:** Because the test event is processed asynchronously via the queue, the immediate response indicates the delivery has been queued, not that it has been delivered. Monitor the delivery status via your endpoint's incoming requests.

**Error Responses**

| Status | Condition                            |
| ------ | ------------------------------------ |
| `401`  | Missing or invalid JWT               |
| `403`  | Endpoint belongs to another merchant |
| `404`  | Endpoint not found                   |

## Best-Practice Receipt Checklist

1. **Return 2xx immediately.** Perform any non-trivial processing asynchronously — the delivery will time out after 10 seconds.
2. **Verify the signature.** Compute HMAC-SHA256 of the raw request body with your endpoint secret and compare against `X-FacilPay-Signature` using constant-time comparison.
3. **Route on the event.** Use the `event` field (or the `X-FacilPay-Event` header) to dispatch to the appropriate handler.
4. **Deduplicate.** If your handler is not idempotent, track delivery IDs or data identifiers to avoid processing the same event twice (retries will re-deliver the same payload).
5. **Handle secret rotation gracefully.** Make your verifier split `X-FacilPay-Signature` on commas and accept any matching digest *before* you rotate. During the grace period FacilPay signs with both the old and the new secret, so you can deploy the new one without rejecting deliveries.
6. **Monitor dead letters.** Set up alerts for deliveries that reach `dead-letter` status — they indicate persistent connectivity or server issues on your end.

## Authentication & Permissions

All webhook management endpoints require a valid JWT in the `Authorization` header:

```http
Authorization: Bearer <your_jwt_token>
```

Ownership is enforced at the service layer — merchants can only create, view, update, and delete their own endpoints. Attempting to access another merchant's endpoint returns `403 Forbidden`.

| Role       | Can manage webhooks? |
| ---------- | -------------------- |
| **ADMIN**  | Yes                  |
| **USER**   | Yes                  |

## Mutual TLS (client certificates)

Some receivers, such as banks and enterprise gateways, require mutual TLS (mTLS):
the sender must show a client certificate during the TLS handshake. You can upload
one certificate and private key per HTTP endpoint. Every delivery to that endpoint
then presents the certificate.

| Method and path | Scope | Description |
| --- | --- | --- |
| `PUT /v1/webhooks/:id/client-certificate` | `webhooks:write` | Upload a certificate, or replace the current one |
| `GET /v1/webhooks/:id/client-certificate` | `webhooks:read` | Certificate and metadata (never the key) |
| `DELETE /v1/webhooks/:id/client-certificate` | `webhooks:write` | Remove it; later deliveries present no certificate |

```http
PUT /v1/webhooks/123e4567-e89b-12d3-a456-426614174000/client-certificate
Authorization: Bearer <your_jwt_token>
Content-Type: application/json

{
  "certificate": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----",
  "privateKey": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----",
  "passphrase": "only-if-the-key-is-encrypted"
}
```

```json
{
  "id": "5b1f7a52-3c3e-4d7e-9b57-3f8f2d3c9a10",
  "endpointId": "123e4567-e89b-12d3-a456-426614174000",
  "certificatePem": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n",
  "fingerprintSha256": "A9:55:02:A0:...:A7:B5",
  "subject": "CN=merchant-client.example.com\nO=Example Ltd",
  "issuer": "CN=Example Issuing CA",
  "serialNumber": "4482657FA5112D7D406B458E40A5BCFF234313EA",
  "notBefore": "2026-12-21T00:00:00.000Z",
  "notAfter": "2027-12-21T00:00:00.000Z",
  "expiresInDays": 365,
  "expiringSoon": false,
  "expiryWarningSentAt": null,
  "createdAt": "2026-12-21T10:00:00.000Z",
  "updatedAt": "2026-12-21T10:00:00.000Z"
}
```

**Validation.** An upload returns `400 Bad Request` when:

- `certificate` is not PEM-encoded X.509. You can add up to 4 intermediate
  certificates after the leaf certificate. Text outside the PEM blocks is rejected.
- `privateKey` is not a PEM private key (PKCS#8, PKCS#1 RSA or SEC1 EC), or does not
  match the certificate.
- The key is encrypted and `passphrase` is missing or wrong. FacilPay uses the
  passphrase once to decrypt the key and never stores it.
- The certificate has already expired.
- The endpoint is an SQS or EventBridge destination, or its URL does not start with
  `https://`.

**Key storage.** Private keys are encrypted at rest with AES-256-GCM using
`WEBHOOK_CLIENT_CERT_ENCRYPTION_KEY` (see [ENVIRONMENT.md](./ENVIRONMENT.md)). No API
response ever includes the key. If the encryption key is not configured, uploads
return `503`. If a stored key cannot be decrypted, for example after the encryption
key was changed, the delivery fails and is retried. It is never sent without the
certificate.

**Expiry warnings.** A daily job emails the merchant 30 days before a certificate
expires, once per certificate. Uploading a replacement resets the warning. The
`expiringSoon` field is `true` within those 30 days.

FacilPay still verifies your server's certificate as usual. mTLS only adds our
client certificate to the handshake. Configure your receiver to trust the issuer of
the certificate you uploaded.

Migration `1795600000002-CreateWebhookClientCertificates` creates the
`webhook_client_certificates` table. Deleting an endpoint deletes its certificate.
`npm run migrate:revert` drops the table.

## Amazon SQS and EventBridge destinations

`POST /v1/webhooks` also accepts `destinationType: "sqs"` or `"eventbridge"`.
Existing endpoints default to `http`. AWS destinations use `destinationArn` and
`roleArn` instead of `url`; custom HTTP headers are not supported for AWS.

```json
{
  "destinationType": "sqs",
  "destinationArn": "arn:aws:sqs:eu-west-1:123456789012:facilpay-events",
  "roleArn": "arn:aws:iam::123456789012:role/FacilPayEvents",
  "events": ["payment.completed", "refund.issued"],
  "apiVersion": "2026-10-01"
}
```

For EventBridge, set `destinationType` to `eventbridge` and `destinationArn` to
`arn:aws:events:eu-west-1:123456789012:event-bus/merchant-events`.
The role and destination must be in the same AWS account. This implementation
supports the commercial `aws` partition. Region is derived from the ARN.

The merchant role must trust the FacilPay deployment's AWS principal to call
`sts:AssumeRole`, with `sts:ExternalId` equal to the merchant's FacilPay ID:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "AWS": "arn:aws:iam::<FACILPAY_ACCOUNT_ID>:role/<FACILPAY_RUNTIME_ROLE>" },
    "Action": "sts:AssumeRole",
    "Condition": { "StringEquals": { "sts:ExternalId": "<FACILPAY_MERCHANT_ID>" } }
  }]
}
```

Grant the merchant role `sqs:SendMessage` on the queue, or `events:PutEvents` on
the event bus. The FacilPay runtime role also needs `sts:AssumeRole` permission
for the merchant role. Use deployment IAM credentials through the AWS SDK's
default credential provider chain; no merchant AWS credentials are stored.

Filtering and `apiVersion` serialization happen before queuing, exactly as for
HTTP webhooks. SQS receives the serialized payload as its message body.
EventBridge wraps it in `Detail`, uses source `com.facilpay`, and sets `DetailType`
to the event name. FIFO queues use the merchant ID as `MessageGroupId` and a
stable delivery-based deduplication ID. Consumers must still handle duplicates.

AWS failures use the same six delivery attempts, exponential backoff, dead-letter
status, manual retry, and `GET /v1/webhooks/:id/deliveries` logs. EventBridge
per-entry errors count as failures even if its HTTP response is 200.
Use `PATCH /v1/webhooks/:id` to update the role or destination ARN.

## REST hooks for Zapier and other no-code tools

REST hooks use API keys with `webhooks:write` for subscribe/unsubscribe and
`webhooks:read` for samples. Scoped OAuth access tokens can also be used.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | `/v1/hooks/subscribe` | Create a subscription and return its `id` |
| DELETE | `/v1/hooks/:id` | Remove an owned REST hook subscription (204) |
| GET | `/v1/hooks/samples/:eventType?apiVersion=2026-10-01` | Trigger samples / recent events |

```http
POST /v1/hooks/subscribe
X-API-Key: <merchant-api-key>
Content-Type: application/json

{
  "url": "https://hooks.zapier.com/hooks/catch/example/trigger/",
  "events": ["payment.completed"],
  "apiVersion": "2026-10-01"
}
```

Configure the no-code integration to pass its callback URL as `url`, persist the
returned `id`, and call DELETE when the user disconnects. REST hooks share the
webhook queue, signatures, filters, payload versions, retries, and delivery logs.
HTTP 410 Gone automatically unsubscribes and stops retries. An inactive
`rest_hook_gone` tombstone preserves its delivery history; create a new
subscription to reconnect. Other failures follow normal webhook retry rules.

The sample endpoint accepts every event type listed above. It returns up to 20
recent events belonging to the authenticated merchant, newest first, with a
stable top-level `id` for deduplication. Without history it returns a deterministic
sample with `data.sample: true`. Use it for trigger setup; polling integrations
should deduplicate by `id` and ignore these synthetic samples. The existing event
history retention and twenty-event polling window apply.

For OAuth setup and supported delegated endpoints, see [OAUTH.md](OAUTH.md).

