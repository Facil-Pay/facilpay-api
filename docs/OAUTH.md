# OAuth 2.0 third-party apps

OAuth uses the authorization code flow with mandatory S256 PKCE. Merchants
approve scopes using their authenticated session; apps receive opaque scoped
access and refresh tokens instead of merchant API keys.

| Method | Endpoint | Authentication / result |
| --- | --- | --- |
| POST | `/v1/oauth/apps` | Developer JWT; returns client ID and one-time client secret |
| GET | `/v1/oauth/consent` | Merchant JWT; returns validated consent screen data |
| POST | `/v1/oauth/authorize` | Merchant JWT; approves/denies and returns `redirectUrl` |
| POST | `/v1/oauth/token` | Client ID/secret plus authorization code or refresh token; or client ID plus device code |
| GET | `/v1/oauth/connections` | Merchant JWT; lists connected apps |
| DELETE | `/v1/oauth/connections/:id` | Merchant JWT; revokes all grants for that merchant/app |
| POST | `/v1/oauth/device/code` | Client ID (secret optional); starts the [device flow](#device-authorization-flow-cli-tools-and-pos-terminals) |
| GET | `/v1/oauth/device?user_code=` | Merchant JWT; approval page data (app name and scopes) |
| POST | `/v1/oauth/device/approve` | Merchant JWT; approves or denies a user code |

## Register an app

```json
{
  "name": "Accounting integration",
  "redirectUris": ["https://accounting.example.com/facilpay/callback"],
  "scopes": ["customers:read", "events:read", "webhooks:read", "webhooks:write"]
}
```

POST this body to `/v1/oauth/apps` with a developer JWT. Store the returned
`client_id` and `client_secret` securely on the app's server. Redirect URIs must
use HTTPS and have no fragment or embedded credentials. Authorization requires
an exact match with a registered URI. Client secrets are hashed at rest and
cannot be retrieved after registration.

## Consent and authorization

Generate a cryptographically random PKCE verifier of 43–128 characters using
the unreserved alphabet, then calculate:

```js
const { randomBytes, createHash } = require('node:crypto');
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
```

The consent UI sends these query parameters to `GET /v1/oauth/consent` with the
merchant JWT: `response_type=code`, `client_id`, `redirect_uri`, `scope`
(space-separated), `code_challenge`, `code_challenge_method=S256`, and `state`.
Display the returned app name, redirect URI, and requested scopes to the merchant.

When the merchant decides, POST the same parameters as JSON to
`/v1/oauth/authorize`, adding `approved: true` or `false`. The UI navigates to
the returned `redirectUrl`. Approval adds a single-use code; denial adds
`error=access_denied`. State is preserved in either case. The app must generate
and verify its own random state to bind the callback to the initiating session.
Codes expire after five minutes.

## Exchange and refresh

`POST /v1/oauth/token` accepts JSON or `application/x-www-form-urlencoded`:

```json
{
  "grant_type": "authorization_code",
  "client_id": "<client UUID>",
  "client_secret": "<one-time app secret>",
  "code": "<callback code>",
  "redirect_uri": "https://accounting.example.com/facilpay/callback",
  "code_verifier": "<original verifier>"
}
```

The response includes `access_token`, `refresh_token`, `token_type: "Bearer"`,
`expires_in: 3600`, and the space-separated `scope`. Access tokens last one hour;
refresh tokens last 30 days. Send `Authorization: Bearer <access_token>` to
delegated endpoints. Token and authorization responses use `Cache-Control:
no-store` and `Pragma: no-cache`.

Refresh with `grant_type: "refresh_token"`, `client_id`, `client_secret`, and
`refresh_token`. Every successful refresh consumes the old refresh token and
returns a new pair. Persist the replacement before discarding the old one.
Codes and refresh tokens are consumed under a database transaction with row
locks to prevent concurrent reuse. Only SHA-256 hashes of codes and tokens are
stored. No access or refresh token plaintext is persisted.

## Scopes and revocation

Scopes use the same `resource:read`, `resource:write`, and `resource:admin`
grammar as granular API key scopes. Requested scopes must be a subset of those
registered by the app. A token receives only the scopes explicitly approved by
the merchant. Scopes are exact matches; `admin` does not implicitly grant other
actions.

The initial delegated endpoint coverage is:

| Endpoints | Required scopes |
| --- | --- |
| Customer list/detail | `customers:read` |
| Customer create/update/merge/delete | `customers:write` |
| Event list/detail | `events:read` |
| REST hook samples | `webhooks:read` |
| REST hook subscribe/unsubscribe | `webhooks:write` |
| Webhook list/stats/delivery logs | `webhooks:read` |
| Webhook create/update/delete/test | `webhooks:write` |

Routes without explicit delegation metadata remain merchant-session only,
including API-key management, app registration, consent, connections, portal
session creation, webhook secret rotation, and other account-management routes.
Additional routes can opt in with the shared `RequireScope` decorator after
their merchant-ownership enforcement has been reviewed.

Merchants list `/v1/oauth/connections` and DELETE the returned connection ID.
Revocation invalidates every authorization code, access token, and refresh token
for that merchant/app pair immediately for subsequent authentication checks,
including tokens issued under earlier approvals. Other merchants' connections
are unaffected. Revocation is checked from storage on each request, without a
token-validation cache. Reconnecting requires fresh consent.

## Device authorization flow (CLI tools and POS terminals)

Command-line tools and POS terminals often cannot open a browser or receive a
redirect. They use the OAuth 2.0 Device Authorization Grant
([RFC 8628](https://www.rfc-editor.org/rfc/rfc8628)): the device shows a short
code, and the merchant approves it on another device where they are signed in.

Any registered app can use the device flow. Public clients such as a CLI that
cannot keep a secret send only `client_id`. Confidential clients such as a
managed POS fleet may also send `client_secret`; when sent, it is verified.
Because the merchant approves on the dashboard, the approval page always shows
the app's registered name and the exact scopes, so merchants can spot a
request they did not start.

### 1. Request a device code

`POST /v1/oauth/device/code` accepts JSON or `application/x-www-form-urlencoded`:

```bash
curl -X POST https://api.facilpay.com/v1/oauth/device/code \
  -d client_id=3f1c2a8e-6b3d-4f7a-9d21-5c8e7b6a4d10 \
  -d "scope=customers:read events:read"
```

```json
{
  "device_code": "fp_oauth_device_GmRhmhcxhwAzkoEqiMEg_DnyEysNkuNhszIySk9eS",
  "user_code": "WDJB-MJHT",
  "verification_uri": "https://dashboard.facilpay.com/device",
  "verification_uri_complete": "https://dashboard.facilpay.com/device?user_code=WDJB-MJHT",
  "expires_in": 600,
  "interval": 5
}
```

`scope` is required. Every requested scope must be registered for the app,
otherwise the response is `400 {"error":"invalid_scope"}`. An unknown or
inactive client, or a wrong secret, returns `401 {"error":"invalid_client"}`.

Show `user_code` and `verification_uri` to the user, or render
`verification_uri_complete` as a QR code. User codes are 8 characters from the
RFC 8628 base-20 alphabet (`BCDFGHJKLMNPQRSTVWXZ`: no vowels or look-alike
characters). Case, spaces and dashes are ignored when the code is typed.

### 2. Merchant approval

The verification page (`OAUTH_DEVICE_VERIFICATION_URI`, default
`${APP_URL}/device`) is part of the dashboard. With the merchant's JWT it:

1. Calls `GET /v1/oauth/device?user_code=WDJB-MJHT`, which returns the app
   name and requested scopes to display:

   ```json
   {
     "client_id": "3f1c2a8e-6b3d-4f7a-9d21-5c8e7b6a4d10",
     "name": "FacilPay CLI",
     "scopes": ["customers:read", "events:read"],
     "user_code": "WDJB-MJHT",
     "expires_at": "2026-12-22T10:10:00.000Z"
   }
   ```

2. Posts the merchant's decision to `POST /v1/oauth/device/approve` with
   `{"user_code": "WDJB-MJHT", "approved": true}` (or `false` to deny).

Unknown, expired or already-decided user codes return `404`. Both endpoints
are rate limited with the auth throttle to slow brute-force guessing.

### 3. Poll for tokens

While the merchant decides, the device polls the token endpoint no more often
than every `interval` seconds:

```bash
curl -X POST https://api.facilpay.com/v1/oauth/token \
  -d grant_type=urn:ietf:params:oauth:grant-type:device_code \
  -d client_id=3f1c2a8e-6b3d-4f7a-9d21-5c8e7b6a4d10 \
  -d device_code=fp_oauth_device_GmRhmhcxhwAzkoEqiMEg_DnyEysNkuNhszIySk9eS
```

| Response | Meaning | What the device does |
| --- | --- | --- |
| `200` token response | Approved | Store the tokens and stop polling |
| `400 {"error":"authorization_pending"}` | Not decided yet | Keep polling at the current interval |
| `400 {"error":"slow_down"}` | Polled sooner than the interval | Add 5 seconds to the interval for this and all later polls |
| `400 {"error":"access_denied"}` | The merchant denied | Stop polling |
| `400 {"error":"expired_token"}` | The 10-minute window passed | Stop; start again with a new device code |
| `400 {"error":"invalid_grant"}` | Unknown device code, another app's code, or already used | Stop |

The success body is the same as the authorization code grant: `access_token`
(1 hour), rotating `refresh_token` (30 days), `token_type: "Bearer"`,
`expires_in`, and the approved `scope`. Refresh with
`grant_type=refresh_token` as described above; this requires the client
secret, so public clients sign in again when the refresh token expires.

### Lifetime and storage

- Device and user codes expire 10 minutes after they are issued.
- Both are single-use: a user code can be approved or denied once, and a
  device code yields tokens at most once. Later polls return `invalid_grant`.
- Only SHA-256 hashes of device codes and user codes are stored, in
  `oauth_device_codes`. Expired rows are pruned hourly once they are a day old.
- Approval creates a normal OAuth grant when tokens are issued, so the device
  appears under `/v1/oauth/connections` and revocation works as described
  above.

Schema: migration `1795600000002-CreateOAuthDeviceCodes` creates
`oauth_device_codes`; `npm run migrate:revert` drops it. Unit coverage:
`src/modules/auth/oauth/oauth-device.service.spec.ts`. HTTP coverage:
`test/oauth-device-flow.e2e-spec.ts`.
