# Test Mode: Payment Simulation Sandbox

Test mode lets developers drive a payment to a final outcome without sending anything on the Stellar network. It is meant for building and testing integrations: webhook handlers, order fulfilment, email templates and dashboards can all be exercised in seconds instead of waiting for a real testnet transaction.

```
POST /v1/test/payments/:id/simulate
```

Code: `src/modules/payments/test-mode.controller.ts`, `src/modules/payments/dto/simulate-payment.dto.ts`, `src/modules/payments/guards/testnet-only.guard.ts` and `PaymentsService.simulate()` in `src/modules/payments/payments.service.ts`.

---

## Enabling Test Mode

Test mode is tied to the Stellar network the API runs on. There is no separate flag.

| `STELLAR_NETWORK` | Simulation endpoint |
|-------------------|---------------------|
| `TESTNET` (default) | Available |
| Any value other than `PUBLIC` | Available |
| `PUBLIC` (mainnet) | Returns `404 Not Found`, as if the route did not exist |

```bash
# .env for a sandbox / staging deployment
STELLAR_NETWORK=TESTNET
```

The `TestnetOnlyGuard` runs before authentication, so on a mainnet deployment the route answers `404` to everyone and does not reveal that it exists. Production deployments must run with `STELLAR_NETWORK=PUBLIC` (see [Environment Configuration](./ENVIRONMENT.md)).

## Who Can Call It

| Credential | Allowed? |
|------------|----------|
| User access token (`Authorization: Bearer <jwt>` from `POST /v1/auth/login`, Google or SEP-10 login) | Yes |
| API keys (in `X-API-Key` or as a bearer token) and OAuth app tokens | No — the controller uses `JwtAuthGuard` only, which accepts user access tokens |
| Step-up, MFA or other purpose-scoped tokens | No — rejected with `401 An access token is required` |
| No token | No — `401 Unauthorized` |

The usual JWT checks apply: the session must not be revoked and merchant security rules (for example IP allow-lists) are enforced.

**Ownership:** a merchant can only simulate their own payments. If the payment's `merchantId` is set and differs from the caller's user ID, the call fails with `403 You do not have permission to simulate this payment`. Payments created without a `merchantId` have no owner and can be simulated by any authenticated user.

## Request

| Part | Field | Type | Required | Description |
|------|-------|------|----------|-------------|
| Path | `id` | UUID | Yes | Payment to simulate. A non-UUID returns `400` |
| Body | `outcome` | enum | Yes | `COMPLETED`, `FAILED`, `EXPIRED` or `PARTIALLY_COMPLETED` |
| Body | `amount` | number | No | Only used with `PARTIALLY_COMPLETED`: the amount actually received (minimum `0.01`). Ignored for other outcomes |

Unknown fields, a missing or unknown `outcome`, or an invalid `amount` are rejected by request validation with `422 Unprocessable Entity`.

Only payments that are **not** in a terminal state can be simulated, which in practice means `PENDING` or `OVERDUE`. Payments that are already `COMPLETED`, `FAILED`, `CANCELLED`, `REFUNDED`, `PARTIALLY_REFUNDED`, `EXPIRED` or `PARTIALLY_COMPLETED` return:

```json
{
  "statusCode": 409,
  "message": "Cannot simulate outcome on payment already in terminal state: COMPLETED",
  "error": "Conflict"
}
```

### Example

```bash
# 1. Create a payment as usual
curl -X POST https://sandbox.api.facilpay.com/v1/payments \
  -H "Content-Type: application/json" \
  -d '{ "amount": 50, "currency": "USDC", "merchantId": "<your user id>" }'

# 2. Force it to complete
curl -X POST https://sandbox.api.facilpay.com/v1/test/payments/<payment id>/simulate \
  -H "Authorization: Bearer <access token>" \
  -H "Content-Type: application/json" \
  -d '{ "outcome": "COMPLETED" }'
```

**Response — `200 OK`**: the full payment object after the change, for example:

```json
{
  "id": "7b2c6a1e-4f7d-4a51-9a54-0f3f9d6b8c21",
  "merchantId": "3d6f0a8e-…",
  "amount": "50.00",
  "currency": "USDC",
  "status": "COMPLETED",
  "metadata": { "simulated": "true" },
  "...": "..."
}
```

## Simulated Outcomes

Every simulation sets `metadata.simulated` to the string `"true"` (existing metadata is kept) and pushes the new status to live payment-status streams (SSE). The rest depends on the outcome:

| Outcome | Payment changes | Webhook event | Other side effects |
|---------|-----------------|---------------|--------------------|
| `COMPLETED` | `status = COMPLETED` | `payment.completed` | Merchant "payment received" and payer "payment confirmed" emails; pending [payment splits](./PAYMENT_SPLITS.md) are paid out; the payment link's completion count is incremented; a linked invoice is marked paid; a reserved coupon redemption is counted |
| `FAILED` | `status = FAILED` | `payment.failed` | A reserved coupon redemption is released |
| `EXPIRED` | `status = EXPIRED`, `expiredAt = now` | `payment.expired` | A reserved coupon redemption is released |
| `PARTIALLY_COMPLETED` | `status = PARTIALLY_COMPLETED`; if `amount` is sent, `amount` is replaced by it and `feeAmount` / `netAmount` are recalculated with the merchant's fee settings | `payment.partially_completed` (see note) | Same emails and split payouts as `COMPLETED` |

### Webhook payloads

Webhooks are only sent when the payment has a `merchantId`, and only to that merchant's active endpoints subscribed to the event. They go through the normal delivery pipeline (queue, [signatures](./WEBHOOKS.md#signature-verification), retries, delivery log). The `data` object carries `simulated: true` so receivers can tell sandbox events apart:

```json
{
  "event": "payment.completed",
  "timestamp": "2026-12-01T10:00:00.000Z",
  "data": {
    "paymentId": "7b2c6a1e-4f7d-4a51-9a54-0f3f9d6b8c21",
    "amount": "50.00",
    "currency": "USDC",
    "status": "COMPLETED",
    "simulated": true
  }
}
```

`EXPIRED` simulations also include `expiredAt` in `data`. The envelope follows the endpoint's payload version (see [Webhooks](./WEBHOOKS.md)).

> **Note:** `payment.partially_completed` is not one of the event types an endpoint can subscribe to, so `PARTIALLY_COMPLETED` simulations currently produce no webhook delivery. Read the payment or listen to the SSE stream to observe that outcome.

If dispatching a webhook fails, the error is logged and the simulation still returns `200`.

## Differences from Real Testnet Payments

| | Real testnet payment | Simulated payment |
|---|---|---|
| On-chain transaction | Payer sends a Stellar testnet payment | None for the payment itself; no `transactionHash` is recorded |
| How the status changes | Detected and verified by the Stellar monitor / verification flow | Set directly by the API call |
| Amount checks | Received amount is compared with the expected amount (over/under-payment handling) | No check. `PARTIALLY_COMPLETED` uses whatever `amount` you send |
| Ledger | Completion writes double-entry [ledger](./LEDGER.md) entries | No ledger entries are written |
| Marker | — | `metadata.simulated = "true"` on the payment, `simulated: true` in webhook data |
| `payment.partially_completed` webhook | — | Not deliverable (see note above) |
| Available on mainnet | Yes | No (`404`) |

Things that **do** behave like a real payment and are worth knowing about:

- **Split payouts are real testnet transactions.** Completing a payment that has pending splits calls the Stellar service to pay each split recipient from the platform account on the configured network. Use funded testnet accounts as split recipients, or simulate payments without splits.
- **Emails are sent** to `merchantEmail` and `payerEmail` when set. Use test addresses.
- **Invoices, payment links and coupons are updated** as if the payment had really completed.
- A completed simulated payment counts towards the merchant's balance like any other completed payment.

## Errors

| Status | When |
|--------|------|
| `400` | `:id` is not a UUID |
| `401` | Missing, expired or non-access JWT |
| `403` | Payment belongs to another merchant |
| `404` | Payment not found, or the API runs with `STELLAR_NETWORK=PUBLIC` |
| `409` | Payment is already in a terminal state |
| `422` | Invalid body (`outcome` missing or unknown, `amount` < 0.01, unknown fields) |

## Related

- [Payments](./PAYMENT_VERIFICATION.md) — real payment verification
- [Webhooks](./WEBHOOKS.md) — delivery, signatures and retries
- [Testing](./TESTING.md) — automated tests; `test/simulate-payment.e2e-spec.ts` covers this endpoint
- [Stellar](./STELLAR.md) — network configuration
