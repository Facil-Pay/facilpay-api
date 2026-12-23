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
| `signatureScheme` | `string` | No | `hmac-sha256` (default) or `ed25519`. See [Choosing a Signature Scheme](#choosing-a-signature-scheme) |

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
| `400`  | Invalid URL or unknown event type                |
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
| `signatureScheme` | `string` | No    | Switch between `hmac-sha256` and `ed25519` signing  |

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
| `X-FacilPay-Signature`  | Depends on the endpoint's `signatureScheme`. `hmac-sha256` (default): hex-encoded HMAC-SHA256 of the raw JSON body, keyed with the endpoint's `secret`; during a [secret rotation](#rotate-signing-secret) grace period, two comma-separated digests, new secret first. `ed25519`: `t=<unix seconds>,kid=<key id>,ed25519=<base64url signature>` — see [Ed25519 Signatures](#ed25519-signatures) |
| `X-FacilPay-Api-Version` | Payload version of the endpoint (e.g. `2026-09-01`)                           |

## Signature Verification

FacilPay signs every delivery so you can verify that it came from us and wasn't tampered with. Each endpoint uses one of two schemes, set by its `signatureScheme` field:

| `signatureScheme`        | Signed with                                         | Verify with                                                        |
| ------------------------ | --------------------------------------------------- | ------------------------------------------------------------------ |
| `hmac-sha256` (default)  | The endpoint's own `secret` (`whsec_...`)           | The same secret (shared)                                           |
| `ed25519`                | A platform-wide Ed25519 private key                 | The public keys from [`GET /v1/webhooks/public-keys`](#fetching-public-keys) |

The rest of this section describes `hmac-sha256`. For `ed25519`, see [Ed25519 Signatures](#ed25519-signatures).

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

## Ed25519 Signatures

With the `ed25519` scheme, FacilPay signs deliveries with an asymmetric platform key. Receivers verify with a **public** key, so there is no per-endpoint secret to store or leak, and a compromised receiver cannot forge deliveries. Signatures also carry a timestamp, which lets receivers reject replayed deliveries.

Ed25519 applies to `http` destinations only. SQS and EventBridge destinations are not signed.

### Choosing a Signature Scheme

Pick the scheme per endpoint with `signatureScheme` when you register it:

```bash
curl -X POST https://api.facilpay.com/v1/webhooks \
  -H "Authorization: Bearer <jwt>" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://merchant.example.com/webhooks",
    "events": ["payment.completed"],
    "signatureScheme": "ed25519"
  }'
```

or switch an existing endpoint:

```bash
curl -X PATCH https://api.facilpay.com/v1/webhooks/<endpoint-id> \
  -H "Authorization: Bearer <jwt>" \
  -H "Content-Type: application/json" \
  -d '{ "signatureScheme": "ed25519" }'
```

Accepted values are `hmac-sha256` (default when omitted) and `ed25519`; anything else is rejected by request validation (`422`). The endpoint's `signatureScheme` is returned with the endpoint object. The switch applies to the next delivery attempt, including retries of earlier events, so deploy the Ed25519 verifier on your receiver **before** switching.

The endpoint still gets a `secret` with the `ed25519` scheme, but it is not used to sign deliveries.

### Header Format

```
X-FacilPay-Signature: t=1795000000,kid=whk_3f9a1c2b7d4e5f60,ed25519=Zm9vYmFy...
```

| Part      | Description                                                                 |
| --------- | --------------------------------------------------------------------------- |
| `t`       | Unix timestamp (seconds) at which the delivery attempt was signed           |
| `kid`     | ID of the platform key that signed it (`whk_` + 16 hex characters)          |
| `ed25519` | Ed25519 signature, **base64url** encoded without padding                    |

The signed message is the UTF-8 string `<t>.<raw body>` — the timestamp, a literal `.`, then the exact request body bytes:

```
1795000000.{"event":"payment.completed","data":{...}}
```

Every attempt (including retries) is signed again with a fresh `t`.

### Fetching Public Keys

```
GET /v1/webhooks/public-keys
```

Public and unauthenticated. Returns the key that currently signs deliveries plus any rotated-out keys still inside their grace period:

```bash
curl https://api.facilpay.com/v1/webhooks/public-keys
```

**Response — `200 OK`**

```json
{
  "keys": [
    {
      "kid": "whk_3f9a1c2b7d4e5f60",
      "algorithm": "ed25519",
      "status": "active",
      "publicKey": "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
      "publicKeyPem": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n-----END PUBLIC KEY-----\n",
      "createdAt": "2026-11-20T10:00:00.000Z",
      "expiresAt": null
    }
  ]
}
```

| Field          | Description                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------- |
| `kid`          | Key ID. Match it against `kid` in `X-FacilPay-Signature`                                     |
| `algorithm`    | Always `ed25519`                                                                             |
| `status`       | `active` — signs new deliveries. `retiring` — rotated out, still valid until `expiresAt`     |
| `publicKey`    | Raw 32-byte public key, base64url (the JWK `x` value)                                        |
| `publicKeyPem` | The same key as an SPKI PEM                                                                  |
| `createdAt`    | When the key was generated                                                                   |
| `expiresAt`    | `null` for the active key; for a retiring key, when it stops being published                 |

The first key is generated automatically the first time an `ed25519` delivery is signed, so the list is empty until then.

### Key Rotation

Platform admins rotate the signing key with:

```
POST /v1/webhooks/public-keys/rotate
```

```bash
curl -X POST https://api.facilpay.com/v1/webhooks/public-keys/rotate \
  -H "Authorization: Bearer <admin-jwt>" \
  -H "Content-Type: application/json" \
  -d '{ "gracePeriodHours": 72 }'
```

| Field              | Type      | Required | Description                                                                                         |
| ------------------ | --------- | -------- | --------------------------------------------------------------------------------------------------- |
| `gracePeriodHours` | `integer` | No       | 0–720. How long the outgoing key stays published as `retiring`. Defaults to `WEBHOOK_SIGNING_KEY_GRACE_PERIOD_HOURS` (72). `0` unpublishes it immediately |

Returns `200` with the same `{ "keys": [...] }` body as the list endpoint, new key first. Requires the `ADMIN` role (`401` without a JWT, `403` for other roles).

After a rotation a new key signs deliveries right away (API instances may keep using the old key for up to a minute while their cached copy expires), and the old key stays in the list as `retiring` until `expiresAt`. Receivers should therefore:

1. **Cache keys by `kid`.** Fetch `GET /v1/webhooks/public-keys` at startup and keep a `kid → key` map.
2. **Refetch on an unknown `kid`.** If a delivery names a `kid` you don't have, refetch the list once and retry the lookup. Rate-limit refetches (for example at most once a minute) so forged headers cannot make you hammer the endpoint.
3. **Never pin a single key.** Accept any `kid` that is in the published list.
4. **Keep the list fresh.** Refresh it periodically (for example hourly) so retiring keys drop out after `expiresAt`.

### Verification Steps

1. Read the **raw** request body; do not re-serialize parsed JSON.
2. Parse `X-FacilPay-Signature` into `t`, `kid` and `ed25519`. Reject if any part is missing.
3. Reject if `|now - t|` is more than **300 seconds** (the tolerance FacilPay recommends).
4. Look up the public key for `kid`.
5. Verify the base64url-decoded signature over `<t>.<raw body>` with that key.

### Verifying Ed25519 in Node.js

Uses only the built-in `crypto` module (Node 16+) and the global `fetch` (Node 18+).

```javascript
const crypto = require('crypto');
const express = require('express');

const TOLERANCE_SECONDS = 300;
let keys = new Map(); // kid -> KeyObject
let lastFetch = 0;

async function refreshKeys() {
  if (Date.now() - lastFetch < 60_000) return; // at most once a minute
  lastFetch = Date.now();
  const res = await fetch('https://api.facilpay.com/v1/webhooks/public-keys');
  const { keys: list } = await res.json();
  keys = new Map(list.map((k) => [k.kid, crypto.createPublicKey(k.publicKeyPem)]));
}

function parseHeader(header) {
  const parts = Object.fromEntries(
    String(header || '')
      .split(',')
      .map((part) => {
        const i = part.indexOf('=');
        return [part.slice(0, i).trim(), part.slice(i + 1).trim()];
      }),
  );
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.kid || !parts.ed25519) return null;
  return { t, kid: parts.kid, signature: parts.ed25519 };
}

async function verifyEd25519Webhook(rawBody, header) {
  const parsed = parseHeader(header);
  if (!parsed) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - parsed.t) > TOLERANCE_SECONDS) return false;

  if (!keys.has(parsed.kid)) await refreshKeys();
  const publicKey = keys.get(parsed.kid);
  if (!publicKey) return false;

  try {
    return crypto.verify(
      null, // Ed25519 takes no digest algorithm
      Buffer.from(`${parsed.t}.${rawBody}`, 'utf8'),
      publicKey,
      Buffer.from(parsed.signature, 'base64url'),
    );
  } catch {
    return false;
  }
}

const app = express();
app.post('/webhooks', express.text({ type: 'application/json' }), async (req, res) => {
  if (!(await verifyEd25519Webhook(req.body, req.headers['x-facilpay-signature']))) {
    return res.status(401).send('Invalid signature');
  }
  // Process the event...
  res.status(200).send('OK');
});
```

### Verifying Ed25519 in Python

Uses the [`cryptography`](https://cryptography.io/) and [`requests`](https://requests.readthedocs.io/) packages.

```python
import base64
import time

import requests
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.serialization import load_pem_public_key

PUBLIC_KEYS_URL = "https://api.facilpay.com/v1/webhooks/public-keys"
TOLERANCE_SECONDS = 300
_keys = {}
_last_fetch = 0.0


def _refresh_keys() -> None:
    global _keys, _last_fetch
    if time.time() - _last_fetch < 60:  # at most once a minute
        return
    _last_fetch = time.time()
    data = requests.get(PUBLIC_KEYS_URL, timeout=10).json()
    _keys = {k["kid"]: load_pem_public_key(k["publicKeyPem"].encode()) for k in data["keys"]}


def _b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def verify_ed25519_webhook(raw_body: bytes, header: str) -> bool:
    try:
        parts = dict(part.strip().split("=", 1) for part in header.split(","))
        timestamp = int(parts["t"])
        kid = parts["kid"]
        signature = _b64url_decode(parts["ed25519"])
    except (KeyError, ValueError):
        return False

    if abs(int(time.time()) - timestamp) > TOLERANCE_SECONDS:
        return False

    if kid not in _keys:
        _refresh_keys()
    public_key = _keys.get(kid)
    if public_key is None:
        return False

    try:
        public_key.verify(signature, f"{timestamp}.".encode() + raw_body)
        return True
    except InvalidSignature:
        return False
```

In Flask, pass `request.get_data()` as `raw_body` and `request.headers["X-FacilPay-Signature"]` as `header`.

### Server Configuration

| Variable                                   | Required for `ed25519` | Default | Description                                                                                         |
| ------------------------------------------ | ---------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `WEBHOOK_SIGNING_KEYS_ENCRYPTION_KEY`      | Yes                    | —       | Secret used (via SHA-256 → AES-256-GCM) to encrypt the private signing keys stored in the database. Without it, `ed25519` deliveries fail and are retried |
| `WEBHOOK_SIGNING_KEY_GRACE_PERIOD_HOURS`   | No                     | `72`    | Default time a rotated-out key stays published as `retiring`                                        |

Changing `WEBHOOK_SIGNING_KEYS_ENCRYPTION_KEY` makes the stored private keys unreadable, so `ed25519` deliveries fail until a new key exists. If you change it, call `POST /v1/webhooks/public-keys/rotate` right after deploying: rotation creates a key encrypted with the new value, and the old public keys stay published (they are stored unencrypted) for the grace period.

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
2. **Verify the signature.** For `hmac-sha256` endpoints, compute HMAC-SHA256 of the raw request body with your endpoint secret and compare against `X-FacilPay-Signature` using constant-time comparison. For `ed25519` endpoints, check the timestamp and verify the signature with the published key for its `kid` (see [Ed25519 Signatures](#ed25519-signatures)).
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

