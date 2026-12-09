# Security

This page describes the security controls implemented in the code. A summary is in the
[project README](../README.md#-security).

## Authentication

`src/middleware/auth.ts`, applied to `/v1/*`.

- Requires `Authorization: Bearer <token>` (case-insensitive scheme). Missing -> `401 UNAUTHORIZED`.
- Verifies the token with `jose.jwtVerify` against the remote JWKS (`SUPABASE_JWKS_URL`), with issuer
  `SUPABASE_JWT_ISSUER`, audience `authenticated` and algorithms `RS256` or `ES256`.
- Claims are parsed with Zod: `sub` must be a UUID (becomes `userId`), `email` is optional.
- Invalid, expired or malformed token -> `401`. JWKS timeout or invalid JWKS -> `503`, so an outage at the
  identity provider is not reported as a bad token.
- Without JWKS configuration every `/v1` request answers `503`.

`GET /health` and `GET /openapi.json` are public. `/api/inngest` is authenticated by the Inngest signature;
`/cron/recompute-stats` by `CRON_SECRET` (constant-time comparison of SHA-256 digests).

## Authorization and tenant isolation

- Every repository method receives `userId` and filters by it, including updates and deletes. A resource of
  another user is indistinguishable from a missing one: `404 NOT_FOUND`.
- The database enforces ownership too: composite foreign keys `(id, user_id)` prevent a child row from
  referencing another user's parent, and a CHECK constraint forces `storage_path` to start with the owner's
  id (see [data model](./data-model.md)).
- Chat tools close over `userId`; the model cannot pass a different one.
- Integration test `tests/integration/isolation.test.ts` checks cross-user access.

### Row Level Security (defense in depth)

The API connects with a privileged role and does not rely on RLS. Still,
`drizzle/supabase/0000_rls_and_storage.sql` enables RLS on all tables and grants the `authenticated` role
**read-only** access to its own rows on user data tables. `user_api_keys`, `model_prices` and `rate_limits`
have no policy, and all privileges on `user_api_keys` are revoked from `anon` and `authenticated`.

## Rate limits

`src/middleware/rate-limit.ts` with rules in `src/app.ts`. Fixed 60-second window per user and bucket:

| Bucket     | Paths                       | Limit / minute |
| ---------- | --------------------------- | -------------- |
| `settings` | `/v1/settings/ai` and below | 60             |
| `chat`     | `/v1/chat`                  | 10             |
| `default`  | every other `/v1/*` path    | 120            |

- The counter is stored in Postgres (`rate_limits`), updated with a single atomic
  `INSERT ... ON CONFLICT DO UPDATE` that resets the window when expired, so all Vercel instances share it.
- Exceeding the limit -> `429 RATE_LIMITED` with `Retry-After` (seconds until reset).
- If the counter store fails (e.g. database unreachable), the request is **served** and a warning is logged:
  availability is preferred over strict limiting.
- An in-memory store exists for tests.

Platform LLM spending is also bounded by the per-user monthly quota
([platform quota](./extraction-pipeline.md#platform-quota)), and extraction jobs run one at a time per user.

## BYOK key encryption

`src/infra/crypto/key-cipher.ts`:

- AES-256-GCM, random 12-byte IV per encryption, 16-byte authentication tag.
- Master key: `KEY_ENCRYPTION_SECRET`, base64 of exactly 32 bytes, registered as `key_version` 1. The stored
  `key_version` selects the master key for decryption, which allows rotation if more versions are
  registered.
- Additional authenticated data (AAD) = `userId:provider`: a ciphertext copied to another user's or
  provider's row fails to decrypt.
- Decryption errors are reported generically ("Impossibile decifrare il segreto").
- Keys must be at least 16 characters; only `last4` is stored in clear and returned by the API.
- A key is verified with the provider before being stored.
- The plaintext exists only in memory during a provider call. It is never logged, returned or put into Inngest
  events (events carry ids only).

## File upload controls

- Allowed types: `image/jpeg`, `image/png`, `image/webp`, `application/pdf`.
- The declared size is checked against `MAX_UPLOAD_BYTES` before issuing an upload URL.
- Upload URLs expire after 120 s, read URLs after 600 s. The bucket is private with no Storage policies.
- On `complete`, the API checks the real object size and sniffs the real type from magic bytes; any mismatch
  deletes the object and the row (`422 UPLOAD_MISMATCH`).
- The bucket itself enforces a size limit and MIME allow-list, so a signed URL cannot be used to store other
  content.
- Uploads never stuck in `pending_upload` are cleaned by the daily cron.

## CORS

`src/middleware/cors.ts`:

- Allowed origin: exact match in `ALLOWED_ORIGINS`, or match of `ALLOWED_ORIGIN_REGEX`. Other origins get no
  CORS headers.
- Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS. Request headers: `Authorization`, `Content-Type`,
  `X-Request-Id`. Exposed: `X-Request-Id`, `Retry-After`. `maxAge` 600 s.
- `credentials: false`: authentication uses the `Authorization` header, never cookies.

## HTTP headers

`hono/secure-headers` with default settings is applied to every response.

## Logging and secret redaction

- `pino` JSON logs. Each request logs method, path, status and duration, never query strings or headers.
- Every log record passes through `redact()` (`src/shared/redact.ts`), which masks with `[REDACTED]`:
  - values of keys named like `authorization`, `cookie`, `x-api-key`, `api_key`, `token`, `access_token`,
    `refresh_token`, `password`, `secret`, `ciphertext`, `auth_tag`, `iv`;
  - strings that look like provider keys (`sk-...`, `sk-ant-...`, `sk-or-...`, `sk-proj-...`), `Bearer` tokens
    and JWTs.
- Pino's own `redact` paths cover `*.authorization`, `*.headers.authorization`, `*.apiKey` as well.
- The Inngest SDK uses the same logger.
- Provider error details are logged (status and truncated body, redacted) but never returned to clients;
  HTTP error messages are generic.
- Validation errors list field paths only, never submitted values.

## Account deletion

`DELETE /v1/account` requires the body `{ "confirm": "ELIMINA" }` and removes Storage files, all database
rows and the Supabase Auth user. Each step is idempotent so a failed deletion can be retried. See the
[API reference](./api.md#delete-v1account).

## LLM-specific safeguards

- Model outputs are always re-validated with Zod before use.
- The extraction prompt instructs the model not to transcribe tax codes, personal names or card numbers.
- Chat answers whose numbers cannot be traced to tool results are replaced by a fixed fallback
  ([chat](./chat.md#grounding-check)).
- Every LLM call is time-bounded (extraction budget, 45 s chat, 120 s statements, 10 s catalog requests).
