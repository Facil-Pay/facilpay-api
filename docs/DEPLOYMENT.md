# Production Deployment Guide

This guide explains how to run FacilPay API in production using the provided
Docker image. It covers required infrastructure, building and running the image,
running database migrations, health probes, scaling, and a hardening checklist.

For environment variables, see [docs/ENVIRONMENT.md](./ENVIRONMENT.md).
For health probe semantics, see [docs/HEALTH_CHECKS.md](./HEALTH_CHECKS.md).

---

## 1. Required infrastructure

FacilPay API needs these services in production:

| Service | Purpose | Notes |
| --- | --- | --- |
| PostgreSQL 16 | Primary data store | One database named `facilpay` (or your `DATABASE_NAME`) |
| Redis 7 | BullMQ queues (`webhooks`, `emails`, `payouts`, `exports`) | Used for webhook delivery, email, payouts, and exports |
| SMTP server | Transactional email | Welcome, password reset, invoice, notification emails |
| Stellar Horizon | Blockchain access | Use `https://horizon.stellar.org` for `STELLAR_NETWORK=PUBLIC` |

Optional but recommended:

- An OTLP collector for distributed tracing (`OTEL_EXPORTER_OTLP_ENDPOINT`).
- Prometheus for scraping `GET /metrics`.
- Centralised log shipping (Loki, Elasticsearch, Datadog).

### Stellar merchant account (optional)

When `STELLAR_MERCHANT_ACCOUNT_ID` is set, the API opens a Horizon SSE stream
that auto-confirms payments to per-merchant muxed (M) addresses. Leave it empty
to disable the stream. The stream status is reported by the readiness probe as
`horizonStream`.

---

## 2. Environment configuration

Copy `.env.example` to a production file and edit it:

```bash
cp .env.example .env.production
```

Minimum production changes:

- `NODE_ENV=production`
- `DATABASE_SYNCHRONIZE=false`
- `STELLAR_NETWORK=PUBLIC`
- `STELLAR_HORIZON_URL=https://horizon.stellar.org`
- `APP_URL=https://api.facilpay.com`
- `CORS_ALLOWED_ORIGINS=https://app.facilpay.com`
- `TRUSTED_PROXY_IPS` set to your reverse proxy CIDRs (see section 7)
- `LOG_LEVEL=info`, `LOG_PRETTY=false`
- All secrets replaced (see section 7)

See [docs/ENVIRONMENT.md](./ENVIRONMENT.md) for the full variable reference.

---

## 3. Building the image

The `Dockerfile` builds a production image by default (final stage is
`production`):

```bash
docker build -t facilpay-api:1.0.0 .
```

The production stage:

- installs only production dependencies (`npm ci --omit=dev`)
- copies the compiled `dist/` output
- runs as the non-root `node` user
- listens on port `3000`
- starts with `node dist/main`

---

## 4. Running the container

```bash
docker run -d \
  --name facilpay-api \
  --restart unless-stopped \
  --env-file .env.production \
  -p 3000:3000 \
  -v facilpay-logs:/app/logs \
  facilpay-api:1.0.0
```

Notes:

- The container binds to port `3000`. Change `PORT` if needed.
- Mount a volume on `/app/logs` to keep rotating log files.
- The process handles `SIGTERM` gracefully (`enableShutdownHooks()`).

### docker-compose example

A minimal production compose file:

```yaml
services:
  api:
    image: facilpay-api:1.0.0
    restart: unless-stopped
    env_file: .env.production
    ports:
      - "3000:3000"
    volumes:
      - facilpay-logs:/app/logs
    depends_on:
      db:
        condition: service_healthy
      redis:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:3000/v1/health/live"]
      interval: 10s
      timeout: 5s
      retries: 5
      start_period: 20s

  db:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: ${DATABASE_NAME:-facilpay}
      POSTGRES_USER: ${DATABASE_USERNAME:-facilpay}
      POSTGRES_PASSWORD: ${DATABASE_PASSWORD}
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${DATABASE_USERNAME:-facilpay} -d ${DATABASE_NAME:-facilpay}"]
      interval: 5s
      timeout: 5s
      retries: 10

  redis:
    image: redis:7-alpine
    restart: unless-stopped
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 5s
      retries: 10

volumes:
  facilpay-logs:
  postgres_data:
  redis_data:
```

---

## 5. Running migrations

Migrations must run **before** the application starts. The production image does
not include the TypeORM CLI (dev dependency), so run migrations from the `build`
stage image or from a CI job with full dependencies.

### Option A: migration image

```bash
# Build an image that includes dev dependencies
docker build --target build -t facilpay-api:migrate .

# Run pending migrations
docker run --rm --env-file .env.production facilpay-api:migrate npm run migrate
```

### Option B: CI / deploy job

```bash
npm ci
npm run build
npm run migrate
```

### Useful commands

| Purpose | Command |
| --- | --- |
| Run pending migrations | `npm run migrate` |
| Revert last migration | `npm run migrate:revert` |
| Show migration status | `npm run typeorm -- migration:show` |

See [docs/DATABASE_MIGRATIONS.md](./DATABASE_MIGRATIONS.md) for naming rules and
workflow.

> Set `DATABASE_SYNCHRONIZE=false` in production. Schema changes come only from
> migrations.

---

## 6. Health probes

The API exposes three probes under `/v1/health`. Use the right one for each
context.

| Endpoint | HTTP | Use for |
| --- | --- | --- |
| `GET /v1/health/live` | 200 always | Liveness / restart checks |
| `GET /v1/health/ready` | 200 or 503 | Readiness / load balancer |
| `GET /v1/health` | 200 or 503 | Full readiness report (includes `horizonUrls`) |

Check liveness:

```bash
curl -i http://localhost:3000/v1/health/live
```

Expected response (200 OK):

```json
{
  "status": "ok",
  "statusCode": 200,
  "timestamp": "2026-01-26T10:00:00.000Z",
  "uptime": 3600
}
```

Check readiness:

```bash
curl -i http://localhost:3000/v1/health/ready
```

See [docs/HEALTH_CHECKS.md](./HEALTH_CHECKS.md) for full probe semantics,
Kubernetes examples, and status codes.

### Metrics

Prometheus metrics are at `GET /metrics`. Access requires a bearer token
(`METRICS_TOKEN`) or an IP allowlist (`METRICS_ALLOWED_IPS`):

```bash
curl -i http://localhost:3000/metrics \
  -H "Authorization: Bearer <METRICS_TOKEN>"
```

---

## 7. Production hardening checklist

### Secrets

Replace every placeholder before going live:

- `JWT_SECRET`
- `TWO_FACTOR_ENCRYPTION_KEY`
- `WEBHOOK_SECRET`
- `STELLAR_SOURCE_SECRET`
- `EMAIL_WEBHOOK_SECRET` (if using the generic email event receiver)
- `SENDGRID_WEBHOOK_PUBLIC_KEY` (if using SendGrid)
- `EXPORT_SIGNING_SECRET`
- `WEBHOOK_HEADERS_ENCRYPTION_KEY` (if using custom webhook headers)
- `API_KEY_SIGNING_ENCRYPTION_KEY` (if using signed API keys)
- `REPORT_DESTINATION_ENCRYPTION_KEY` (if using SFTP or S3 report destinations)

Store secrets in a secret manager. Keep the same values on every replica.

### Database

- `DATABASE_SYNCHRONIZE=false`
- Run migrations before each deploy.
- Back up PostgreSQL regularly.

### TLS and proxies

- Terminate TLS at the reverse proxy / load balancer.
- Set `TRUSTED_PROXY_IPS` to the proxy CIDRs (for example `10.0.0.0/8`).
  When empty, `X-Forwarded-For` is never trusted.
- Set `APP_URL` to the public HTTPS URL.

### CORS

- Set `CORS_ALLOWED_ORIGINS` to an exact allowlist (for example
  `https://app.facilpay.com`).
- Set `CORS_ALLOW_CREDENTIALS=true` only when cookies or auth headers are
  needed cross-origin.

### Network and access

- Set `METRICS_TOKEN` (and optionally `METRICS_ALLOWED_IPS`).
- Configure `STELLAR_OPS_EMAILS` and `STELLAR_LOW_BALANCE_WEBHOOK_URL` for
  low-balance alerts.

### Runtime

- `NODE_ENV=production`
- `LOG_LEVEL=info`, `LOG_PRETTY=false`
- Keep the non-root `node` user (image default).
- Mount `/app/logs` to persistent storage.

---

## 8. Scaling

The application runs three things in one process:

1. The HTTP API
2. Scheduled jobs (`@nestjs/schedule` `@Cron` tasks)
3. BullMQ workers for the `webhooks`, `emails`, `payouts`, and `exports` queues

There is **no separate worker entrypoint and no leader election** in the current
code. Because of this:

- Scaling the image horizontally scales workers and schedulers together.
- BullMQ workers on multiple replicas act as competing consumers. This is safe
  for queue processing, but it multiplies concurrency.
- Scheduled jobs run on **every** replica. Some tasks are idempotent, but not
  all of them are. Run only one replica that executes cron, or run the API on a
  single scheduler instance and keep scaled instances for traffic only.

To find every scheduled job:

```bash
grep -R "@Cron" src/modules --include="*.ts"
```

### Cron safety with several instances

- Prefer a single designated instance for scheduled work.
- Do not scale replicas until you have reviewed the `@Cron` tasks above for
  duplicate side effects.
- Keep queue workers on the same instance as the API, or accept that export
  status is held in memory per instance (the exports service keeps job records
  in memory).

---

## 9. Smoke test after deploy

```bash
# Liveness
curl -sf http://localhost:3000/v1/health/live

# Readiness
curl -sf http://localhost:3000/v1/health/ready

# Login (replace placeholder credentials)
curl -X POST http://localhost:3000/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"user@example.com","password":"password123"}'
```

Use placeholder keys only. Never put real secrets in scripts or logs.
