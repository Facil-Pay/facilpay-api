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

## 8. Singleton cron jobs

FacilPay API uses a Redis-based leader lock to prevent duplicate cron execution
when several replicas are running. The mechanism is built into
`src/modules/cron-lock/` and replaces the plain `@Cron` decorator on every
scheduled job with `@SingletonCron`.

### How it works

When a `@SingletonCron`-decorated method fires on a replica, it first attempts
to set a Redis key with SET NX PX before executing the job body:

```
SET cron:lock:<jobName> 1 NX PX 55000
```

- **NX** means the key is only written when it does not already exist. This is
  an atomic operation — no Lua script or Redlock library is needed for a
  single-Redis-node deployment.
- **PX 55000** sets a 55-second TTL. If the holder crashes before it can delete
  the key, the lock expires before the next 60-second (or longer) tick, so the
  job is never permanently blocked.
- The replica that gets `OK` back runs the job and deletes the key in a
  `finally` block so the lock is released as soon as work finishes.
- Every other replica receives `null` and returns immediately without running
  the job body.

### Covered jobs

| Job | Class | Redis key |
| --- | --- | --- |
| Data retention (02:00 UTC daily) | `MaintenanceScheduler` | `cron:lock:dataRetention` |
| Daily settlements (00:00 UTC) | `SettlementsService` | `cron:lock:runDailySettlements` |
| Weekly settlements (00:00 UTC Sunday) | `SettlementsService` | `cron:lock:runWeeklySettlements` |
| Monthly settlements (00:00 UTC 1st) | `SettlementsService` | `cron:lock:runMonthlySettlements` |
| Release matured reserves (01:00 UTC daily) | `SettlementsService` | `cron:lock:releaseMaturedReserves` |

### Infrastructure requirements

The lock uses the same Redis instance as BullMQ (`REDIS_HOST` / `REDIS_PORT`).
No additional configuration is needed. Redis 7 (already required) supports SET
NX PX natively.

### Adding a new singleton job

1. Import `CronLockModule` in your feature module.
2. Inject `CronLockService` as `readonly cronLockService` in your scheduler class.
3. Replace `@Cron(expr, opts)` with `@SingletonCron(expr, opts)`.

```ts
import { Injectable } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';
import { CronLockService } from '../cron-lock/cron-lock.service';
import { SingletonCron } from '../cron-lock/singleton-cron.decorator';

@Injectable()
export class MyScheduler {
  constructor(readonly cronLockService: CronLockService) {}

  @SingletonCron(CronExpression.EVERY_MINUTE, { name: 'myJob' })
  async myJob() {
    // runs on exactly one replica per tick
  }
}
```

### Limitations

- Designed for a **single Redis node**. If you need lock safety across a Redis
  Cluster or Sentinel failover, consider adopting Redlock (the
  `redlock` npm package) as a drop-in replacement inside `CronLockService`.
- The 55-second TTL is a safety net, not a timeout. Long-running jobs should
  either call `acquireLock` with a larger TTL or refresh the lock periodically.

---

## 9. Scaling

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
---

## Singleton Cron Jobs

When running multiple app instances, every instance would previously fire each `@Cron` job on every tick, causing duplicate settlement runs, duplicate retention jobs, etc.

`@SingletonCron` replaces `@Cron` and uses a Redis `SET NX PX` lock to ensure only one instance executes each job per tick.

**How it works**

1. At the cron tick, the winning instance calls `SET cron:lock:<jobName> 1 NX PX 55000`.
2. If the key already exists (another instance won), the job is skipped silently.
3. When the job finishes, the lock is released with `DEL`. If the instance crashes, the 55 s TTL ensures the lock expires before the next tick (most cron intervals are >= 1 minute).

**Jobs protected by SingletonCron**

- `dataRetention` (daily at 02:00 UTC)
- `runDailySettlements` (daily at midnight UTC)
- `runWeeklySettlements` (Sundays at midnight UTC)
- `runMonthlySettlements` (1st of month at midnight UTC)
- `releaseMaturedReserves` (daily at 01:00 UTC)

---

## Read Replica

Set `DATABASE_REPLICA_URL=postgresql://user:pass@replica-host:5432/facilpay` to enable a read replica.

When set:

- TypeORM configures replication automatically; writes go to `master`, reads to `slave`'s.
- Analytics, exports, and reports use `ReplicaService.createReplicaQueryRunner()` to route heavy SELECTs to the replica.
- If replica lag exceeds `DATABASE_REPLICA_LAG_THRESHOLD_S` (default 30 s), queries fall back to the primary.
- The health endpoint at `GET /v1/health` reports `services.replica.status` and `services.replica.lagSeconds`.

When `DATABASE_REPLICA_URL` is not set, the app behaves exactly as before - no breaking change.

