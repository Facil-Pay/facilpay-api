# Stellar

## Overview

FacilPay integrates with the [Stellar](https://stellar.org) network to support multi-sig transactions, trustline management, asset balance lookups, and testnet funding. All Stellar endpoints live under `/v1/stellar` and require a valid JWT.

The module supports two network modes:

| Mode   | `STELLAR_NETWORK` | Horizon network |
| ------ | ----------------- | --------------- |
| `test` | anything except `PUBLIC` | Testnet |
| `live` | `PUBLIC` | Public network |

Use `GET /v1/stellar/mode` to determine which mode the API is currently running in.

## Network Mode

```
GET /v1/stellar/mode
```

Returns whether the API is running in test or live mode.

**Response — `200 OK`**

```json
{
  "mode": "test"
}
```

| Field  | Type     | Description                          |
| ------ | -------- | ------------------------------------ |
| `mode` | `string` | `test` or `live`                     |

---

## Multi-Sig Transactions

When a payment requires more signatures than the source account's own signer weight (i.e. the account's `med_threshold` exceeds the source signer's weight), the transaction is not submitted immediately. Instead it is stored as a multi-sig transaction and signers are expected to add their signatures until the collected weight reaches the required threshold.

### List Multi-Sig Transactions

```
GET /v1/stellar/transactions
```

Returns multi-sig transactions, optionally filtered by status. Each transaction includes its current collected signature count versus the required threshold, so signers can discover which transactions still need their signature.

**Query Parameters**

| Parameter | Type     | Required | Description                                                                 |
| --------- | -------- | -------- | --------------------------------------------------------------------------- |
| `status`  | `string` | No       | Filter by transaction status. One of `pending_signatures`, `submitted`, `failed`. |

**Response — `200 OK`**

```json
[
  {
    "id": "123e4567-e89b-12d3-a456-426614174000",
    "xdr": "AAAAAgAAAAB...",
    "sourceAccount": "GABCD...",
    "status": "pending_signatures",
    "requiredSignatures": 3,
    "collectedSignatures": 1,
    "signers": ["GAX3..."],
    "transactionHash": null,
    "createdAt": "2026-01-26T10:00:00.000Z",
    "updatedAt": "2026-01-26T10:00:00.000Z"
  }
]
```

**`MultiSigTransactionStatus` values**

| Value                | Meaning                                        |
| -------------------- | ---------------------------------------------- |
| `pending_signatures` | Still collecting signatures toward the threshold |
| `submitted`          | Threshold reached and the transaction was submitted |
| `failed`             | The transaction failed                          |

**Error Responses**

| Status | Condition             |
| ------ | --------------------- |
| `401`  | Missing or invalid JWT |

---

### Sign a Multi-Sig Transaction

```
POST /v1/stellar/transactions/:id/sign
```

Adds a signature to a multi-sig transaction. Signatures accumulate toward the account's `med_threshold`. Once the collected signature weight reaches the required threshold, the transaction is automatically submitted to the network and its status changes to `submitted`.

**Path Parameters**

| Parameter | Type     | Description                          |
| --------- | -------- | ------------------------------------ |
| `id`      | `string` | Multi-sig transaction UUID           |

**Request Body**

```json
{
  "signature": "yG/5G2X4...",
  "publicKey": "GAX3..."
}
```

| Field       | Type     | Required | Description                                        |
| ----------- | -------- | -------- | -------------------------------------------------- |
| `signature` | `string` | Yes      | The base64-encoded signature for the transaction   |
| `publicKey` | `string` | Yes      | The public key of the signer                       |

**Response — `200 OK`**

Returns the updated multi-sig transaction. If the threshold was reached, `status` is `submitted` and `transactionHash` is populated.

```json
{
  "id": "123e4567-e89b-12d3-a456-426614174000",
  "xdr": "AAAAAgAAAAB...",
  "sourceAccount": "GABCD...",
  "status": "submitted",
  "requiredSignatures": 3,
  "collectedSignatures": 3,
  "signers": ["GAX3...", "GBY4...", "GCZ5..."],
  "transactionHash": "a1b2c3d4...",
  "createdAt": "2026-01-26T10:00:00.000Z",
  "updatedAt": "2026-01-26T10:00:00.000Z"
}
```

**Error Responses**

| Status | Condition                                                       |
| ------ | --------------------------------------------------------------- |
| `400`  | Invalid signature, signer already signed, signer not authorized, or transaction already submitted/failed |
| `401`  | Missing or invalid JWT                                          |
| `404`  | Transaction not found                                           |

---

## Assets & Trustlines

### SEP-41 Soroban Tokens

Merchants can enable Soroban tokens by contract ID. Enabling a token verifies
that the contract exposes SEP-41 `symbol()` and `decimals()` methods. Transfers
to `STELLAR_MERCHANT_ACCOUNT_ID` are polled from Soroban RPC every 10 seconds;
only enabled contract IDs are queried. Payment matching uses the Stellar
transaction memo as the payment external reference, checks the merchant, and
compares the transferred amount after converting its integer units using the
token's `decimals()`, matching the existing Horizon payment flow.

All endpoints require a JWT and are scoped to the authenticated merchant.

```
GET /v1/stellar/tokens
POST /v1/stellar/tokens
DELETE /v1/stellar/tokens/:contractId
```

Enable a token:

```json
{
  "contractId": "CCJZ5DGASBWQXR5MPFCJXMBI333XE5U3FSJTNQU7RIKE3P5GN2K2WYD5"
}
```

`GET` returns configured tokens, including disabled ones, with their contract
ID, symbol, decimals, and enabled state. `POST` returns the enabled token.
`DELETE` disables monitoring without deleting the token configuration.

Soroban RPC can be configured explicitly with `STELLAR_SOROBAN_RPC_URL`. When
unset, the service uses the public Soroban RPC endpoint for the configured
`STELLAR_NETWORK`. Apply migration
`1795500000000-CreateSep41Tokens` to create the token configuration table. The
migration is reversible with `npm run migrate:revert`.

---

### List Configured Assets

```
GET /v1/stellar/assets
```

Returns all Stellar assets configured for the authenticated merchant.

**Response — `200 OK`**

```json
[
  {
    "id": "123e4567-e89b-12d3-a456-426614174000",
    "merchantId": "abc123",
    "assetCode": "USDC",
    "assetIssuer": "GAX3...",
    "isAccepted": true,
    "trustlineAddedAt": "2026-01-26T10:00:00.000Z",
    "createdAt": "2026-01-26T10:00:00.000Z",
    "updatedAt": "2026-01-26T10:00:00.000Z"
  }
]
```

**Error Responses**

| Status | Condition             |
| ------ | --------------------- |
| `401`  | Missing or invalid JWT |

---

### Add a Trustline

```
POST /v1/stellar/assets/trustline
```

Adds a trustline for a Stellar asset and marks it as accepted. The API reads the issuer account's `home_domain` and checks `/.well-known/stellar.toml` for the asset. If the asset is not listed or the issuer cannot be verified, the request must include `confirmUnverified: true`. Verification is refreshed weekly.

**Request Body**

```json
{
  "assetCode": "USDC",
  "assetIssuer": "GAX3...",
  "confirmUnverified": false
}
```

| Field        | Type     | Required | Description                    |
| ------------ | -------- | -------- | ------------------------------ |
| `assetCode`  | `string` | Yes      | The asset code (e.g. `USDC`)   |
| `assetIssuer`| `string` | Yes      | The asset issuer public key    |
| `confirmUnverified` | `boolean` | No | Explicitly allow enabling the asset when issuer verification fails |

**Response — `200 OK`**

Returns the created or updated `StellarAsset`.

The response includes `isVerified`, `issuerHomeDomain`, and `verificationCheckedAt`. A verified asset has `isVerified: true`; an unverified asset can only be saved when explicitly confirmed.
Apply migration `1795600000000-AddStellarAssetVerification` to add verification fields. It can be reversed with `npm run migrate:revert`.

**Error Responses**

| Status | Condition             |
| ------ | --------------------- |
| `400`  | Missing required fields |
| `400`  | Issuer verification failed and `confirmUnverified` was not set to `true` |
| `401`  | Missing or invalid JWT |

---

### Remove a Trustline

```
DELETE /v1/stellar/assets/trustline
```

Removes a trustline for a Stellar asset by marking it as not accepted.

**Request Body**

```json
{
  "assetCode": "USDC",
  "assetIssuer": "GAX3..."
}
```

| Field        | Type     | Required | Description                    |
| ------------ | -------- | -------- | ------------------------------ |
| `assetCode`  | `string` | Yes      | The asset code (e.g. `USDC`)   |
| `assetIssuer`| `string` | Yes      | The asset issuer public key    |

**Response — `204 No Content`**

**Error Responses**

| Status | Condition             |
| ------ | --------------------- |
| `401`  | Missing or invalid JWT |
| `404`  | Asset not found        |

---

## Balances

```
GET /v1/stellar/balances
```

Returns current balances for all configured and accepted Stellar assets of the authenticated merchant.

**Response — `200 OK`**

```json
[
  {
    "assetCode": "USDC",
    "assetIssuer": "GAX3...",
    "balance": "1250.5000000"
  },
  {
    "assetCode": "XLM",
    "assetIssuer": "GABCD...",
    "balance": "0",
    "error": "Failed to fetch balance"
  }
]
```

| Field        | Type     | Description                                        |
| ------------ | -------- | -------------------------------------------------- |
| `assetCode`  | `string` | The asset code                                     |
| `assetIssuer`| `string` | The asset issuer public key                        |
| `balance`    | `string` | Current balance (as a string to preserve precision) |
| `error`      | `string` | Present only when the balance could not be fetched  |

**Error Responses**

| Status | Condition             |
| ------ | --------------------- |
| `401`  | Missing or invalid JWT |

---

## Testnet Funding

```
POST /v1/stellar/fund-testnet
```

Funds a Stellar testnet account with test lumens using [Friendbot](https://friendbot.stellar.org). This endpoint is **only available in test mode** and returns a `400` error when the API is running in live mode.

**Request Body**

```json
{
  "address": "GABCD..."
}
```

| Field     | Type     | Required | Description                    |
| --------- | -------- | -------- | ------------------------------ |
| `address` | `string` | Yes      | The testnet account to fund    |

**Response — `200 OK`**

Returns the Friendbot response payload.

**Error Responses**

| Status | Condition                                        |
| ------ | ------------------------------------------------ |
| `400`  | Invalid request or not in testnet mode            |
| `401`  | Missing or invalid JWT                            |
| `500`  | Failed to fund the testnet account                |

---

## Muxed Deposit Addresses (SEP-23)

Memos are optional for payers and often forgotten, which makes matching an
incoming deposit back to a payment unreliable. When a merchant opts in, each
payment gets its own [muxed account](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0023.md)
(`M...`) deposit address derived from the merchant's base account
(`STELLAR_MERCHANT_ACCOUNT_ID`). The embedded uint64 ID identifies the payment
on-chain, so no memo is needed.

The muxed ID is derived deterministically from the payment UUID, and the address
is stored on the payment as `depositAddress` (with the numeric ID in
`muxedId`).

### Per-merchant feature flag

Muxed addresses are rolled out gradually through merchant settings:

```
PATCH /v1/merchants/me/settings
```

```json
{
  "muxedAccountsEnabled": true
}
```

When the flag is off (the default), payment creation behaves exactly as before
and `depositAddress`/`muxedId` stay `null`. When the flag is on but
`STELLAR_MERCHANT_ACCOUNT_ID` is missing or invalid, no address is generated and
the payment keeps the legacy memo flow.

### Configurable memo templates

Merchants whose accounting tools read on-chain memos can define a memo template
in the same settings endpoint:

```
PATCH /v1/merchants/me/settings
```

```json
{
  "memoTemplate": "INV-{invoiceNumber}"
}
```

Supported placeholders:

| Placeholder        | Replaced with                                  |
| ------------------ | ---------------------------------------------- |
| `{paymentId}`      | The payment UUID                               |
| `{invoiceNumber}`  | The payment's invoice number (empty if unset)  |
| `{reference}`      | The payment's external reference (empty if unset) |

Stellar text memos are limited to **28 bytes**, so a template is rejected with a
`400` error when the rendered memo could exceed that limit. Because placeholder
values vary in length, validation renders the template with the longest
possible value for each placeholder (a full UUID for `{paymentId}` and a
28-byte value for `{invoiceNumber}`/`{reference}`) and rejects any template
whose worst-case rendering is longer than 28 bytes. Send `null` or an empty
string to clear the template and fall back to the default memo.

When a template is set, the rendered memo is used for the payment's SEP-7 URI
and QR code. Existing payments are never modified — only payments created after
the template is saved use it. Muxed-address payments keep working: the muxed
`depositAddress` is still generated and matching by `muxedId` takes precedence
over the memo, so a template does not break muxed matching.

### Payment responses

```json
{
  "id": "123e4567-e89b-12d3-a456-426614174000",
  "amount": "100.50",
  "currency": "USD",
  "status": "PENDING",
  "depositAddress": "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAAGZFQ",
  "muxedId": "441234567890123456"
}
```

`POST /v1/payments`, `POST /v1/payments/bulk` and `GET /v1/payments/:id` return
the generated address.

### Matching incoming deposits

`StellarHorizonStreamService` still streams payments for the merchant base
account. For each incoming payment it now:

1. Matches a pending payment by `muxedId` (from the Horizon `to_muxed_id`
   field) and verifies the amount.
2. Falls back to matching `externalReference` against the transaction memo when
   no payment matches the muxed ID.

Payments matched by muxed ID are confirmed even when the payer sent no memo. A
matched-but-underpaid deposit is not auto-confirmed and does not fall back to
memo matching.

### SEP-7 URIs and QR codes

`GET /v1/payments/:id/qr` (both `data=sep7` and `data=payment`) targets the
muxed `depositAddress` and omits the memo when one exists. For non-muxed
payments the memo is rendered from the merchant's `memoTemplate` when one is
configured.

---

## Payment Attempts

When a payer sends several partial or wrong-asset transactions for the same
payment, every on-chain transaction that is matched to the payment is recorded
as a payment attempt so support can see them all in one place.

Attempts are recorded by `StellarHorizonStreamService` (as transactions are
streamed from Horizon) and by `PaymentVerificationService` (when a payment is
verified). Duplicate transaction hashes are stored only once.

Each attempt records:

| Field     | Type     | Description                                                       |
| --------- | -------- | ----------------------------------------------------------------- |
| `txHash`  | `string` | The Stellar transaction hash (unique per payment)                 |
| `asset`   | `string` | The asset code of the transaction (e.g. `USDC`, `XLM`)            |
| `amount`  | `string` | The amount sent, as a string to preserve precision                |
| `outcome` | `string` | `matched` or `rejected`                                           |
| `reason`  | `string` | Why the attempt was rejected (e.g. `underpaid`, `wrong_asset`); `null` when matched |

Attempts are also included in the payment timeline.

### List Payment Attempts

```
GET /v1/payments/:id/attempts
```

Returns every matched and rejected transaction recorded for the payment,
newest first.

**Path Parameters**

| Parameter | Type     | Description              |
| --------- | -------- | ------------------------ |
| `id`      | `string` | Payment UUID             |

**Response — `200 OK`**

```json
[
  {
    "id": "123e4567-e89b-12d3-a456-426614174000",
    "paymentId": "123e4567-e89b-12d3-a456-426614174000",
    "txHash": "a1b2c3d4...",
    "asset": "USDC",
    "amount": "40.0000000",
    "outcome": "rejected",
    "reason": "underpaid",
    "createdAt": "2026-01-26T10:00:00.000Z"
  },
  {
    "id": "223e4567-e89b-12d3-a456-426614174000",
    "paymentId": "123e4567-e89b-12d3-a456-426614174000",
    "txHash": "e5f6a7b8...",
    "asset": "USDC",
    "amount": "100.5000000",
    "outcome": "matched",
    "reason": null,
    "createdAt": "2026-01-26T10:05:00.000Z"
  }
]
```

**Error Responses**

| Status | Condition                        |
| ------ | -------------------------------- |
| `401`  | Missing or invalid JWT           |
| `404`  | Payment not found                |

---

### Database

```bash
npm run migrate
npm run migrate:revert
```

Migration `AddMuxedAccountDepositAddresses1792800000000` adds
`payments.depositAddress`, `payments.muxedId` (both indexed) and
`merchant_settings.muxedAccountsEnabled`; the revert drops them.

Migration `AddMerchantMemoTemplate1792900000000` adds
`merchant_settings.memoTemplate`; the revert drops it.

Migration `AddPaymentAttempts1793000000000` creates the `payment_attempts`
table (`txHash`, `asset`, `amount`, `outcome`, `reason`, indexed by
`paymentId`, with a unique constraint on `(paymentId, txHash)`); the revert
drops the table.

---

## Saved Payout Recipients

Merchants who pay the same suppliers repeatedly can save them as payout
recipients instead of re-entering the destination address on every payout.
Recipients are scoped to the authenticated merchant and can be referenced by
`recipientId` when creating a payout.

All endpoints require a valid JWT and are scoped to the authenticated merchant.

```
GET    /v1/payout-recipients
POST   /v1/payout-recipients
GET    /v1/payout-recipients/:id
PATCH  /v1/payout-recipients/:id
DELETE /v1/payout-recipients/:id
```

### Create a Recipient

```
POST /v1/payout-recipients
```

**Request Body**

```json
{
  "name": "Acme Supplies",
  "stellarAddress": "GABCD...",
  "federationAddress": "supplier*example.com",
  "memo": "INV-1042",
  "assetCode": "USDC",
  "assetIssuer": "GAX3..."
}
```

| Field               | Type     | Required | Description                                                       |
| ------------------- | -------- | -------- | ----------------------------------------------------------------- |
| `name`              | `string` | Yes      | Human-readable label for the recipient                            |
| `stellarAddress`    | `string` | No*      | Stellar public key (`G...`)                                       |
| `federationAddress` | `string` | No*      | Stellar federation address (`name*domain`)                        |
| `memo`              | `string` | No       | Default memo attached to payouts to this recipient                |
| `assetCode`         | `string` | Yes      | Asset code (e.g. `USDC`, `XLM`)                                   |
| `assetIssuer`       | `string` | No       | Asset issuer public key; required for non-native assets           |

\* At least one of `stellarAddress` or `federationAddress` must be provided.
When a federation address is supplied it is resolved and the resulting Stellar
account is stored alongside it.

**Address verification**

On create the destination account is verified against Horizon:

- The account must exist on the network (otherwise `400`).
- For non-native assets, the account must hold a trustline for the requested
  asset (otherwise `400`).

**Step-up auth**

When step-up authentication is enabled for the merchant, creating a recipient
requires a valid step-up token (see the step-up auth documentation). Requests
without one are rejected with `403`.

**Response — `201 Created`**

```json
{
  "id": "123e4567-e89b-12d3-a456-426614174000",
  "merchantId": "abc123",
  "name": "Acme Supplies",
  "stellarAddress": "GABCD...",
  "federationAddress": "supplier*example.com",
  "memo": "INV-1042",
  "assetCode": "USDC",
  "assetIssuer": "GAX3...",
  "verifiedAt": "2026-01-26T10:00:00.000Z",
  "createdAt": "2026-01-26T10:00:00.000Z",
  "updatedAt": "2026-01-26T10:00:00.000Z"
}
```

### List Recipients

```
GET /v1/payout-recipients
```

Returns the merchant's saved recipients, newest first.

**Response — `200 OK`**

```json
[
  {
    "id": "123e4567-e89b-12d3-a456-426614174000",
    "merchantId": "abc123",
    "name": "Acme Supplies",
    "stellarAddress": "GABCD...",
    "federationAddress": null,
    "memo": "INV-1042",
    "assetCode": "USDC",
    "assetIssuer": "GAX3...",
    "verifiedAt": "2026-01-26T10:00:00.000Z",
    "createdAt": "2026-01-26T10:00:00.000Z",
    "updatedAt": "2026-01-26T10:00:00.000Z"
  }
]
```

### Get, Update and Delete a Recipient

```
GET    /v1/payout-recipients/:id
PATCH  /v1/payout-recipients/:id
DELETE /v1/payout-recipients/:id
```

`PATCH` accepts any subset of `name`, `stellarAddress`, `federationAddress`,
`memo`, `assetCode` and `assetIssuer`. When the destination address or asset
changes, the address is re-verified (existence and trustline) before the update
is saved. `DELETE` returns `204 No Content`.

**Error Responses**

| Status | Condition                                                       |
| ------ | --------------------------------------------------------------- |
| `400`  | Invalid address, account does not exist, or missing trustline   |
| `401`  | Missing or invalid JWT                                          |
| `403`  | Step-up authentication required                                 |
| `404`  | Recipient not found (or belongs to another merchant)            |

### Using a Recipient on a Payout

Payout creation accepts an optional `recipientId`:

```json
{
  "recipientId": "123e4567-e89b-12d3-a456-426614174000",
  "amount": "250.00",
  "assetCode": "USDC",
  "assetIssuer": "GAX3..."
}
```

When `recipientId` is supplied, the destination address, memo and asset are
taken from the saved recipient (explicit fields, if also provided, must match
the recipient). The recipient must belong to the authenticated merchant.

**Pre-payout re-validation**

Before each payout is submitted, the recipient's address is re-validated
against Horizon: the account must still exist and, for non-native assets, still
hold the trustline. If validation fails the payout is rejected with `400` and
the recipient's `verifiedAt` timestamp is not updated.

### Database

Migration `CreatePayoutRecipients1793100000000` creates the
`payout_recipients` table (`merchantId`, `name`, `stellarAddress`,
`federationAddress`, `memo`, `assetCode`, `assetIssuer`, `verifiedAt`,
indexed by `merchantId`); the revert drops the table.
