# Analytics

Merchant analytics endpoints live under `/v1/analytics`. They need a merchant JWT
(`Authorization: Bearer <token>`) and only return the authenticated merchant's data.

| Endpoint | What it returns |
| --- | --- |
| `GET /v1/analytics/payments` | Time series of gross, fees, refunds, net, count and success rate |
| `GET /v1/analytics/refunds-disputes` | Time series of refund and dispute counts, amounts and rates |
| `GET /v1/analytics/payment-links/sources` | Payment link views, completions and revenue by UTM source |
| `GET /v1/analytics/geography` | Payment volume and count by payer country |

## Geographic breakdown

`GET /v1/analytics/geography` shows where a merchant's payers are. It groups
captured payments (`COMPLETED`, `PARTIALLY_REFUNDED`, `REFUNDED`) by payer country
and currency.

### Where the country comes from

When a payment is created through `POST /v1/payments`, the API resolves the request
IP to a country with the same geo lookup that enforces
[merchant geo restrictions](./MERCHANT_ACCESS_CONTROLS.md). It stores the ISO 3166-1
alpha-2 code on the payment, in `payments.payerCountry`.

- The country is resolved once, when the payment is created. Analytics read the
  stored value and never look the IP up again, so later changes to the geo database
  do not change past reports.
- The client IP follows the `TRUSTED_PROXY_IPS` rules in
  [ENVIRONMENT.md](./ENVIRONMENT.md#trusted-reverse-proxies).
- Payments are reported as `unknown` when no country was stored. This covers
  private or unresolvable IPs, payments created before this feature, and payments
  created without a request IP, such as recurring charges, invoice payments and
  SEP-31 receipts.
- A failed lookup never blocks payment creation.

### Query parameters

| Parameter | Description | Default |
| --- | --- | --- |
| `from` | Start of the range, inclusive (ISO 8601) | 30 days before `to` |
| `to` | End of the range, exclusive (ISO 8601) | now |
| `currency` | Only include payments in this currency (case-insensitive) | all currencies |

The range must be at most 366 days long, and `from` must be before `to`. An
invalid range returns `400`.

### Example

```http
GET /v1/analytics/geography?from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z&currency=USDC
Authorization: Bearer <token>
```

```json
{
  "from": "2026-11-01T00:00:00.000Z",
  "to": "2026-12-01T00:00:00.000Z",
  "currency": "USDC",
  "countries": [
    { "country": "BR", "currency": "USDC", "count": 1, "volume": "250.00", "volumeShare": 0.5882 },
    { "country": "NG", "currency": "USDC", "count": 2, "volume": "150.00", "volumeShare": 0.3529 },
    { "country": "unknown", "currency": "USDC", "count": 1, "volume": "25.00", "volumeShare": 0.0588 }
  ],
  "totals": [{ "currency": "USDC", "count": 4, "volume": "425.00" }]
}
```

- `countries` has one row per country and currency. Rows are sorted by currency,
  then by volume, highest first. Volumes in different currencies are never added
  together.
- `volumeShare` is the country's share of that currency's total volume, from 0 to 1.
- `count` and `volume` cover captured payments only. Refunded payments still count,
  as in the other analytics endpoints. See `GET /v1/analytics/refunds-disputes` for
  refunds.

### Schema

Migration `1795600000000-AddPaymentPayerCountry` adds the nullable
`payments.payerCountry varchar(2)` column and the
`IDX_payments_merchantId_payerCountry` index. `npm run migrate:revert` drops both.
