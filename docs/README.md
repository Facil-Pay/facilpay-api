# FacilPay API Documentation

Welcome to the FacilPay API documentation. This directory contains detailed guides for all features and conventions.

## Getting Started

- [Architecture](./ARCHITECTURE.md) — Module map and request lifecycle
- [Environment Configuration](./ENVIRONMENT.md) — Required and optional environment variables
- [Testing](./TESTING.md) — How to run and write unit and e2e tests
- [Database Migrations](./DATABASE_MIGRATIONS.md) — Creating and running migrations
- [API Conventions](./API_CONVENTIONS.md) — Pagination, filtering, sorting, and HTTP headers
- [GraphQL](./GRAPHQL.md) — Read-only queries across resources

## Core Features

### Payments and Transactions

- [Payments](./PAYMENT_VERIFICATION.md) — Creating and verifying payments
- [Payment Timeline](./PAYMENT_TIMELINE.md) — Payment lifecycle and state transitions
- [Refunds](./REFUNDS.md) — Issuing full and partial refunds
- [Disputes](./DISPUTES.md) — Handling payment disputes and chargebacks
- [Unmatched Transactions](./UNMATCHED_TRANSACTIONS.md) — Reconciling blockchain transactions
- [Test Mode](./TEST_MODE.md) — Simulating payment outcomes on testnet

### Invoicing and Billing

- [Invoices](./INVOICES.md) — Standalone itemized invoices with PDF generation
- [Invoice Reminders](./INVOICE_REMINDERS.md) — Automated overdue invoice reminders
- [Payment Links](./PAYMENT_LINKS.md) — Shareable payment links without invoices
- [Checkout Sessions](./CHECKOUT_SESSIONS.md) — Embedded checkout flow
- [Checkout Analytics](./CHECKOUT_SESSIONS_ANALYTICS.md) — Session conversion tracking
- [Analytics](./ANALYTICS.md) — Payment analytics, including volume by payer country

### Recurring Billing and Subscriptions

- [Recurring Payments](./RECURRING_PAYMENTS.md) — Subscription plans and cycles
- [Coupons](./COUPONS.md) — Discount codes and promotions

### Customers and Products

- [Customers](./CUSTOMERS.md) — Managing customer records
- [Storefronts](./STOREFRONTS.md) — Multiple brands, domains, and reporting under one merchant
- [Rates](./RATES.md) — Products and pricing (legacy, see also Coupons)

### Payouts and Settlements

- [Settlements](./SETTLEMENTS.md) — Batch payouts to merchants
- [Payouts and Balance History](./payouts-and-balance-history.md) — Merchant balance tracking
- [Ledger](./LEDGER.md) — Double-entry accounting ledger

### Stellar Integration

- [Stellar](./STELLAR.md) — Stellar blockchain integration overview
- [SEP-24 Anchors](./SEP24_ANCHORS.md) — Stellar anchor protocol support
- [Payment Splits](./PAYMENT_SPLITS.md) — Multi-party payment distribution

## Authentication and Security

- [Sessions](./SESSIONS.md) — User authentication and session management
- [Auth Providers](./AUTH_PROVIDERS.md) — Sign in with Google and SEP-10 wallet login
- [Two-Factor Authentication](./TWO_FACTOR_AUTH.md) — TOTP and backup codes
- [WebAuthn](./WEBAUTHN.md) — Passwordless authentication with hardware keys
- [Password Reset](./PASSWORD_RESET.md) — Secure password recovery flow
- [Login Security Alerts](./LOGIN_SECURITY_ALERTS.md) — Login anomaly detection
- [API Keys](./API_KEYS.md) — Programmatic API access

### Access Control

- [RBAC](./RBAC.md) — Role-based access control
- [Merchant Access Controls](./MERCHANT_ACCESS_CONTROLS.md) — Team member permissions

## Integrations and Webhooks

- [Webhooks](./WEBHOOKS.md) — Event notifications to merchant endpoints, including mTLS client certificates
- [Webhook Health](./webhook-health-and-passwordless.md) — Monitoring webhook delivery
- [Events](./EVENTS.md) — Event types and payloads
- [Notifications](./NOTIFICATIONS.md) — Email and in-app notifications

## Configuration and Customization

- [Merchant Branding](./MERCHANT_BRANDING.md) — Custom logos and colors
- [Merchant Rate Limiting](./MERCHANT_RATE_LIMITING.md) — Per-merchant API throttling
- [Onboarding](./ONBOARDING.md) — Merchant onboarding flow

## Operations and Monitoring

- [Health Checks](./HEALTH_CHECKS.md) — Service health endpoints
- [Deployment](./DEPLOYMENT.md) — Production deployment guide
- [Observability](./OBSERVABILITY.md) — Logging, metrics, and tracing
- [Audit Log](./AUDIT_LOG.md) — User action auditing
- [Merchant Risk Reviews](./MERCHANT_RISK_REVIEWS.md) — Rule-based risk flags and the admin review queue
- [Exports](./EXPORTS.md) — Data export for compliance (GDPR)

## Platform Features

- [Idempotency](./IDEMPOTENCY.md) — Safe request retries with idempotency keys
- [Batch Requests](./BATCH_REQUESTS.md) — Up to 20 API requests in one call
- [Deprecated Endpoints](./API_CONVENTIONS.md#deprecated-endpoints) — Deprecation headers and notices
- [Report Destinations](./REPORT_DESTINATIONS.md) — Scheduled reports by email, SFTP or S3

## Need Help?

- Browse the files above for detailed feature documentation
- Check [API Conventions](./API_CONVENTIONS.md) for common patterns
- See [TESTING.md](./TESTING.md) for testing guidelines
- Refer to the main [README.md](../README.md) for project setup

All endpoint examples use placeholder API keys. Replace `sk_test_xxx` with your actual test key.
