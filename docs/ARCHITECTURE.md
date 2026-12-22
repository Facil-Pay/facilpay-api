# Architecture

This document describes how the FacilPay API is structured, how a request flows through it,
and where background work and Stellar integration live. It is aimed at new contributors.

## Overview

FacilPay API is a [NestJS](https://nestjs.com/) application written in TypeScript. It uses:

- **PostgreSQL** through TypeORM for persistence.
- **Redis** and **BullMQ** for background jobs.
- **@nestjs/schedule** for cron-based schedulers.
- **Stellar** (via `@stellar/stellar-sdk`) for blockchain payments, claimable balances, and Horizon streaming.

The application entry point is `src/main.ts`. The root module is `src/app.module.ts`.

## Module map

The codebase is split into 38 feature modules under `src/modules`. The diagram below groups them
by responsibility. Arrows point from a module to the modules it imports.

```mermaid
flowchart TD
  subgraph Core[Bootstrap and cross-cutting]
    AppModule
    ConfigModule
    DatabaseModule
    LoggerModule
    MetricsModule
    CorsModule
    ThrottlerConfigModule
    MaintenanceModule
    RequestLogsModule
    HealthModule
  end

  subgraph Identity[Identity and access]
    AuthModule
    OAuthModule
    SessionsModule
    UsersModule
    ApiKeysModule
    MerchantsModule
    TeamModule
    RBAC[Roles and permissions guards]
  end

  subgraph Payments[Payments and billing]
    PaymentsModule
    PaymentLinksModule
    CheckoutSessionsModule
    InvoicesModule
    CouponsModule
    ProductsModule
    CustomersModule
    Recurring[Recurring payments]
  end

  subgraph Finance[Settlement and finance]
    SettlementsModule
    PayoutsModule
    LedgerModule
    RatesModule
    AnchorsModule
    ExportsModule
    ReportsModule
    AnalyticsModule
  end

  subgraph Integrations[Integrations]
    WebhooksModule
    EventsModule
    NotificationsModule
    StellarModule
    UnmatchedTransactionsModule
  end

  AppModule --> Core
  AppModule --> Identity
  AppModule --> Payments
  AppModule --> Finance
  AppModule --> Integrations

  PaymentsModule --> StellarModule
  PaymentsModule --> WebhooksModule
  PaymentsModule --> NotificationsModule
  PaymentsModule --> MerchantsModule
  PaymentsModule --> CustomersModule
  PaymentsModule --> EventsModule
  PayoutsModule --> StellarModule
  SettlementsModule --> StellarModule
  AnchorsModule --> StellarModule
  StellarModule --> WebhooksModule
  StellarModule --> UnmatchedTransactionsModule
  AuthModule --> UsersModule
  AuthModule --> SessionsModule
  WebhooksModule --> NotificationsModule
```

### Module reference

| Module | Responsibility |
| --- | --- |
| `admin` | Admin-only metrics and merchant directory endpoints. |
| `analytics` | Analytics and reporting helpers. |
| `anchors` | SEP-24 anchor flows. |
| `api-keys` | API key creation, rotation, usage, inactivity sweeps. |
| `audit-logs` | Audit trail for user and admin actions. |
| `auth` | Login, JWT, OAuth, SAML, WebAuthn, 2FA, password reset. |
| `batch` | `POST /v1/batch`: runs several API requests in one call. |
| `checkout-sessions` | Hosted checkout sessions and expiry. |
| `cors` | CORS configuration. |
| `coupons` | Discount codes and promotions. |
| `customers` | Customer records and payment history. |
| `database` | TypeORM data source and migrations. |
| `deprecations` | Deprecation headers, usage records and merchant notices. |
| `email` | Email module (legacy entry point). |
| `events` | Event types, destinations, and rest hooks. |
| `exports` | Asynchronous data exports. |
| `health` | Liveness and readiness probes. |
| `invoices` | Invoices, reminders, and PDF generation. |
| `ledger` | Double-entry ledger and consistency checks. |
| `logger` | Structured logging and exception filters. |
| `maintenance` | Data retention and cleanup tasks. |
| `merchants` | Merchant profiles, branding, limits, IP allowlists. |
| `metrics` | Prometheus-style metrics and HTTP metrics. |
| `notifications` | Email, SMS, Slack, and in-app notifications. |
| `onboarding` | Merchant onboarding flow. |
| `payment-links` | Shareable payment links. |
| `payments` | Payments, refunds, disputes, splits, recurring payments, verification. |
| `payouts` | Payout creation and processing. |
| `products` | Products and pricing. |
| `rates` | Currency rates and conversion. |
| `reports` | Scheduled reports by email, SFTP or S3. |
| `request-logs` | HTTP request logging and retention. |
| `sessions` | User sessions and revocation. |
| `settlements` | Settlement batches and reserve release. |
| `stellar` | Stellar integration (see below). |
| `team` | Merchant team members and permissions. |
| `throttler` | Rate limiting. |
| `unmatched-transactions` | Reconciliation of unmatched blockchain payments. |
| `users` | User accounts and profiles. |
| `webhooks` | Webhook endpoints, deliveries, signing, and replay. |

## Request lifecycle

A request passes through the following stages, in order.

### 1. Bootstrap (`src/main.ts`)

- Tracing is initialised before the app is created.
- The NestJS app is created with `rawBody: true` so webhook signature verification can read the raw body.
- Trusted proxy handling is configured from `TRUSTED_PROXY_IPS`.
- CORS is enabled through `CorsConfigService`.
- A global `ValidationPipe` is registered:
  - `whitelist: true`
  - `transform: true`
  - `forbidNonWhitelisted: true`
  - implicit conversion enabled
- Swagger/OpenAPI is served at `/v1/openapi.json` (and `/api/docs` outside production).
- Shutdown hooks are enabled.

### 2. Middleware

Middleware runs first, in this order:

1. `SecurityHeadersMiddleware` — sets security response headers (CSP, HSTS, etc.).
2. `HttpLoggerMiddleware` — request/response logging.
3. `HttpMetricsMiddleware` — HTTP metrics collection.
4. `RequestLogsMiddleware` — persists request log records.
5. CORS middleware (preflight and header handling).
6. `SessionMiddleware` is available in `src/middleware` for session handling where applied.

### 3. Guards

After middleware, guards decide whether the request may proceed.

- Global guard: `MerchantThrottlerGuard` (rate limiting, registered via `APP_GUARD`).
- Route-level guards, applied with `@UseGuards(...)`:
  - `JwtAuthGuard` — merchant/user JWT.
  - `ApiKeyAuthGuard` — `X-API-Key` header.
  - `PermissionsGuard` and `RolesGuard` — RBAC.
  - `SseJwtGuard` — JWT from query string for Server-Sent Events.
  - `TestnetOnlyGuard`, `WebhookGuard`, and others where relevant.

### 4. Interceptors (before handler)

- Global: `ETagInterceptor` (registered via `APP_INTERCEPTOR`). It only acts on `GET` handlers decorated with `@UseETag()`.
- Global: `DeprecationInterceptor`. It only acts on handlers decorated with `@Deprecated()`.
- Route-level: `IdempotencyInterceptor` on payment creation (`POST /v1/payments`). It checks or claims the `Idempotency-Key` header.
- File upload handlers use `FileInterceptor`.

### 5. Pipes

- Global `ValidationPipe` validates and transforms the request body, query, and params against DTOs. Invalid input raises `BadRequestException` or `UnprocessableEntityException`.

### 6. Handler

The matched controller method runs.

### 7. Interceptors (after handler)

- `ETagInterceptor` computes a weak ETag and returns `304 Not Modified` when `If-None-Match` matches.
- `IdempotencyInterceptor` stores the response against the idempotency key.

### 8. Exception filters

If an error is thrown, the registered filters handle it:

- `ValidationExceptionFilter` (registered via `APP_FILTER`) formats validation errors.
- `LoggingExceptionFilter` (registered via `APP_FILTER`) logs the error and delegates to the base filter. It special-cases TypeORM `QueryFailedError`.

## Background jobs

### BullMQ queues

| Queue | Registered in | Processor | What it does |
| --- | --- | --- | --- |
| `webhooks` | `WebhooksModule` (and `HealthModule` for health checks) | `WebhooksProcessor` | Delivers webhook events to merchant endpoints, signs payloads, retries failed deliveries, dead-letters after the final attempt, and supports AWS destinations. |
| `emails` | `NotificationsModule` | `EmailProcessor` | Sends transactional emails through SMTP. |
| `payouts` | `PayoutsModule` | `PayoutsProcessor` | Processes individual payouts. |
| `report-deliveries` | `ReportsModule` | `ReportDeliveryProcessor` | Uploads scheduled reports to SFTP or S3, retries, and alerts the merchant after the final failure. |
| `exports` | Created by `ExportsService` | Payments exporter | Streams merchant-scoped rows in batches and writes export files. |

### Cron schedulers

| Module | Schedule | Job | Purpose |
| --- | --- | --- | --- |
| `payments` | Every minute | `expirePendingPayments` | Expires stale pending payments. |
| `payments` | Every minute | `processDuePlans` | Charges due recurring plans. |
| `payments` | Every minute | `notifyTrialEnding` | Trial-ending notifications. |
| `payments` | Daily 08:00 | `notifyUpcomingCharges` | Upcoming charge notifications. |
| `payments` | Every hour | `expirePendingRefundApprovals` | Expires pending refund approvals. |
| `payments` | Daily midnight | `processResponseDeadlines` | Handles dispute response deadlines. |
| `payments` | Daily midnight | `processInvoiceReminders` | Sends invoice reminders. |
| `invoices` | Daily midnight | `markOverdueInvoices` | Marks overdue invoices. |
| `checkout-sessions` | Every 10 minutes | `handleCron` | Expires stale checkout sessions. |
| `settlements` | Daily midnight (UTC) | `runDailySettlements` | Runs daily settlements. |
| `settlements` | Weekly (UTC) | `runWeeklySettlements` | Runs weekly settlements. |
| `settlements` | Monthly (UTC) | `runMonthlySettlements` | Runs monthly settlements. |
| `settlements` | Daily 01:00 | `releaseMaturedReserves` | Releases matured reserves. |
| `stellar` | Every 10 minutes | `monitorDistributionBalances` | Monitors distribution account balances. |
| `anchors` | Every minute | `pollWithdrawals` | Polls SEP-24 withdrawals. |
| `rates` | Every minute | `refreshTrackedRates` | Refreshes tracked currency rates. |
| `reports` | Every hour | `dispatchDueReports` | Dispatches scheduled reports. |
| `deprecations` | Daily 09:00 | `sendNotices` | Emails merchants that use deprecated endpoints, at most weekly each. |
| `idempotency` | Every hour | `cleanupExpired` | Removes expired idempotency keys. |
| `ledger` | Daily 03:00 | `scheduledConsistencyCheck` | Ledger consistency check. |
| `request-logs` | Daily 02:00 | `prune` | Prunes old request logs. |
| `api-keys` | Daily 02:00 | `sweep` / `pruneOldUsageRecords` / `warnAboutExpiringKeys` | API key inactivity and expiry handling. |
| `auth` | Daily 02:00 | `prune` / `pruneExpiredChallenges` | SAML and WebAuthn cleanup. |
| `maintenance` | Daily 02:00 | `handleDataRetention` | Data retention cleanup. |

## Stellar integration

Stellar integration lives in `src/modules/stellar` and is imported by the modules that need it:
`payments`, `payouts`, `settlements`, `anchors`, and `health`.

Key pieces:

- `StellarService` — core Stellar operations: payments, claimable balances, distribution account, muxed accounts, and low-balance monitoring (cron every 10 minutes).
- `StellarHorizonClientService` — provides a healthy Horizon server instance.
- `StellarHorizonStreamService` — opens a Server-Sent Events stream against the merchant account on Horizon and reconciles incoming payments, including unmatched transactions. It starts on module init when `STELLAR_MERCHANT_ACCOUNT_ID` is set.
- Entities: `MultiSigTransaction`, `StellarAsset`.

Supporting modules:

- `unmatched-transactions` — stores and reconciles payments that arrive on chain but cannot be matched to a pending payment.
- `anchors` — SEP-24 anchor protocol support on top of Stellar.

## Example request

Create a payment with a JWT and an idempotency key:

```bash
curl -X POST http://localhost:3000/v1/payments \
  -H "Authorization: Bearer <jwt>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: a1b2c3d4-e5f6-7890-abcd-ef1234567890" \
  -d '{
    "amount": 100.5,
    "currency": "USD",
    "description": "Payment for order #12345"
  }'
```

Health check (no authentication):

```bash
curl http://localhost:3000/v1/health/live
```

## Related documentation

- [API Conventions](./API_CONVENTIONS.md)
- [Stellar](./STELLAR.md)
- [Idempotency](./IDEMPOTENCY.md)
- [Observability](./OBSERVABILITY.md)