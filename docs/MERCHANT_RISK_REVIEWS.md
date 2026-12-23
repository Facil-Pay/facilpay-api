# Merchant Risk Reviews

Risk rules watch merchant activity and add a merchant to an admin review queue
when something looks unusual. Admins then resolve or escalate each review. This
helps catch a risky merchant before refunds, disputes or failed payments become
losses.

All endpoints are under `/v1/admin/risk-reviews` and require a JWT for a user
with the `ADMIN` role. Other users get `403`.

## Rules

Rules run every hour, and on demand through `POST /v1/admin/risk-reviews/evaluate`.
Each run looks at the last `RISK_REVIEW_WINDOW_DAYS` days (the window).

| Rule | Fires when |
| --- | --- |
| `VOLUME_SPIKE` | In one currency, captured volume in the window is at least `RISK_REVIEW_VOLUME_SPIKE_MULTIPLIER` times the average for one window over the `RISK_REVIEW_BASELINE_DAYS` days before it, and at least `RISK_REVIEW_VOLUME_SPIKE_MIN_VOLUME`. A merchant with no earlier volume is flagged once the window volume reaches the minimum. |
| `HIGH_REFUND_RATE` | Refunded payments ÷ captured payments in the window ≥ `RISK_REVIEW_REFUND_RATE_THRESHOLD`. |
| `HIGH_DISPUTE_RATE` | Disputed payments ÷ captured payments in the window ≥ `RISK_REVIEW_DISPUTE_RATE_THRESHOLD`. |
| `HIGH_FAILED_PAYMENT_RATE` | `FAILED` payments ÷ (failed + captured) payments in the window ≥ `RISK_REVIEW_FAILED_PAYMENT_RATE_THRESHOLD`. |

Captured payments have status `COMPLETED`, `PARTIALLY_REFUNDED` or `REFUNDED`. The
three rate rules only fire after `RISK_REVIEW_MIN_PAYMENTS` payments in the window,
so a merchant's first few refunds do not flag them.

### Configuring thresholds

| Variable | Default | Meaning |
| --- | --- | --- |
| `RISK_REVIEW_WINDOW_DAYS` | `7` | Length of the evaluation window (whole days) |
| `RISK_REVIEW_BASELINE_DAYS` | `28` | History before the window used as the volume baseline (whole days) |
| `RISK_REVIEW_MIN_PAYMENTS` | `20` | Minimum payments in the window before a rate rule can fire |
| `RISK_REVIEW_VOLUME_SPIKE_MULTIPLIER` | `3` | Window volume ÷ baseline average per window |
| `RISK_REVIEW_VOLUME_SPIKE_MIN_VOLUME` | `1000` | Ignore spikes below this window volume, per currency |
| `RISK_REVIEW_REFUND_RATE_THRESHOLD` | `0.1` | 0–1 |
| `RISK_REVIEW_DISPUTE_RATE_THRESHOLD` | `0.01` | 0–1 |
| `RISK_REVIEW_FAILED_PAYMENT_RATE_THRESHOLD` | `0.25` | 0–1 |
| `RISK_REVIEW_SCHEDULE_ENABLED` | `true` | Set to `false` to turn off the hourly run. Manual runs still work. |

A value that is missing, not a number, zero or negative falls back to the default.
So does a rate above 1, or a day count that is not a whole number. A typo can
never turn a rule off. `GET /v1/admin/risk-reviews/thresholds` shows the values in
use.

## Reviews and the metrics behind them

Each flag creates a review with status `OPEN`. The review's `metrics` field holds
the values that triggered it:

```json
{
  "id": "0f8fad5b-d9cb-469f-a165-70867728950e",
  "merchantId": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "rule": "HIGH_REFUND_RATE",
  "status": "OPEN",
  "metrics": {
    "rule": "HIGH_REFUND_RATE",
    "windowStart": "2026-12-14T00:00:00.000Z",
    "windowEnd": "2026-12-21T00:00:00.000Z",
    "observed": 0.18,
    "threshold": 0.1,
    "refundedPayments": 9,
    "capturedPayments": 50
  },
  "triggerCount": 3,
  "lastTriggeredAt": "2026-12-21T00:00:00.000Z",
  "links": {
    "self": "/v1/admin/risk-reviews/0f8fad5b-d9cb-469f-a165-70867728950e",
    "metrics": "/v1/admin/risk-reviews/0f8fad5b-d9cb-469f-a165-70867728950e/metrics",
    "resolve": "/v1/admin/risk-reviews/0f8fad5b-d9cb-469f-a165-70867728950e/resolve",
    "escalate": "/v1/admin/risk-reviews/0f8fad5b-d9cb-469f-a165-70867728950e/escalate"
  }
}
```

- `observed` is the value compared with `threshold`. For a `VOLUME_SPIKE` it is the
  ratio to the baseline. It is `null` when the merchant had no earlier volume. The
  spike details also include `currency`, `windowVolume` and
  `baselineAverageVolume`.
- A merchant has at most one active review (`OPEN` or `ESCALATED`) per rule. A
  database unique index enforces this. If the rule fires again, the run updates
  `metrics`, `lastTriggeredAt` and `triggerCount` on that review instead of adding
  another one.
- `GET {links.metrics}` returns the stored `triggered` metrics next to the same rule
  run over the latest window (`current`, which is `null` if the rule no longer
  fires). It also returns the raw activity used: payment, failure, refund and
  dispute counts, and volume per currency.

## Endpoints

| Method and path | Description |
| --- | --- |
| `GET /v1/admin/risk-reviews` | The queue, oldest first. Without filters it lists `OPEN` and `ESCALATED` reviews. Filters: `status`, `rule`, `merchantId`, `page`, `limit` (at most 100). |
| `GET /v1/admin/risk-reviews/thresholds` | Thresholds in use |
| `POST /v1/admin/risk-reviews/evaluate` | Run the rules now. Add `?merchantId=` to check one merchant. |
| `GET /v1/admin/risk-reviews/:id` | One review |
| `GET /v1/admin/risk-reviews/:id/metrics` | The triggering metrics and the latest metrics |
| `POST /v1/admin/risk-reviews/:id/escalate` | `OPEN` → `ESCALATED`. Body: `{ "note": "..." }` |
| `POST /v1/admin/risk-reviews/:id/resolve` | `OPEN` or `ESCALATED` → `RESOLVED`. Body: `{ "note": "..." }` |

`note` is required: 1 to 2000 characters, not only spaces. A missing or blank note
returns `400`. An action the current status does not allow returns `409`: you cannot
resolve a resolved review, or escalate a review that is already escalated.

An escalated review stays in the queue until someone resolves it. After a review is
resolved, the same rule does not flag that merchant again for one window
(`RISK_REVIEW_WINDOW_DAYS`). This stops it reappearing at once from the data the
admin just cleared.

## Audit log

Every action is written to the [audit log](./AUDIT_LOG.md) with
`resourceType: "merchant_risk_review"`:

| Action | Actor | When |
| --- | --- | --- |
| `risk_review.flagged` | `system` | A run creates a review. Metadata: merchant, rule, metrics. |
| `admin.risk_review.escalated` | admin user | Escalated. Metadata: previous and new status, note. |
| `admin.risk_review.resolved` | admin user | Resolved. Metadata: previous and new status, note. |
| `admin.risk_review.evaluation_run` | admin user | Manual run. Metadata: number of merchants checked and flags raised. |

The escalate and resolve audit records are written in the same database
transaction as the status change. A status change is never saved without its
audit record.

## Schema

Migration `1795600000001-CreateMerchantRiskReviews` creates the
`merchant_risk_reviews` table, its indexes and the partial unique index
`UQ_merchant_risk_reviews_active_rule` (`merchantId`, `rule`) where `status` is
`OPEN` or `ESCALATED`. `npm run migrate:revert` drops them.
