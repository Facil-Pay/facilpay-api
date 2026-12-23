# Checkout Sessions

## Overview

Checkout sessions provide a hosted, one-time payment page for collecting payments without building a custom checkout form. Merchants create a session with line items and redirect URLs, then send the payer to a public checkout page using the `publicId`.

Sessions have a status lifecycle: `OPEN` → `COMPLETE` or `EXPIRED`. Merchants can manually expire open sessions.

Session creation accepts an optional `storefrontId`. If omitted, the
merchant's default storefront is used. Hosted checkout uses the selected
storefront's branding and verified custom domain, and the public session
response includes its support email and URL.

---

## Session Object

```json
{
  "id": "123e4567-e89b-12d3-a456-426614174000",
  "publicId": "abc123def456",
  "merchantId": "abc123-merchant-uuid",
  "lineItems": [
    {
      "productId": "prod_123",
      "name": "Product 1",
      "description": "A great product",
      "quantity": 2,
      "unitAmount": 1000
    }
  ],
  "currency": "USD",
  "total": 2000,
  "customerId": "cus_123",
  "customerEmail": "customer@example.com",
  "successUrl": "https://example.com/success",
  "cancelUrl": "https://example.com/cancel",
  "expiresAt": "2026-10-17T12:00:00.000Z",
  "status": "OPEN",
  "paymentId": null,
  "locale": "en",
  "crossSellProductIds": ["prod_456", "prod_789"],
  "createdAt": "2026-10-17T10:30:00.000Z",
  "updatedAt": "2026-10-17T10:30:00.000Z"
}
```

| Field | Type | Description |
|-------|------|-------------|
| `id` | UUID | Internal session identifier |
| `publicId` | String | Public-facing ID for payer URLs (32-character alphanumeric) |
| `merchantId` | UUID | Owner merchant identifier |
| `lineItems` | Array | List of line items (see LineItem schema below) |
| `currency` | String | ISO 4217 currency code (e.g., `USD`) |
| `total` | Number | Total amount in smallest currency unit (e.g., cents) |
| `customerId` | String | Optional customer ID from merchant system |
| `customerEmail` | String | Optional customer email |
| `successUrl` | String | Redirect URL on successful payment |
| `cancelUrl` | String | Redirect URL when payer cancels |
| `expiresAt` | Timestamp | Session expiry time |
| `status` | Enum | Session status: `OPEN`, `COMPLETE`, `EXPIRED` |
| `paymentId` | UUID | Associated payment ID (null until payment is created) |
| `locale` | String | Locale used for hosted checkout UI strings (e.g., `en`, `de`, `fr`, `es`, `auto`) |
| `crossSellProductIds` | Array | Optional list of product IDs suggested to the buyer as cross-sells |
| `createdAt` | Timestamp | Creation timestamp |
| `updatedAt` | Timestamp | Last update timestamp |

### LineItem Schema

```json
{
  "productId": "prod_123",
  "name": "Product 1",
  "description": "A great product",
  "quantity": 2,
  "unitAmount": 1000,
  "adjustableQuantity": {
    "enabled": true,
    "min": 1,
    "max": 10
  }
}
```

| Field | Type | Description |
|-------|------|-------------|
| `productId` | String | Optional product ID from catalog |
| `name` | String | Item name (max 200 characters, optional if `productId` is provided) |
| `description` | String | Item description (max 500 characters, optional) |
| `quantity` | Number | Quantity (positive integer) |
| `unitAmount` | Number | Unit amount in smallest currency unit (optional if `productId` is provided) |
| `adjustableQuantity` | Object | Optional buyer quantity adjustment config (see below) |

#### AdjustableQuantity Schema

```json
{
  "enabled": true,
  "min": 1,
  "max": 10
}
```

| Field | Type | Description |
|-------|------|-------------|
| `enabled` | Boolean | Whether the buyer may change this item's quantity on the hosted checkout page |
| `min` | Number | Minimum allowed quantity (default: `1`) |
| `max` | Number | Maximum allowed quantity (default: `99`) |

When `adjustableQuantity` is omitted, the item is not adjustable by the buyer.

---

## Session Status

| Status | Description |
|--------|-------------|
| `OPEN` | Session is active and awaiting payment |
| `COMPLETE` | Payment was successfully completed |
| `EXPIRED` | Session expired (either manually or automatically after `expiresAt`) |

---

## Create a Checkout Session

```
POST /v1/checkout/sessions
Authorization: Bearer <access_token>
```

**Request Body:**
```json
{
  "lineItems": [
    {
      "productId": "prod_123",
      "name": "Product 1",
      "description": "A great product",
      "quantity": 2,
      "unitAmount": 1000
    },
    {
      "name": "Product 2",
      "quantity": 1,
      "unitAmount": 1500
    }
  ],
  "currency": "USD",
  "customerId": "cus_123",
  "customerEmail": "customer@example.com",
  "successUrl": "https://example.com/success",
  "cancelUrl": "https://example.com/cancel",
  "expiresInMinutes": 30,
  "locale": "auto",
  "crossSellProductIds": ["prod_456", "prod_789"]
}
```

- `lineItems` (required) — Array of line items. Each item must have `quantity` and either `name`+`unitAmount` or `productId`. Each item may also include `adjustableQuantity: { enabled, min, max }`.
- `currency` (required) — ISO 4217 currency code (e.g., `USD`, `EUR`).
- `customerId` (optional) — Customer ID from merchant system (max 200 characters).
- `customerEmail` (optional) — Customer email address.
- `successUrl` (required) — Redirect URL on successful payment.
- `cancelUrl` (required) — Redirect URL when payer cancels.
- `expiresInMinutes` (optional) — Session expiry in minutes (default: 30, min: 5, max: 1440).
- `locale` (optional) — Locale for hosted checkout UI strings (default: `en`). Use `auto` to detect the locale from the request `Accept-Language` header. Unsupported locales fall back to English.
- `crossSellProductIds` (optional) — Array of product IDs to suggest to the buyer as cross-sells. Only active products belonging to the same merchant are accepted; any other product ID returns `400 Bad Request`.

**Response (200 OK):**
```json
{
  "id": "123e4567-e89b-12d3-a456-426614174000",
  "publicId": "abc123def456",
  "merchantId": "abc123-merchant-uuid",
  "lineItems": [
    {
      "productId": "prod_123",
      "name": "Product 1",
      "description": "A great product",
      "quantity": 2,
      "unitAmount": 1000
    },
    {
      "name": "Product 2",
      "quantity": 1,
      "unitAmount": 1500
    }
  ],
  "currency": "USD",
  "total": 3500,
  "customerId": "cus_123",
  "customerEmail": "customer@example.com",
  "successUrl": "https://example.com/success",
  "cancelUrl": "https://example.com/cancel",
  "expiresAt": "2026-10-17T11:00:00.000Z",
  "status": "OPEN",
  "paymentId": null,
  "locale": "auto",
  "crossSellProductIds": ["prod_456", "prod_789"],
  "createdAt": "2026-10-17T10:30:00.000Z",
  "updatedAt": "2026-10-17T10:30:00.000Z"
}
```

The payer URL is: `https://yourdomain.com/checkout/{publicId}`

**Response (400 Bad Request):**
```json
{
  "statusCode": 400,
  "message": [
    "lineItems must be an array",
    "currency must be a valid ISO 4217 currency code"
  ],
  "error": "Bad Request"
}
```

**Response (401 Unauthorized):**
```json
{
  "statusCode": 401,
  "message": "Missing or invalid JWT",
  "error": "Unauthorized"
}
```

---

## List Checkout Sessions

```
GET /v1/checkout/sessions?limit=20&offset=0
Authorization: Bearer <access_token>
```

Returns all checkout sessions for the authenticated merchant.

**Query Parameters:**
- `limit` (optional) — Number of sessions to return (default: 20)
- `offset` (optional) — Number of sessions to skip (default: 0)

**Response (200 OK):**
```json
{
  "sessions": [
    {
      "id": "123e4567-e89b-12d3-a456-426614174000",
      "publicId": "abc123def456",
      "merchantId": "abc123-merchant-uuid",
      "lineItems": [...],
      "currency": "USD",
      "total": 2000,
      "status": "OPEN",
      "createdAt": "2026-10-17T10:30:00.000Z"
    }
  ],
  "total": 1
}
```

**Response (401 Unauthorized):**
```json
{
  "statusCode": 401,
  "message": "Missing or invalid JWT",
  "error": "Unauthorized"
}
```

---

## Get a Checkout Session

```
GET /v1/checkout/sessions/:id
Authorization: Bearer <access_token>
```

Returns a checkout session by its internal ID. Only returns sessions owned by the authenticated merchant.

**Response (200 OK):**
```json
{
  "id": "123e4567-e89b-12d3-a456-426614174000",
  "publicId": "abc123def456",
  "merchantId": "abc123-merchant-uuid",
  "lineItems": [...],
  "currency": "USD",
  "total": 2000,
  "successUrl": "https://example.com/success",
  "cancelUrl": "https://example.com/cancel",
  "expiresAt": "2026-10-17T11:00:00.000Z",
  "status": "OPEN",
  "paymentId": null,
  "createdAt": "2026-10-17T10:30:00.000Z",
  "updatedAt": "2026-10-17T10:30:00.000Z"
}
```

**Response (404 Not Found):**
```json
{
  "statusCode": 404,
  "message": "Session not found",
  "error": "Not Found"
}
```

Sessions owned by other merchants return 404.

**Response (401 Unauthorized):**
```json
{
  "statusCode": 401,
  "message": "Missing or invalid JWT",
  "error": "Unauthorized"
}
```

---

## Expire a Checkout Session

```
POST /v1/checkout/sessions/:id/expire
Authorization: Bearer <access_token>
```

Manually expires an `OPEN` checkout session. Sessions in `COMPLETE` or `EXPIRED` status cannot be expired.

**Response (200 OK):**
```json
{
  "id": "123e4567-e89b-12d3-a456-426614174000",
  "publicId": "abc123def456",
  "status": "EXPIRED",
  "expiresAt": "2026-10-17T11:00:00.000Z",
  "updatedAt": "2026-10-17T10:45:00.000Z"
}
```

**Response (400 Bad Request):**
```json
{
  "statusCode": 400,
  "message": "Session is not open or already expired",
  "error": "Bad Request"
}
```

**Response (404 Not Found):**
```json
{
  "statusCode": 404,
  "message": "Session not found",
  "error": "Not Found"
}
```

**Response (401 Unauthorized):**
```json
{
  "statusCode": 401,
  "message": "Missing or invalid JWT",
  "error": "Unauthorized"
}
```

---

## Public Checkout Page

```
GET /v1/checkout/sessions/:publicId/public
```

Returns public checkout session info for payers. **No authentication required.**

**Response (200 OK):**
```json
{
  "merchantDisplayName": "My Store",
  "merchantLogo": "https://storage.example.com/logo.png",
  "primaryColor": "#1a1a2e",
  "lineItems": [
    {
      "id": "item_123",
      "name": "Product 1",
      "quantity": 2,
      "unitAmount": 1000,
      "adjustableQuantity": {
        "enabled": true,
        "min": 1,
        "max": 10
      }
    }
  ],
  "totalFormatted": "$20.00",
  "status": "OPEN",
  "isExpired": false,
  "successUrl": "https://example.com/success",
  "cancelUrl": "https://example.com/cancel",
  "locale": "de",
  "uiStrings": {
    "payNow": "Jetzt bezahlen",
    "orderSummary": "Bestellübersicht",
    "total": "Gesamt",
    "expired": "Diese Sitzung ist abgelaufen",
    "addToOrder": "Zur Bestellung hinzufügen",
    "suggestedProducts": "Das könnte Ihnen auch gefallen"
  },
  "crossSellProducts": [
    {
      "productId": "prod_456",
      "name": "Related Product",
      "description": "Pairs well with Product 1",
      "unitAmount": 1500,
      "currency": "USD",
      "priceFormatted": "$15.00"
    }
  ]
}
```

- `merchantDisplayName` — Merchant branding display name
- `merchantLogo` — Merchant logo URL (nullable)
- `primaryColor` — Merchant primary brand color
- `lineItems` — Line items for the session (each includes its `id` and `adjustableQuantity` config)
- `totalFormatted` — Human-readable total (e.g., `$20.00`)
- `status` — Session status (`OPEN`, `COMPLETE`, `EXPIRED`)
- `isExpired` — Whether the session is expired (status is `EXPIRED` or past `expiresAt`)
- `successUrl` — Success redirect URL
- `cancelUrl` — Cancel redirect URL
- `locale` — Effective locale used for the UI strings (resolved from the session `locale`; `auto` is resolved from the request `Accept-Language` header, unsupported locales fall back to `en`)
- `uiStrings` — Translated hosted checkout UI strings from the i18n bundles (same locale set as email i18n)
- `crossSellProducts` — Suggested cross-sell products with prices (only active products of the same merchant; empty array when none are configured)

**Response (404 Not Found):**
```json
{
  "statusCode": 404,
  "message": "Session not found",
  "error": "Not Found"
}
```

**Response (410 Gone):**
```json
{
  "statusCode": 410,
  "message": "Session has expired",
  "error": "Gone"
}
```

---

## Add a Cross-Sell Item to a Session

```
POST /v1/checkout/sessions/:publicId/line-items
```

Adds one of the session's suggested cross-sell products to the session as a new line item. **No authentication required.**

**Request Body:**
```json
{
  "productId": "prod_456",
  "quantity": 1
}
```

- `productId` (required) — Must be one of the session's `crossSellProductIds`; otherwise `400 Bad Request`.
- `quantity` (optional) — Quantity to add (default: `1`, positive integer).

**Response (200 OK):**
```json
{
  "id": "123e4567-e89b-12d3-a456-426614174000",
  "lineItems": [
    {
      "id": "item_123",
      "productId": "prod_123",
      "name": "Product 1",
      "quantity": 2,
      "unitAmount": 1000
    },
    {
      "id": "item_124",
      "productId": "prod_456",
      "name": "Related Product",
      "quantity": 1,
      "unitAmount": 1500
    }
  ],
  "total": 3500,
  "totalFormatted": "$35.00",
  "discountAmount": 0,
  "status": "OPEN"
}
```

- Totals, tax and coupon discounts are recalculated after the item is added.
- Items cannot be added once the session is `COMPLETE` or `EXPIRED` (or past `expiresAt`) — returns `400 Bad Request`.
- Inventory limits (if set on the product) are respected; exceeding them returns `422 Unprocessable Entity`.

**Response (400 Bad Request):**
```json
{
  "statusCode": 400,
  "message": "Product is not a suggested cross-sell for this session",
  "error": "Bad Request"
}
```

**Response (422 Unprocessable Entity):**
```json
{
  "statusCode": 422,
  "message": "Requested quantity exceeds available inventory",
  "error": "Unprocessable Entity"
}
```

---

## Adjust a Line Item Quantity

```
PATCH /v1/checkout/sessions/:publicId/line-items/:itemId
```

Updates the quantity of a line item on an open session. **No authentication required.**

**Request Body:**
```json
{
  "quantity": 3
}
```

- `quantity` (required) — New quantity (positive integer). Must be within the item's `adjustableQuantity.min`/`max` when `adjustableQuantity.enabled` is `true`.

**Response (200 OK):**
```json
{
  "id": "123e4567-e89b-12d3-a456-426614174000",
  "lineItems": [
    {
      "id": "item_123",
      "productId": "prod_123",
      "name": "Product 1",
      "quantity": 3,
      "unitAmount": 1000,
      "adjustableQuantity": {
        "enabled": true,
        "min": 1,
        "max": 10
      }
    }
  ],
  "total": 3000,
  "totalFormatted": "$30.00",
  "discountAmount": 0,
  "status": "OPEN"
}
```

- Quantities outside `min`/`max` return `422 Unprocessable Entity`.
- Inventory limits (if set on the product) are respected; exceeding them returns `422 Unprocessable Entity`.
- Totals, tax and coupon discounts are recalculated after the update.
- Items cannot be adjusted once the session is `COMPLETE` or `EXPIRED` (or past `expiresAt`) — returns `400 Bad Request`.

**Response (404 Not Found):**
```json
{
  "statusCode": 404,
  "message": "Line item not found",
  "error": "Not Found"
}
```

**Response (422 Unprocessable Entity):**
```json
{
  "statusCode": 422,
  "message": "Quantity must be between 1 and 10",
  "error": "Unprocessable Entity"
}
```

---

## Session Expiry

Sessions have a default expiry of **30 minutes** after creation (configurable via `expiresInMinutes`). When a session expires:

1. The status transitions to `EXPIRED`.
2. The public checkout page shows an expiry message.
3. No payment can be created for the session.

Sessions can be expired manually via `POST /v1/checkout/sessions/:id/expire`.

---

## Currency Handling

The `currency` field accepts ISO 4217 codes (e.g., `USD`, `EUR`, `GBP`). The total is calculated automatically from line items:

```
total = sum(lineItem.quantity * lineItem.unitAmount)
```

Amounts are in the smallest currency unit:
- `USD`: cents (1000 = $10.00)
- `EUR`: cents (1000 = €10.00)
- `JPY`: yen (1000 = ¥1000, no decimal subdivision)

See [RATES.md](RATES.md) for more on currency handling.

---

## Complete curl Walkthrough

```bash
# 1. Log in to get an access token
ACCESS_TOKEN=$(curl -s -X POST http://localhost:3000/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"merchant@example.com","password":"P@ssw0rd!"}' \
  | jq -r '.access_token')

# 2. Create a checkout session
SESSION_RESPONSE=$(curl -s -X POST http://localhost:3000/v1/checkout/sessions \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "lineItems": [
      {
        "name": "Product 1",
        "quantity": 2,
        "unitAmount": 1000
      }
    ],
    "currency": "USD",
    "successUrl": "https://example.com/success",
    "cancelUrl": "https://example.com/cancel",
    "expiresInMinutes": 30
  }')

SESSION_ID=$(echo "$SESSION_RESPONSE" | jq -r '.id')
PUBLIC_ID=$(echo "$SESSION_RESPONSE" | jq -r '.publicId')

echo "Session ID: $SESSION_ID"
echo "Public ID: $PUBLIC_ID"
echo "Checkout URL: https://yourdomain.com/checkout/$PUBLIC_ID"

# 3. List all sessions
curl -s -X GET "http://localhost:3000/v1/checkout/sessions?limit=20&offset=0" \
  -H "Authorization: Bearer $ACCESS_TOKEN" | jq .

# 4. Get a single session
curl -s -X GET "http://localhost:3000/v1/checkout/sessions/$SESSION_ID" \
  -H "Authorization: Bearer $ACCESS_TOKEN" | jq .

# 5. Get public checkout page (no auth required)
curl -s -X GET "http://localhost:3000/v1/checkout/sessions/$PUBLIC_ID/public" \
  -H "Accept-Language: de-DE,de;q=0.9" | jq .

# 6. Add a suggested cross-sell product to the session
curl -s -X POST "http://localhost:3000/v1/checkout/sessions/$PUBLIC_ID/line-items" \
  -H "Content-Type: application/json" \
  -d '{"productId":"prod_456","quantity":1}' | jq .

# 7. Adjust the quantity of a line item
curl -s -X PATCH "http://localhost:3000/v1/checkout/sessions/$PUBLIC_ID/line-items/item_123" \
  -H "Content-Type: application/json" \
  -d '{"quantity":3}' | jq .

# 8. Expire the session
curl -s -X POST "http://localhost:3000/v1/checkout/sessions/$SESSION_ID/expire" \
  -H "Authorization: Bearer $ACCESS_TOKEN" | jq .

# 9. Verify the session is expired
curl -s -X GET "http://localhost:3000/v1/checkout/sessions/$SESSION_ID" \
  -H "Authorization: Bearer $ACCESS_TOKEN" | jq '.status'
# → "EXPIRED"
```

---

## Error Reference

| Status | Message | Cause |
|--------|---------|-------|
| 400 | `lineItems must be an array` | Invalid line items format |
| 400 | `currency must be a valid ISO 4217 currency code` | Invalid currency code |
| 400 | `Session is not open or already expired` | Trying to expire a non-OPEN session |
| 400 | `Product is not a suggested cross-sell for this session` | Adding a product that is not in `crossSellProductIds` |
| 400 | `Session is not open` | Adding or adjusting line items on a completed/expired session |
| 401 | `Missing or invalid JWT` | Authentication required |
| 404 | `Session not found` | Session does not exist or belongs to another merchant |
| 404 | `Line item not found` | Line item ID does not exist on the session |
| 410 | `Session has expired` | Public checkout page for expired session |
| 422 | `Quantity must be between {min} and {max}` | Adjusted quantity outside `adjustableQuantity` bounds |
| 422 | `Requested quantity exceeds available inventory` | Quantity exceeds product inventory |

---

## Database Schema

### checkout_sessions table

```sql
id              UUID PRIMARY KEY
publicId        VARCHAR(32) NOT NULL UNIQUE
merchantId      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE
lineItems       JSONB NOT NULL DEFAULT '[]'
currency        VARCHAR(3) NOT NULL
total           DECIMAL(10, 2) NOT NULL
customerId      VARCHAR(200)
customerEmail   VARCHAR(320)
successUrl      TEXT NOT NULL
cancelUrl       TEXT NOT NULL
expiresAt       TIMESTAMP NOT NULL
status          ENUM('OPEN', 'COMPLETE', 'EXPIRED') NOT NULL DEFAULT 'OPEN'
paymentId       UUID REFERENCES payments(id) ON DELETE SET NULL
locale          VARCHAR(10) NOT NULL DEFAULT 'en'
crossSellProductIds JSONB NOT NULL DEFAULT '[]'
createdAt       TIMESTAMP NOT NULL
updatedAt       TIMESTAMP NOT NULL

INDEX idx_checkout_sessions_merchant_id (merchantId)
INDEX idx_checkout_sessions_public_id (publicId)
```

Migration: `1751300000004-CreateCheckoutSessionsTable.ts`

Additional migrations add `locale` and `crossSellProductIds` to `checkout_sessions` (and `locale` to payment links), plus `adjustableQuantity` support on line items. All migrations are reversible via `npm run migrate:revert`.

---

## Webhooks

Checkout session lifecycle events are delivered via webhooks. Subscribe to them when creating or updating a webhook endpoint (see [Webhooks](WEBHOOKS.md)).

| Event                       | Fired when                                                                 |
| --------------------------- | -------------------------------------------------------------------------- |
| `checkout.session.completed` | The payer completes payment and the session transitions `OPEN` → `COMPLETE` |
| `checkout.session.expired`  | An open session is expired manually or by the 10-minute cron job            |

Both events fire at most once per session. The payload includes the session ID, public ID, and (for completion) the resulting payment ID.

---

## See Also

- [Payments](../README.md#payments) — Payment creation after checkout
- [Merchant Branding](../README.md#merchant-branding) — Customizing the checkout page
- [Rates](RATES.md) — Currency handling
- [Environment](ENVIRONMENT.md) — Configuration reference
