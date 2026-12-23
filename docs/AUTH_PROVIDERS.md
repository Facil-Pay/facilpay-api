# Auth Providers: Sign in with Google and SEP-10 Wallet Login

Besides email and password, FacilPay users can sign in with two external providers:

| Provider | Endpoints | Proves |
|----------|-----------|--------|
| Sign in with Google (OIDC + PKCE) | `POST /v1/auth/google/authorize`, `POST /v1/auth/google/callback` | Control of a verified Google email address |
| SEP-10 Stellar web authentication | `GET /v1/auth/sep10/challenge`, `POST /v1/auth/sep10/token` | Control of a Stellar account's signing key |

All four endpoints are public (no bearer token). Both flows end in the same login path as password login (`AuthService.completeOAuthLogin`), so a successful call returns the usual `access_token`, `refresh_token` and `user`, creates a session, writes an `auth.login.success` audit log entry and can send a new-login security alert.

Code: `src/modules/auth/google-oidc.service.ts`, `src/modules/auth/sep10.service.ts`, the `google/*` and `sep10/*` handlers in `src/modules/auth/auth.controller.ts`, and the DTOs in `src/modules/auth/dto/google.dto.ts` and `src/modules/auth/dto/sep10.dto.ts`.

---

## Sign in with Google

### Environment variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `GOOGLE_CLIENT_ID` | Yes | — | OAuth client ID from Google Cloud Console (web application client) |
| `GOOGLE_CLIENT_SECRET` | Yes | — | OAuth client secret for the same client |
| `GOOGLE_REDIRECT_URI` | Yes | — | Default redirect URI. Must be allow-listed on the Google client |
| `GOOGLE_OIDC_ISSUER` | No | `https://accounts.google.com` | Base URL used to build the authorization URL (`{issuer}/o/oauth2/v2/auth`) and accepted as the ID token `iss` |

If any of the three required variables is empty, both Google endpoints return `400` with `Google sign-in is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI.`

```bash
GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-...
GOOGLE_REDIRECT_URI=https://app.facilpay.com/auth/google/callback
GOOGLE_OIDC_ISSUER=https://accounts.google.com
```

### Flow

```
Frontend                       FacilPay API                         Google
   |  POST /google/authorize        |                                  |
   |------------------------------->|  create state + PKCE pair        |
   |<-------------------------------|  { url, state, codeVerifier }    |
   |  keep state + codeVerifier, redirect browser to url ------------->|
   |<------------------------------------------- redirect ?code&state  |
   |  POST /google/callback         |                                  |
   |------------------------------->|  check state, exchange code ----->|
   |                                |<------------------- id_token     |
   |<-------------------------------|  { access_token, refresh_token } |
```

#### 1. Start: `POST /v1/auth/google/authorize`

Body (optional):

| Field | Type | Description |
|-------|------|-------------|
| `redirectUri` | string (URL, max 2048) | Overrides `GOOGLE_REDIRECT_URI` for this login. Must also be allow-listed on the Google client |

```bash
curl -X POST https://api.facilpay.com/v1/auth/google/authorize \
  -H "Content-Type: application/json" \
  -d '{}'
```

Response `200`:

```json
{
  "url": "https://accounts.google.com/o/oauth2/v2/auth?client_id=...&redirect_uri=...&response_type=code&scope=openid+email+profile&code_challenge=...&code_challenge_method=S256&state=...",
  "state": "c9f0f895fb98ab9159f51fd0297e236d",
  "codeVerifier": "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
  "codeChallenge": "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  "expiresAt": "2026-01-26T12:10:00.000Z"
}
```

The frontend keeps `state` and `codeVerifier` (for example in `sessionStorage`) and sends the browser to `url`. The authorization request uses `scope=openid email profile`, `response_type=code` and `code_challenge_method=S256`.

#### 2. Finish: `POST /v1/auth/google/callback`

After the user consents, Google redirects to the redirect URI with `code` and `state` query parameters. The frontend posts them back with the stored `codeVerifier`:

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `code` | string (max 2048) | Yes | Authorization code from Google |
| `codeVerifier` | string (max 256) | Yes | `codeVerifier` returned by the authorize step |
| `state` | string (max 256) | Yes | `state` returned by the authorize step |
| `redirectUri` | string (URL) | No | Must equal the `redirectUri` sent to the authorize step, if one was sent |
| `confirmLink` | boolean | No | Set `true` to link Google to an existing account with the same email (see below). Default `false` |

```bash
curl -X POST https://api.facilpay.com/v1/auth/google/callback \
  -H "Content-Type: application/json" \
  -d '{
    "code": "4/0AVG7fi...",
    "codeVerifier": "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    "state": "c9f0f895fb98ab9159f51fd0297e236d"
  }'
```

Response `200`:

```json
{
  "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "refresh_token": "550e8400-e29b-41d4-a716-446655440000",
  "user": { "id": "…", "email": "jane@example.com", "...": "..." }
}
```

The server exchanges the code at `https://oauth2.googleapis.com/token` (sending `client_id`, `client_secret`, `redirect_uri`, `grant_type=authorization_code` and `code_verifier`) and reads the email from the returned ID token.

#### Errors

| Status | Message | Cause |
|--------|---------|-------|
| 400 | `Invalid or expired Google sign-in state` | Unknown, already-used or expired `state` |
| 400 | `redirectUri does not match the authorize step` | Callback `redirectUri` differs from the authorize step |
| 401 | `Google authorization code exchange failed` | Google rejected the code or `codeVerifier` |
| 401 | `Google did not return an ID token` / `Malformed Google ID token` / `Unable to decode Google ID token` | Unusable token response |
| 401 | `Google account did not return an email address` | No `email` claim |
| 401 | `Unexpected Google ID token issuer` | `iss` is not `GOOGLE_OIDC_ISSUER`, `https://accounts.google.com` or `accounts.google.com` |
| 403 | `Google email address is not verified` | `email_verified` is not true |
| 403 | `An account with this email already exists. Re-submit with confirmLink=true …` | Linking not confirmed (see below) |
| 403 | `Existing account email is not verified. …` | Existing account has not verified its email |
| 403 | `Account is not available for Google sign-in` | Existing account is deleted or inactive |
| 403 | `Your merchant team requires SAML SSO` | The user's team enforces SAML (see [SAML SSO](./SAML_SSO.md)) |

### How accounts are linked or created

The Google email is lower-cased and looked up with `UsersService.findByEmail`.

- **No account with that email** — a new user is created with the Google email and a random, never-disclosed password, then marked email-verified. The user can set a real password later through [password reset](./PASSWORD_RESET.md).
- **An account with that email exists** — the first callback fails with `403` and asks for confirmation. The frontend should tell the user an account already exists and, once they agree, start a **new** authorize/callback round (the previous `state` is single-use) with `"confirmLink": true`. Linking only succeeds when the existing account's email is already verified and the account is active and not deleted; the user is then logged into that existing account.

No Google subject ID is stored: the link is by verified email only, re-checked on every login.

---

## SEP-10 wallet login

[SEP-10](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0010.md) lets a user prove they hold a Stellar account's key by signing a challenge transaction the server built. The challenge is never submitted to the network.

### Environment variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `SEP10_SIGNING_SECRET` | One of these two | — | Secret seed (`S...`) the server signs challenges with |
| `STELLAR_SOURCE_SECRET` | | — | Used when `SEP10_SIGNING_SECRET` is empty |
| `SEP10_HOME_DOMAIN` | No | value of `STELLAR_HOME_DOMAIN` | Home domain put in the challenge `manageData` operation |
| `STELLAR_HOME_DOMAIN` | No | `facilpay.com` | Fallback home domain |
| `SEP10_CHALLENGE_TIMEOUT_SECONDS` | No | `900` | Challenge lifetime in seconds. Non-numeric or non-positive values fall back to `900` |
| `STELLAR_NETWORK` | No | `TESTNET` | `PUBLIC` uses the public network passphrase; anything else uses testnet |

If neither signing secret is set, both endpoints return `400` with `SEP-10 is not configured. Set SEP10_SIGNING_SECRET or STELLAR_SOURCE_SECRET.` An invalid seed returns `400 SEP-10 signing secret is invalid`.

Using a dedicated `SEP10_SIGNING_SECRET` is recommended so the key that signs logins is not the one holding platform funds.

```bash
SEP10_SIGNING_SECRET=SB...
SEP10_HOME_DOMAIN=facilpay.com
SEP10_CHALLENGE_TIMEOUT_SECONDS=900
STELLAR_NETWORK=TESTNET
```

### Flow

#### 1. Get a challenge: `GET /v1/auth/sep10/challenge`

| Query param | Required | Description |
|-------------|----------|-------------|
| `account` | Yes | Stellar public key (`G...`) of the wallet logging in |
| `homeDomain` | No | Must equal the configured home domain if sent |

```bash
curl "https://api.facilpay.com/v1/auth/sep10/challenge?account=GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H"
```

Response `200`:

```json
{
  "transaction": "AAAAAgAAAAD...",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "homeDomain": "facilpay.com",
  "expiresAt": "2026-01-26T12:15:00.000Z"
}
```

The challenge transaction:

- has the server signing account as source, with sequence number `0` (it can never be valid on-chain);
- contains one `manageData` operation named `<homeDomain> auth`, whose source is the client `account` and whose value is `<homeDomain> auth:<64 hex chars random nonce>`;
- carries a text memo with the first 28 characters of the nonce;
- has time bounds from 60 seconds before issue to `SEP10_CHALLENGE_TIMEOUT_SECONDS` after issue;
- is already signed by the server key.

#### 2. Sign it in the wallet

The wallet verifies the challenge (server source account, home domain, time bounds) and adds its signature. With the JS SDK:

```js
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';

const { transaction, networkPassphrase } = challenge; // response from step 1
const tx = TransactionBuilder.fromXDR(transaction, networkPassphrase);
tx.sign(Keypair.fromSecret(walletSecret)); // in practice the wallet signs, e.g. Freighter
const signedXdr = tx.toEnvelope().toXDR('base64');
```

#### 3. Exchange it for tokens: `POST /v1/auth/sep10/token`

| Field | Type | Description |
|-------|------|-------------|
| `transaction` | string (base64 XDR, max 8192) | The challenge signed by both the server and the client |

```bash
curl -X POST https://api.facilpay.com/v1/auth/sep10/token \
  -H "Content-Type: application/json" \
  -d '{ "transaction": "AAAAAgAAAAD...signed..." }'
```

Response `200`:

```json
{
  "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "refresh_token": "550e8400-e29b-41d4-a716-446655440000",
  "user": { "id": "…", "email": "gbrpyhil2ci3fnq4bxlfmndlfjunpu2hy3zmfshonuceoasw7qc7ox2h@stellar.sep10.local", "...": "..." },
  "stellarAccount": "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H"
}
```

#### Errors

| Status | Message | Cause |
|--------|---------|-------|
| 400 | `account must be a valid Stellar public key (G...)` | Bad `account` query parameter |
| 400 | `homeDomain does not match the server home domain` | `homeDomain` override differs from the configured one |
| 400 | `Invalid challenge transaction: …` | XDR cannot be parsed for the configured network, or is a fee-bump envelope |
| 401 | `Unknown or already-used SEP-10 challenge (replay protected)` | Challenge not issued by this server instance, or already redeemed |
| 401 | `SEP-10 challenge has expired` / `SEP-10 challenge is outside its time bounds` | Too late (or too early) |
| 401 | `SEP-10 challenge was not issued by this server` | Transaction source is not the server key |
| 401 | `SEP-10 challenge operation source does not match the client account` | The operation source was changed |
| 401 | `SEP-10 challenge home domain mismatch` | The `manageData` name was changed |
| 401 | `SEP-10 challenge is missing the server signature` / `… the client signature` | A required signature is missing or invalid |
| 403 | `Your merchant team requires SAML SSO` | The user's team enforces SAML |

### How accounts are linked or created

A Stellar account maps to exactly one FacilPay user whose email is the lower-cased account ID followed by `@stellar.sep10.local`, for example `gbrpyhil…qc7ox2h@stellar.sep10.local`.

- **First login** — a user with that synthetic email and a random password is created.
- **Later logins** — the same user is found by that email and logged in.

SEP-10 does not link a wallet to an existing email/password or Google account; each wallet is its own user. The response's `stellarAccount` field tells the client which account was authenticated.

The same `@stellar.sep10.local` marker is what `Sep10Service.verifySep10Token` uses to accept SEP-10 bearer tokens on anchor endpoints (for example SEP-31 sending anchors): only active, non-deleted users with that marker pass.

---

## Security notes

### Google

- **State.** `state` is 16 random bytes (hex). Only its SHA-256 hash is stored server-side. It expires after **10 minutes**, is deleted on first use (success or not), and must be presented on the callback, which protects against CSRF and login replay.
- **PKCE.** A fresh 32-byte `codeVerifier` and its S256 `codeChallenge` are generated per login. Google only issues tokens if the callback sends the matching verifier, so an intercepted `code` is useless on its own.
- **Nonce.** The authorize request does not send an OIDC `nonce`. Replay protection comes from the single-use `state` plus PKCE, and the ID token is received directly from Google's token endpoint over TLS rather than from the browser.
- **ID token checks.** The token's payload is decoded, `email` must be present, `email_verified` must be true and `iss` must be an accepted Google issuer. The JWT signature itself is not re-verified because the token is taken straight from Google's token endpoint response.
- **Redirect URI binding.** The redirect URI used at authorize time is stored with the state and must match at callback time. Any override must also be allow-listed on the Google OAuth client, which Google enforces.
- **Account takeover protection.** An existing account is never linked silently: the user must confirm (`confirmLink: true`) and the existing account must already have a verified email.
- **`codeVerifier` handling.** The verifier is returned to the frontend; keep it in memory or `sessionStorage` for the duration of the redirect only, never in a URL or long-lived storage.

### SEP-10

- **Challenge expiry.** Challenges are valid for `SEP10_CHALLENGE_TIMEOUT_SECONDS` (default 900 s). Both the stored expiry and the transaction's time bounds are checked.
- **Single use.** Challenges are tracked by transaction hash and deleted after a successful login, so a signed challenge cannot be redeemed twice. Any change to the transaction changes its hash and makes it unknown.
- **Nonce.** Each challenge contains 32 random bytes (64 hex chars) in the `manageData` value, so two challenges are never the same.
- **Signatures.** Both the server signature and the client account's signature must be present and valid for the transaction hash.
- **Network binding.** The XDR is parsed with the passphrase for `STELLAR_NETWORK`, so a testnet challenge cannot be used on a mainnet deployment and vice versa.
- **Home domain.** The `manageData` name must be `<homeDomain> auth`; clients cannot request a different home domain.
- **Signer model.** The client signature must come from the account's own key (its `G...` address). Extra signers and on-chain thresholds are not consulted, so a wallet must sign with that key itself.

### Both providers

- `POST /v1/auth/google/authorize`, `POST /v1/auth/google/callback` and `POST /v1/auth/sep10/token` use the stricter `auth` rate limit (`@AuthThrottle()`: 5 requests per 15 minutes). `GET /v1/auth/sep10/challenge` uses the default limit.
- Google state and SEP-10 challenges are kept **in process memory**. They are lost on restart, and in a multi-instance deployment the authorize/challenge call and the callback/token call must reach the same instance (sticky sessions), or the second step fails with the "invalid/unknown" errors above.
- Teams with `requireSso: true` cannot use either provider; users must sign in through [SAML SSO](./SAML_SSO.md).
- Both flows go straight to a session through `completeOAuthLogin`; they do not ask for a TOTP code, even when the user has enabled [two-factor authentication](./TWO_FACTOR_AUTH.md).
- Locked accounts (`403 Account is locked. Please try again later.`) and inactive or deleted users (`401 OAuth login is not available for this account`) are rejected at login time.

## Related

- [Sessions](./SESSIONS.md) — what the returned tokens are and how refresh works
- [OAuth](./OAUTH.md) — FacilPay as an OAuth provider for third-party apps
- [SAML SSO](./SAML_SSO.md) — enterprise single sign-on
- [Stellar](./STELLAR.md) — network configuration
