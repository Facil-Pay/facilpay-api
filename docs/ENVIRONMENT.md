# Environment Variables

This document lists every configuration variable read by the FacilPay API,
grouped by area. Each entry shows the variable name, description, default, and
whether it is required in production.

> ⚠️ **Production checklist** — at minimum change `JWT_SECRET`,
> `TWO_FACTOR_ENCRYPTION_KEY`, `WEBHOOK_SECRET`, and `STELLAR_SOURCE_SECRET`,
> set `DATABASE_SYNCHRONIZE=false`, and use `STELLAR_NETWORK=PUBLIC`.

## App

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `PORT` | HTTP port the server binds to | `3000` | No | `3000` |
| `NODE_ENV` | Runtime environment | `development` | No | `production` |
| `SERVICE_NAME` | Service name used in logs | `facilpay-api` | No | `facilpay-api` |
| `APP_URL` | Public base URL used in generated links (e.g. recurring-payment manage/cancel URLs) | `http://localhost:3000` | Yes in prod | `https://api.facilpay.com` |

## Auth

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `JWT_SECRET` | Secret used to sign JWTs | *(placeholder)* | **Yes** | a long random string |
| `REFRESH_TOKEN_EXPIRY_DAYS` | Lifetime of refresh tokens in days | `30` | No | `30` |
| `TWO_FACTOR_ENCRYPTION_KEY` | Key used to encrypt 2FA secrets | *(placeholder)* | **Yes** | a long random string |
| `LOGIN_MAX_ATTEMPTS` | Failed login attempts before lockout | `5` | No | `5` |
| `LOGIN_LOCK_DURATION_MINUTES` | Minutes an account stays locked | `15` | No | `15` |
| `WEBAUTHN_RP_ID` | WebAuthn Relying Party ID (domain) | Hostname from `APP_URL` | No | `facilpay.com` |
| `WEBAUTHN_ORIGIN` | WebAuthn expected origin | `APP_URL` | No | `https://app.facilpay.com` |
| `WEBAUTHN_RP_NAME` | WebAuthn Relying Party display name | `FacilPay` | No | `FacilPay` |
| `TRUSTED_DEVICE_SECRET` | HMAC key for trusted-device cookies and security stamps; rotating it revokes all trusted devices | `JWT_SECRET` | No | a long random string |
| `TRUSTED_DEVICE_COOKIE_SAMESITE` | `SameSite` for the `fp_trusted_device` cookie (`strict`, `lax` or `none`; `none` forces `Secure`) | `strict` | No | `none` |
| `OAUTH_DEVICE_VERIFICATION_URI` | Dashboard page where merchants enter OAuth device-flow user codes | `${APP_URL}/device` | No | `https://dashboard.facilpay.com/device` |

## Database

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `DATABASE_HOST` | Postgres host | `localhost` | Yes | `db` |
| `DATABASE_PORT` | Postgres port | `5432` | Yes | `5432` |
| `DATABASE_USERNAME` | Postgres user | `postgres` | Yes | `facilpay` |
| `DATABASE_PASSWORD` | Postgres password | `password` | Yes | *(secret)* |
| `DATABASE_NAME` | Database name | `facilpay` | Yes | `facilpay` |
| `DATABASE_SYNCHRONIZE` | Auto-sync schema (dev only) | `true` | Set **`false`** in prod | `false` |
| `DATABASE_POOL_MIN` | Min connection pool size | `2` | No | `2` |
| `DATABASE_POOL_MAX` | Max connection pool size | `10` | No | `10` |
| `DATABASE_POOL_IDLE_TIMEOUT_MS` | Idle connection timeout (ms) | `30000` | No | `30000` |
| `DATABASE_POOL_CONNECTION_TIMEOUT_MS` | Connection acquisition timeout (ms) | `5000` | No | `5000` |
| `DATABASE_SLOW_QUERY_THRESHOLD_MS` | Slow-query log threshold (ms) | `500` | No | `500` |

## Logging

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `LOG_LEVEL` | Pino log level | `debug` (dev), `info` (prod) | No | `info` |
| `LOG_DIR` | Directory for rotating log files | `logs` | No | `logs` |
| `LOG_PRETTY` | Pretty-print logs | `true` (dev), `false` (prod) | No | `false` |
| `LOG_MAX_SIZE` | Max size per log file | `10m` | No | `10m` |
| `LOG_RETENTION_DAYS` | Days to retain log files | `14` | No | `14` |
| `LOG_BODY` | Log request bodies | `false` | No | `false` |
| `LOG_BODY_MAX_LENGTH` | Max request body length logged | `2048` | No | `2048` |
| `LOG_RESPONSE_BODY` | Log response bodies | `false` | No | `false` |

## Tracing

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OpenTelemetry OTLP HTTP exporter endpoint (required to enable tracing; if not set, tracing is disabled) | *(empty — tracing disabled)* | No | `http://otel-collector:4318/v1/traces` |

## Stellar

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `STELLAR_NETWORK` | Stellar network (`TESTNET` or `PUBLIC`) | `TESTNET` | Set **`PUBLIC`** in prod | `PUBLIC` |
| `STELLAR_HORIZON_URL` | Horizon endpoint | `https://horizon-testnet.stellar.org` | No | `https://horizon.stellar.org` |
| `STELLAR_SOROBAN_RPC_URL` | Soroban RPC endpoint for SEP-41 metadata and events | Network-specific public endpoint | No | `https://soroban-testnet.stellar.org` |
| `STELLAR_BASE_FEE` | Base fee (stroops) | `100` | No | `100` |
| `STELLAR_SOURCE_SECRET` | Secret key of the platform distribution account | *(placeholder)* | **Yes** | `S...` |
| `PAYOUT_DAILY_LIMIT` | Default maximum total of `POST /v1/payouts` per merchant, currency and UTC day (admins can override per merchant) | `10000` | No | `5000` |

## Email / SMTP

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `SMTP_HOST` | SMTP server host | `smtp.ethereal.email` | Yes | `smtp.example.com` |
| `SMTP_PORT` | SMTP server port | `587` | No | `587` |
| `SMTP_SECURE` | Use TLS (`true`/`false`) | `false` | No | `true` |
| `SMTP_USER` | SMTP username | *(empty)* | Yes | `user` |
| `SMTP_PASS` | SMTP password | *(empty)* | Yes | *(secret)* |
| `SMTP_FROM` | From address for outgoing mail | `"FacilPay" <noreply@facilpay.com>` | No | `"FacilPay" <noreply@facilpay.com>` |
| `EMAIL_WEBHOOK_SECRET` | HMAC secret for the generic `POST /v1/email/events` receiver | *(empty — generic receiver rejects all events)* | Yes, if using the generic receiver | *(secret)* |
| `SENDGRID_WEBHOOK_PUBLIC_KEY` | SendGrid Event Webhook verification key (base64 DER) for `POST /v1/email/events/sendgrid` | *(empty — SendGrid receiver rejects all events)* | Yes, if using SendGrid | `MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE...` |

## CORS

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `CORS_ALLOWED_ORIGINS` | Comma-separated allowed origins (empty disables CORS) | *(empty)* | No | `https://app.facilpay.com` |
| `CORS_ALLOW_CREDENTIALS` | Allow credentials (`"true"`/`"false"`) | `false` | No | `true` |

## Request bodies & compression

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `REQUEST_BODY_LIMIT` | Max JSON/form request body size for all routes except auth | `100kb` | No | `1mb` |
| `AUTH_REQUEST_BODY_LIMIT` | Max request body size for `/v1/auth/*` and `/v1/oauth/*` | `16kb` | No | `8kb` |
| `COMPRESSION_ENABLED` | Compress responses with brotli/gzip (`"false"` disables) | `true` | No | `false` |
| `COMPRESSION_THRESHOLD` | Minimum response size in bytes before it is compressed | `1024` | No | `2048` |

Sizes accept `b`, `kb`, `mb` or `gb` units; invalid values fall back to the
default. Oversized bodies return `413` in the standard error format (see
[API Conventions](./API_CONVENTIONS.md#request-size-limits)). Server-Sent Events
are never compressed.

## Trusted reverse proxies

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `TRUSTED_PROXY_IPS` | Comma-separated IPs/CIDRs allowed to set `X-Forwarded-For` | *(empty)* | No | `10.0.0.0/8` |

When empty, `X-Forwarded-For` is never trusted and the socket peer address is
used for IP allowlist / geo-restriction checks.

## Redis / Queues

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `REDIS_HOST` | Redis host | `localhost` | Yes | `redis` |
| `REDIS_PORT` | Redis port | `6379` | No | `6379` |

## Rates & currencies

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `SUPPORTED_CURRENCIES` | Comma-separated currency codes accepted by validation and currency endpoints | `USD,EUR,GBP` | No | `USD,EUR,GBP,NGN` |
| `FX_PROVIDER_URL` | FX rate provider used to populate `GET /v1/rates` | `https://api.exchangerate.host/latest` | No | `https://api.exchangerate.host/latest` |
| `FX_RATE_CACHE_TTL_SECONDS` | TTL for cached FX rates in Redis (seconds) | `60` | No | `60` |
| `GEO_LOOKUP_CACHE_TTL_SECONDS` | TTL for cached IP-to-country lookups (seconds) | `300` | No | `300` |

## Payments

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `PAYMENT_DEFAULT_EXPIRY_SECONDS` | Seconds before a PENDING payment expires | `1800` | No | `1800` |
| `PAYMENT_MAX_REFUNDS_PER_PAYMENT` | Max refunds per payment | `20` | No | `20` |
| `PAYMENT_MAX_TOTAL_LIFETIME_SECONDS` | Maximum total lifetime for a pending payment including extensions (seconds) | `7200` | No | `7200` |
| `RECURRING_PAYMENT_AUTO_PAUSE_FAILURES` | Consecutive failures before a recurring plan auto-pauses | `3` | No | `3` |
| `IDEMPOTENCY_TTL_HOURS` | Idempotency key time-to-live (hours) | `24` | No | `24` |

## Disputes

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `DISPUTE_RESPONSE_DAYS` | Days allowed to respond before a dispute is escalated | `7` | No | `7` |
| `DISPUTE_ADMIN_EMAILS` | Comma-separated recipients for automatic escalation notices | `ADMIN_EMAIL` or empty | Recommended | `risk@example.com,ops@example.com` |
| `ADMIN_EMAIL` | Fallback recipient for dispute escalation notices | *(empty)* | Recommended | `risk@example.com` |

## Webhooks

AWS destinations use the AWS SDK default credential provider chain (prefer a
deployment IAM role). The runtime principal must have `sts:AssumeRole` permission
on configured merchant roles. See [WEBHOOKS.md](WEBHOOKS.md) for trust policies,
merchant-specific external IDs, and required queue/event-bus permissions.

## GraphQL

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `GRAPHQL_MAX_DEPTH` | Deepest nesting a query may use | `8` | No | `6` |
| `GRAPHQL_MAX_COMPLEXITY` | Highest query cost accepted; list fields multiply by their `limit` | `5000` | No | `2000` |
| `GRAPHQL_INTROSPECTION` | Allow schema introspection | on, except when `NODE_ENV=production` | No | `true` |

## API request signing

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `API_KEY_SIGNING_ENCRYPTION_KEY` | Stable, high-entropy secret used to encrypt independent API-key signing secrets with AES-256-GCM | *(none)* | When creating, enabling, rotating, or verifying signed keys | secret-manager supplied random value |

Keep the same encryption key on every API/worker replica and preserve it across
deployments. Ordinary unsigned keys do not require this variable. Changing the
encryption key requires re-encrypting existing secrets or issuing replacement
keys. OAuth uses the existing database and merchant-session authentication;
it introduces no separate signing or encryption environment variables.

## Report destinations

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `REPORT_DESTINATION_ENCRYPTION_KEY` | Stable, high-entropy secret that encrypts SFTP and S3 credentials with AES-256-GCM | *(none)* | When using SFTP or S3 report destinations | secret-manager supplied random value |
| `REPORT_SFTP_ALLOW_PRIVATE_HOSTS` | `true` allows SFTP hosts on private addresses. For local development only: in production it lets merchants reach your internal network | `false` | No | `true` |

Keep the same encryption key on every replica and across deployments. After it changes, stored credentials cannot be read and merchants must enter them again.

## Webhook signing

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `WEBHOOK_SECRET` | Secret used for HMAC webhook signature verification | *(placeholder)* | **Yes** | a long random string |
| `WEBHOOK_SECRET_GRACE_PERIOD_HOURS` | Hours the previous endpoint signing secret keeps signing deliveries after `POST /v1/webhooks/:id/rotate-secret` (a request can override it with `gracePeriodHours`) | `24` | No | `48` |
| `WEBHOOK_CLIENT_CERT_ENCRYPTION_KEY` | Stable, high-entropy secret used to encrypt webhook mTLS client private keys with AES-256-GCM | *(none)* | When merchants upload client certificates | secret-manager supplied random value |

## Merchant risk reviews

See [MERCHANT_RISK_REVIEWS.md](MERCHANT_RISK_REVIEWS.md). A missing or invalid value falls back to the default.

| Variable | Description | Default | Required | Example |
| --- | --- | --- | --- | --- |
| `RISK_REVIEW_WINDOW_DAYS` | Evaluation window (whole days) | `7` | No | `7` |
| `RISK_REVIEW_BASELINE_DAYS` | History before the window used as the volume baseline (whole days) | `28` | No | `28` |
| `RISK_REVIEW_MIN_PAYMENTS` | Minimum payments in the window before a rate rule can fire | `20` | No | `50` |
| `RISK_REVIEW_VOLUME_SPIKE_MULTIPLIER` | Window volume ÷ baseline average per window that counts as a spike | `3` | No | `4` |
| `RISK_REVIEW_VOLUME_SPIKE_MIN_VOLUME` | Ignore spikes below this window volume (per currency) | `1000` | No | `5000` |
| `RISK_REVIEW_REFUND_RATE_THRESHOLD` | Refund rate (0–1) that raises a review | `0.1` | No | `0.08` |
| `RISK_REVIEW_DISPUTE_RATE_THRESHOLD` | Dispute rate (0–1) that raises a review | `0.01` | No | `0.0075` |
| `RISK_REVIEW_FAILED_PAYMENT_RATE_THRESHOLD` | Failed-payment rate (0–1) that raises a review | `0.25` | No | `0.3` |
| `RISK_REVIEW_SCHEDULE_ENABLED` | Set to `false` to disable the hourly evaluation | `true` | No | `false` |

> The `SUPPORTED_CURRENCIES` variable is read by
> `src/modules/payments/currency-config.service.ts`; currencies not in
> `CURRENCY_METADATA` still pass validation but fall back to the code itself as
> their name/symbol.
