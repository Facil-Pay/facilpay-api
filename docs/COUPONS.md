# Coupons

Coupons are merchant-owned and case-insensitive. Codes are stored normalized to uppercase and unique per merchant.

## Endpoints

- `POST /v1/coupons` creates a coupon.
- `GET /v1/coupons` and `GET /v1/coupons/:id` list or retrieve coupons.
- `PATCH /v1/coupons/:id` updates a coupon.
- `DELETE /v1/coupons/:id` deactivates it.

Coupon types are `PERCENT` and `FIXED`. Fixed coupons require a currency. `maxRedemptions`, `expiresAt`, `isActive`, and `applicableLinkIds` are optional.

## Coupon duration

Each coupon has a `duration` that controls how long the discount applies:

- `once` — the discount applies to a single charge only.
- `repeating` — the discount applies for a limited number of billing cycles. Requires `durationInCycles` (a positive integer). For example, `duration: "repeating"` with `durationInCycles: 3` gives "50% off for 3 months".
- `forever` — the discount applies to every charge for as long as the coupon remains active.

`duration` defaults to `once` when omitted. `durationInCycles` is only valid when `duration` is `repeating`; it is rejected for `once` and `forever`.

## Payment links

At payment-link redemption, send `couponCode` to preview the discount. Include the code and the payment link ID when creating the payment. The API calculates the discount from the stored link amount, clamps it so the charge cannot be negative, and stores `couponId` and `discountAmount` on the payment. Redemption capacity is reserved under a database row lock during payment creation, counted when the payment completes, and released on failure, cancellation, or expiry.

## Recurring payment plans

Coupons can be applied to recurring payment plans. Pass `couponCode` when creating a recurring payment (subscription). The coupon is validated against the merchant, its active state, expiry, and remaining redemption capacity at creation time.

The discount is applied to each generated charge according to the coupon's `duration`:

- `once` — only the first charge is discounted.
- `repeating` — the first `durationInCycles` charges are discounted; subsequent charges are billed at the full plan amount. The discount stops automatically after the configured number of cycles.
- `forever` — every charge is discounted while the coupon remains active.

Each generated charge record stores the applied `couponId` and `discountAmount` so the discount is visible on the charge history. Charges after a `repeating` coupon's cycle limit have no discount applied.

### Redemption limits

Coupon redemption limits (`maxRedemptions`) are enforced for recurring plans as well as one-off payments. A subscription consumes one redemption when its initial payment completes. Capacity is reserved under a database row lock during creation and released if the subscription fails to start or is cancelled before the first successful charge. Once `maxRedemptions` is reached, further attempts to use the code are rejected.

## Cancellation reasons and feedback

When a recurring plan is cancelled, merchants and subscribers can optionally supply a cancellation `reason` and free-text `feedback`:

- `reason` is optional and must be one of the supported enum values (for example `TOO_EXPENSIVE`, `NOT_USING`, `MISSING_FEATURES`, `SWITCHED_PROVIDER`, `OTHER`).
- `feedback` is optional free text and is length-limited.

Both fields are accepted on the cancellation API and on the self-service cancel link. Invalid reasons are rejected with a validation error.

### Cancellation analytics

`GET /v1/analytics/cancellation-reasons` returns cancellation counts grouped by `reason` for a date range. Pass `from` and `to` query parameters to scope the report. Cancellations without a reason are grouped separately so totals reconcile with the number of cancellations in the range.

See `docs/RECURRING_PAYMENTS.md` for the recurring payment lifecycle and cancellation endpoints.