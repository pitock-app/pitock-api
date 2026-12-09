# Deployment

Production runs on Vercel, with Supabase (Postgres, Storage, Auth) and Inngest Cloud. The short checklist is
in the [project README](../README.md); this page explains each piece.

```mermaid
flowchart LR
    W[Web client] -->|HTTPS + JWT| V[Vercel function<br/>pitock-api]
    W -->|signed upload| ST[(Supabase Storage<br/>bucket receipts)]
    V --> PG[(Supabase Postgres<br/>via pooler)]
    V --> ST
    V -->|JWKS| AU[Supabase Auth]
    V -->|send events| IN[[Inngest Cloud]]
    IN -->|signed POST /api/inngest| V
    CR[Vercel Cron 03:00 UTC] -->|Bearer CRON_SECRET| V
    V --> LLM{{LLM providers}}
```

## Vercel

- **Entry point**: `src/index.ts` default-exports the Hono app (`createApp(loadEnv())`). It imports `hono`
  explicitly so Vercel detects the framework.
- **Region**: `fra1` (`vercel.json`).
- **Environment**: set every variable listed in [configuration](./configuration.md#production-requirements)
  with `NODE_ENV=production`. A missing required variable makes the function fail at startup with an
  `EnvError` that names it.
- **Request body limit**: Vercel caps request bodies at 4.5 MB. Receipt files are uploaded directly to Storage
  and never pass through the function; statement imports are limited to 4,000,000 base64 characters and the
  stats dataset is paginated for the same reason.
- **Function duration**: the extraction job reads the real function deadline with `getDeadline()` from
  `@vercel/functions` and stops its LLM calls 15 s before it, so the receipt can be marked `failed` with
  `TIMEOUT` instead of being killed mid-way.

### Cron

`vercel.json` declares one cron:

```json
{ "path": "/cron/recompute-stats", "schedule": "0 3 * * *" }
```

Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` when `CRON_SECRET` is set in the project. The handler:

1. **Cleanup** (`maintenance.service.ts`), errors logged but not fatal:
   - receipts in `processing` not updated for 10 minutes -> `failed` with `TIMEOUT`;
   - receipts in `pending_upload` older than 1 hour (up to 500 per run) -> Storage objects deleted, then rows;
   - `rate_limits` rows whose window ended more than 1 hour ago -> deleted.
2. **Recompute** stats and merchant names for every user that has receipts or monthly stats; a failure on one
   user does not stop the others.

The response reports `users`, `failed` and the cleanup counters; failures are logged.

## Supabase

### Database

The app connects with `DATABASE_URL`, normally the Supabase **transaction pooler** (port `6543`). The client
uses `prepare: false` because the transaction pooler does not support prepared statements, and `max: 1`
connection per function instance. Session settings are ignored by the transaction pooler, so the role's
`statement_timeout` applies.

### Database migrations

Run `pnpm db:migrate` from a machine with the production `DATABASE_URL` (in `.env` or the shell). It:

1. switches a `*.pooler.supabase.com:6543` URL to port `5432` (session mode) unless
   `MIGRATION_DATABASE_URL` is set;
2. sets `lock_timeout = '10s'`, so a migration blocked by a running query fails fast instead of queueing and
   blocking reads;
3. applies the Drizzle migrations in `drizzle/`;
4. applies every `drizzle/supabase/*.sql` file (idempotent): RLS, read-only policies, the private `receipts`
   bucket.

If a migration fails on the lock timeout, find the blocker with `pg_stat_activity` / `pg_locks`, terminate it
and run again (see the tip in the [project README](../README.md#full-local-pipeline-real-extraction)).

Apply migrations before deploying code that depends on them.

### Storage

Bucket `receipts`, private, size limit 10485760 bytes, MIME types jpeg/png/webp/pdf (created by the SQL
above). Objects live at `{user_id}/{receipt_id}.{ext}`. There are no Storage policies: clients only get
short-lived signed URLs issued by the API. The API uses `SUPABASE_SERVICE_ROLE_KEY`.

### Auth

The API never issues tokens. It verifies Supabase access tokens against `SUPABASE_JWKS_URL` with issuer
`SUPABASE_JWT_ISSUER` and audience `authenticated` (algorithms RS256 or ES256). Account deletion uses the
Auth admin API with the service role key.

## Inngest

- The app registers itself as `pitock-api` with `APP_VERSION`.
- In Inngest Cloud, sync the app at `https://<api-domain>/api/inngest`.
- `INNGEST_EVENT_KEY` lets the API send events; `INNGEST_SIGNING_KEY` lets the handler verify Inngest's
  requests. Without a signing key the handler returns `503` (unless dev mode is on outside production).
- Functions: `extract-receipt` and `recompute-stats` (see [architecture](./architecture.md#background-work)).

## Post-deploy checks

1. `GET https://<api-domain>/health` returns `{ "ok": true, "version": ... }`.
2. `GET /openapi.json` returns the contract.
3. A `/v1/me` call with a valid user token returns `200`.
4. The Inngest dashboard shows both functions synced.
5. Optionally insert rows into `model_prices` so usage reports show costs.

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs lint, typecheck, unit and integration tests on every push
to `main` and on pull requests. It does not deploy.
