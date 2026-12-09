# Development

The [project README](../README.md#-quick-start) has the short version. This page adds detail.

## Requirements

- Node.js 24 LTS (`package.json` requires `>=22`; CI runs 24).
- pnpm 12 via Corepack (`corepack enable`). Version pinned in `packageManager`.
- No Docker: integration tests use PGlite (Postgres compiled to WASM).

## Setup

```sh
pnpm install
cp .env.example .env
pnpm dev            # http://localhost:8787/health
```

`pnpm dev` runs `tsx watch --env-file-if-exists=.env src/dev.ts`. With an empty `.env` the server starts:
`/health` and `/openapi.json` work, `/v1/*` answers `503` until auth and database are configured
(see [configuration](./configuration.md)).

## Scripts

| Script                            | Command                                                                | Notes                                             |
| --------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------- |
| `pnpm dev`                        | `tsx watch` on `src/dev.ts`                                            | Reloads on change, reads `.env`                   |
| `pnpm build`                      | `tsc -p tsconfig.build.json`                                           | Emits `dist/`                                     |
| `pnpm lint`                       | `eslint . && prettier --check .`                                       |                                                   |
| `pnpm format`                     | `prettier --write .`                                                   |                                                   |
| `pnpm typecheck`                  | `tsc --noEmit`                                                         | Includes tests and scripts                        |
| `pnpm test`                       | `vitest run --dir tests/unit`                                          |                                                   |
| `pnpm test:integration`           | `vitest run --dir tests/integration`                                   | PGlite, fakes for every external service          |
| `pnpm db:generate`                | `drizzle-kit generate`                                                 | New migration from schema changes                 |
| `pnpm db:migrate`                 | `tsx scripts/migrate.ts`                                               | Drizzle migrations, then `drizzle/supabase/*.sql` |
| `pnpm openapi:export`             | `tsx scripts/export-openapi.ts` + Prettier                             | Rewrites `openapi.json`                           |
| `pnpm inngest:dev`                | `pnpm dlx inngest-cli@latest dev -u http://localhost:8787/api/inngest` | Local Inngest Dev Server                          |
| `pnpm simulate:upload <paths...>` | `tsx scripts/simulate-upload.ts`                                       | Uploads files/folders like the web app            |
| `pnpm seed:demo`                  | `tsx scripts/seed-demo.ts`                                             | Demo user with about one year of receipts         |

## Full local pipeline

To run a real extraction on your machine you need a Supabase project (database, Storage, Auth) and a
provider key for the platform model.

1. In `.env` set at least: `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
   `SUPABASE_JWKS_URL`, `SUPABASE_JWT_ISSUER`, `DEFAULT_PROVIDER`, `DEFAULT_MODEL`, `PLATFORM_API_KEY`,
   `INNGEST_DEV=1`. Add `KEY_ENCRYPTION_SECRET` to test BYOK.
2. `pnpm db:migrate`
3. Terminal 1: `pnpm dev`
4. Terminal 2: `pnpm inngest:dev` (the Dev Server discovers the functions at `/api/inngest`).
5. Terminal 3: `pnpm simulate:upload fixtures/receipts`

`INNGEST_DEV=1` puts the Inngest client in dev mode: events go to the local Dev Server and `/api/inngest`
accepts unsigned requests. It has no effect when `NODE_ENV=production`.

### `simulate:upload`

`scripts/simulate-upload.ts` behaves like the web client, for each file (`.jpg`, `.jpeg`, `.png`, `.webp`,
`.pdf`; folders are expanded):

1. signs in with `SIMULATE_EMAIL`/`SIMULATE_PASSWORD` using the anon key;
2. computes the SHA-256 and calls `POST /v1/receipts/upload-url`;
3. uploads the bytes to Storage with the signed URL;
4. calls `POST /v1/receipts/{id}/complete`;
5. polls `GET /v1/receipts/{id}` every 2 s (up to 180 s) until `extracted` or `failed` and prints the result.

Required: `SIMULATE_EMAIL`, `SIMULATE_PASSWORD`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`; optional
`SIMULATE_API_URL`.

### `seed:demo`

`scripts/seed-demo.ts` creates (or resets the password of) a demo user, deletes its receipts and regenerates
about one year of manual-style receipts with a fixed pseudo-random seed (same data on each run), then
recomputes `stats_monthly`. Needs `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`; credentials
and end date can be set with `DEMO_EMAIL`, `DEMO_PASSWORD`, `DEMO_END`. Run it only against a development
project.

## Fixtures

`fixtures/receipts/` is for real receipt files used with `simulate:upload`. The folder is git-ignored
except its `README.md`, because real receipts contain personal data; redact before committing any.
Automated tests do not use these files.

## Tests

```sh
pnpm test               # unit
pnpm test:integration   # integration
```

### Unit tests (`tests/unit/`)

Pure logic and small components without a database: env parsing, key cipher, redaction, rate limiter,
tiling, post-processing, merchant harmonization, statement CSV parsing and de-duplication, reconciliation,
grounding, model catalog parsing, OpenAPI validity (`@seriousme/openapi-schema-validator`), and a check on the
Supabase SQL migration.

### Integration tests (`tests/integration/`)

Full HTTP requests against `createApp()` built with `buildContainer()` and test infrastructure:

| Helper                        | Provides                                                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `tests/helpers/db.ts`         | PGlite with a stub `auth.users` table and all Drizzle migrations applied (not the Supabase SQL)                               |
| `tests/helpers/auth.ts`       | Local ES256 key pair and JWKS; signs test access tokens                                                                       |
| `tests/helpers/fakes.ts`      | `FakeStorage`, `FakeQueue`, `FakeClock`, `FakeLlm`, `FakeCatalog`, `FakeUserAdmin`, sample JPEG/PDF bytes, valid model output |
| `tests/helpers/app.ts`        | `createTestApp(envOverrides)` wiring everything together                                                                      |
| `tests/helpers/extraction.ts` | Upload helpers and `runJobs()` to execute queued events                                                                       |
| `tests/helpers/seed.ts`       | Seed extracted receipts and AI settings                                                                                       |
| `tests/helpers/test-env.ts`   | Test environment values                                                                                                       |

No real network call is made: the LLM, Storage, Auth admin, model catalog and queue are fakes behind the
ports. Topics covered include receipts, extraction, AI router, settings, usage, stats, chat, reconciliation,
maintenance, account deletion, rate-limit store, database schema constraints and cross-user isolation
(`isolation.test.ts`).

PGlite can be slow to start, hence the 20 s / 30 s timeouts in `vitest.config.ts`.

## OpenAPI contract

`openapi.json` at the repository root is the contract the web app generates its types from. After changing
any route or schema:

```sh
pnpm openapi:export
```

The script builds the app with a minimal test environment (no secrets, no external calls), requests
`/openapi.json` and writes it formatted. Commit the result together with the code change.

When adding a route, use `createRoute` with Zod schemas registered via `.openapi("Name")`, include
`security` for `/v1` routes, spread `commonErrors` (and `notFoundError` where relevant), and mount the
router in `src/app.ts`.

## Adding a feature module

Follow the existing layout:

1. `modules/<name>/<name>.schemas.ts`: Zod request/response schemas.
2. `<name>.repo.ts`: Drizzle queries, every method takes `userId`.
3. `<name>.service.ts`: logic, depending only on repos and ports.
4. `<name>.routes.ts`: `createRouter().openapi(route, handler)`.
5. Wire the service in `buildContainer` (`src/container.ts`) and the routes in `src/app.ts`.
6. Unit and integration tests, then `pnpm openapi:export`.

## CI

`.github/workflows/ci.yml` runs on pushes to `main` and on pull requests: `pnpm install --frozen-lockfile`,
`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration` on Node 24.
