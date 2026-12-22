# Batch Requests

`POST /v1/batch` runs up to 20 API requests in one HTTP call. Each sub-request goes through its own route's authentication, scopes, validation and rate limits, and returns its own status.

## Request

Authenticate with an API key, OAuth access token or merchant JWT. Sub-requests use the same credentials.

```bash
curl -X POST https://api.facilpay.com/v1/batch \
  -H "X-API-Key: sk_test_xxx" \
  -H "Content-Type: application/json" \
  -d '{
    "requests": [
      {
        "id": "order-1",
        "method": "POST",
        "path": "/v1/payments",
        "body": { "amount": 100, "currency": "USD" },
        "idempotencyKey": "order-1-attempt-1"
      },
      { "id": "recent", "method": "GET", "path": "/v1/payments?limit=5" }
    ]
  }'
```

| Field | Required | Description |
| --- | --- | --- |
| `method` | Yes | `GET`, `POST`, `PUT`, `PATCH` or `DELETE` |
| `path` | Yes | Path below `/v1/`, including any query string |
| `body` | No | JSON body |
| `id` | No | Your reference, returned with the matching response |
| `idempotencyKey` | No | Sent as this sub-request's `Idempotency-Key` header |

## Response

The batch returns `200 OK` once every sub-request has been handled, even if some failed. Check each `status`. Responses are in request order.

```json
{
  "responses": [
    {
      "id": "order-1",
      "status": 201,
      "headers": { "content-type": "application/json; charset=utf-8" },
      "body": { "id": "123e4567-e89b-12d3-a456-426614174000" }
    },
    {
      "id": "recent",
      "status": 403,
      "headers": { "content-type": "application/json; charset=utf-8" },
      "body": { "statusCode": 403, "message": "Forbidden" }
    }
  ]
}
```

Binary bodies are base64-encoded, and the entry then has `"encoding": "base64"`. An empty body is `null`.

## Rules

- **Not a transaction.** Sub-requests run one after another. A failure does not stop or roll back the others.
- **No nesting.** A sub-request to `/v1/batch`, or to a path outside `/v1/`, rejects the whole batch with `400` before anything runs.
- **Rate limits.** A batch of N counts as N requests. If they do not fit in the remaining limit, the batch gets `429` and nothing runs. Each sub-request also counts towards its own route's limit, so it can return `429` by itself.
- **Idempotency.** Keys apply per sub-request, on routes that support them. See [Idempotency](./IDEMPOTENCY.md). Repeating a key within a batch rejects it with `422`. An `Idempotency-Key` header on the batch call itself has no effect.
- **Signed requests.** For API keys that require signatures, sign the batch call. That signature covers every sub-request. See [API Keys](./API_KEYS.md#optional-signed-requests).
- **Time limits.** Each sub-request has 15 seconds and the batch has 60.
  - `504` means that sub-request timed out and may still have taken effect. Retry it with the same idempotency key.
  - `503` with "Batch time limit reached" means it was never run.
