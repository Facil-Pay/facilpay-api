# GraphQL

`POST /v1/graphql` reads payments, customers, invoices, refunds and payouts in one request. It is read-only: there are no mutations.

```bash
curl -X POST https://api.facilpay.com/v1/graphql \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"query":"{ payments(limit: 10, status: COMPLETED) { total data { id amount customer { email } refunds { amount } } } }"}'
```

The body accepts `query`, `variables` and `operationName`.

## Authentication and scopes

Use the same credentials as REST. Results always belong to the authenticated merchant; `X-Merchant-Id` is not used. Another merchant's record is returned as `null`.

API keys need the read scope of every resource the query touches, including nested ones: `payments:read`, `customers:read`, `invoices:read`, `refunds:read`, `payouts:read`. A missing scope returns `null` for that field with a `FORBIDDEN` error.

## Queries

Each resource has a single lookup (`payment(id:)`) and a paginated list (`payments(page:, limit:)`) with `data`, `total`, `page` and `limit`. `limit` is at most 100. Use introspection outside production to see all fields and filters.

## Limits

Queries deeper than `GRAPHQL_MAX_DEPTH` (8) or costlier than `GRAPHQL_MAX_COMPLEXITY` (5000) are rejected before they run. A list multiplies the cost of its fields by `limit`, so request smaller pages when nesting lists.

Introspection is off in production unless `GRAPHQL_INTROSPECTION=true`.

## Errors

Invalid requests return HTTP `400`. Errors while resolving a field return `200` with `errors` next to the remaining `data`. Check `errors[].extensions.code`: `QUERY_TOO_DEEP`, `QUERY_TOO_COMPLEX`, `BAD_USER_INPUT`, `FORBIDDEN`.
