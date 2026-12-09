# Configuration

All runtime configuration comes from environment variables, validated with Zod in
`src/config/env.ts`. `loadEnv()` parses `process.env` once and throws `EnvError` with one line per invalid
variable. Empty values (`FOO=`) are treated as unset. [`.env.example`](../.env.example) lists every
variable; never commit a real `.env`.

## Production requirements

With `NODE_ENV=production`, every variable in `REQUIRED_IN_PRODUCTION` must be set or the app refuses to
start:

`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWKS_URL`, `SUPABASE_JWT_ISSUER`, `DATABASE_URL`,
`KEY_ENCRYPTION_SECRET`, `DEFAULT_MODEL`, `PLATFORM_API_KEY`, `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`,
`CRON_SECRET`.

In `development` and `test` they are all optional; features that need a missing value answer
`503 SERVICE_UNAVAILABLE` when used (see [architecture](./architecture.md#container-and-dependency-injection)).

## Application variables

| Variable                         | Type / validation                       | Default                 | Purpose                                                                                                          |
| -------------------------------- | --------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                       | `development` \| `test` \| `production` | `development`           | Enables production checks; `test` silences the logger                                                            |
| `APP_VERSION`                    | non-empty string                        | `0.1.0`                 | Returned by `/health`, used as OpenAPI version and Inngest app version                                           |
| `ALLOWED_ORIGINS`                | comma-separated list                    | `http://localhost:3000` | Exact CORS origins                                                                                               |
| `ALLOWED_ORIGIN_REGEX`           | valid regular expression                | unset                   | Additional CORS origins (e.g. preview deployments of the web app)                                                |
| `SUPABASE_URL`                   | URL                                     | unset                   | Supabase project URL for Storage and Auth admin                                                                  |
| `SUPABASE_SERVICE_ROLE_KEY`      | non-empty string                        | unset                   | Server-only key for Storage and user deletion                                                                    |
| `SUPABASE_JWKS_URL`              | URL                                     | unset                   | JWKS endpoint used to verify access tokens (`https://<ref>.supabase.co/auth/v1/.well-known/jwks.json`)           |
| `SUPABASE_JWT_ISSUER`            | URL                                     | unset                   | Expected `iss` claim (`https://<ref>.supabase.co/auth/v1`)                                                       |
| `DATABASE_URL`                   | non-empty string                        | unset                   | Postgres connection string (Supabase pooler)                                                                     |
| `KEY_ENCRYPTION_SECRET`          | base64 that decodes to exactly 32 bytes | unset                   | Master key (version 1) for BYOK encryption. Generate with `openssl rand -base64 32`                              |
| `DEFAULT_PROVIDER`               | `anthropic` \| `openai` \| `openrouter` | `anthropic`             | Provider of the platform model                                                                                   |
| `DEFAULT_MODEL`                  | non-empty string                        | unset                   | Platform model id; must accept images and PDFs                                                                   |
| `PLATFORM_API_KEY`               | non-empty string                        | unset                   | API key for `DEFAULT_PROVIDER`                                                                                   |
| `PLATFORM_MONTHLY_RECEIPT_LIMIT` | non-negative integer                    | `100`                   | Monthly platform quota per user (see [platform quota](./extraction-pipeline.md#platform-quota))                  |
| `MAX_UPLOAD_BYTES`               | positive integer                        | `10485760` (10 MiB)     | Upload size limit. Keep aligned with the bucket `file_size_limit` in `drizzle/supabase/0000_rls_and_storage.sql` |
| `INNGEST_EVENT_KEY`              | non-empty string                        | unset                   | Key used to send events to Inngest                                                                               |
| `INNGEST_SIGNING_KEY`            | non-empty string                        | unset                   | Verifies requests to `/api/inngest`; without it (and without dev mode) the route answers 503                     |
| `INNGEST_DEV`                    | `0` \| `1`                              | `0`                     | `1` enables Inngest dev mode (local Dev Server, no signature check). Ignored when `NODE_ENV=production`          |
| `CRON_SECRET`                    | string, at least 16 chars               | unset                   | Bearer token required by `GET /cron/recompute-stats`                                                             |
| `PORT`                           | number                                  | `8787`                  | Local server port (`src/dev.ts` only; not validated)                                                             |

If `DEFAULT_MODEL` or `PLATFORM_API_KEY` is missing, platform extractions fail with `AI_NOT_CONFIGURED`.
If `KEY_ENCRYPTION_SECRET` is missing, saving keys returns `503` and BYOK extractions fail with
`AI_NOT_CONFIGURED`.

Changing `KEY_ENCRYPTION_SECRET` makes every stored key undecryptable (the cipher supports multiple key
versions, but `createContainer` only registers the current secret as version 1). Users would have to save
their keys again.

## Script-only variables

These are read directly from `process.env` by scripts, not by the app:

| Variable                                  | Used by                                                                    | Purpose                                                                                                                                                   |
| ----------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                            | `db:migrate`, `seed:demo`, `strip-breakdown-lines.ts`, `drizzle.config.ts` | Target database                                                                                                                                           |
| `MIGRATION_DATABASE_URL`                  | `db:migrate`                                                               | Optional override for migrations (e.g. a direct connection). By default a Supabase pooler URL on port `6543` is rewritten to the session-mode port `5432` |
| `SIMULATE_API_URL`                        | `simulate:upload`                                                          | API base URL, default `http://localhost:8787`                                                                                                             |
| `SIMULATE_EMAIL`, `SIMULATE_PASSWORD`     | `simulate:upload`                                                          | Credentials of a test user in the Supabase project                                                                                                        |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`       | `simulate:upload`                                                          | Used to sign in as the test user and upload to Storage                                                                                                    |
| `SUPABASE_SERVICE_ROLE_KEY`               | `seed:demo`                                                                | Creates/updates the demo user                                                                                                                             |
| `DEMO_EMAIL`, `DEMO_PASSWORD`, `DEMO_END` | `seed:demo`                                                                | Override the demo user's credentials and the last generated date (`YYYY-MM-DD`, default today)                                                            |

## Other configuration files

| File                                    | Purpose                                                                                             |
| --------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `vercel.json`                           | Region `fra1`; daily cron `0 3 * * *` on `/cron/recompute-stats`                                    |
| `drizzle.config.ts`                     | drizzle-kit: schema `src/infra/db/schema/index.ts`, output `drizzle/`, `public` schema only, strict |
| `tsconfig.json` / `tsconfig.build.json` | Type checking / build of `src/` to `dist/`                                                          |
| `vitest.config.ts`                      | Node environment, `NODE_ENV=test`, 20 s test timeout, 30 s hook timeout                             |
| `eslint.config.js`, `.prettierrc.json`  | Lint and format                                                                                     |
| `.github/workflows/ci.yml`              | CI: install, lint, typecheck, unit and integration tests on Node 24                                 |

## Constants in code

Some limits are constants rather than variables:

| Constant                                       | Value         | File                                         |
| ---------------------------------------------- | ------------- | -------------------------------------------- |
| Signed upload URL lifetime                     | 120 s         | `modules/receipts/receipts.service.ts`       |
| Signed read URL lifetime                       | 600 s         | `modules/receipts/receipts.service.ts`       |
| Rate limits per minute (settings/chat/default) | 60 / 10 / 120 | `app.ts`                                     |
| Extraction LLM budget / margin                 | 240 s / 15 s  | `modules/extraction/extraction.service.ts`   |
| Max tiles per image                            | 10            | `modules/extraction/tiles.ts`                |
| Sum tolerance / low confidence                 | 0.05 / 0.5    | `modules/extraction/postprocess.ts`          |
| Indicative EUR rates (USD, GBP, CHF)           | fixed values  | `modules/extraction/postprocess.ts`          |
| Stale `processing` / `pending_upload`          | 10 min / 1 h  | `modules/maintenance/maintenance.service.ts` |
| Model catalog request timeout                  | 10 s          | `infra/llm/model-catalog.adapter.ts`         |
