# Architecture

`pitock-api` is a single Hono application (`@hono/zod-openapi`) written in TypeScript (ESM, strict).
The same app object runs on Vercel (default export of `src/index.ts`) and locally through
`@hono/node-server` (`src/dev.ts`, port `8787` or `$PORT`).

## Layers

```mermaid
flowchart TD
    R[routes<br/>modules/*/*.routes.ts] --> S[services<br/>modules/*/*.service.ts]
    S --> RP[repositories<br/>modules/*/*.repo.ts]
    S --> P[ports<br/>src/ports/*.port.ts]
    RP --> DB[(Drizzle Db<br/>infra/db)]
    A[adapters<br/>src/infra/*] -. implement .-> P
    J[jobs<br/>src/jobs/*.job.ts] --> S
```

| Layer        | Location                     | Responsibility                                                                                                                      |
| ------------ | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Routes       | `src/modules/*/*.routes.ts`  | Declare OpenAPI routes with Zod schemas, read `userId` from the context, call one service method, map the HTTP status. No SQL.      |
| Services     | `src/modules/*/*.service.ts` | Business logic. Depend on repositories and on ports, never on SDKs directly.                                                        |
| Repositories | `src/modules/*/*.repo.ts`    | The only place with Drizzle queries. Every method takes `userId` and filters by it (the cron's `listUserIds` is the one exception). |
| Ports        | `src/ports/`                 | Interfaces: `StoragePort`, `LlmPort`, `ModelCatalogPort`, `QueuePort`, `Clock`, `UserAdminPort`.                                    |
| Adapters     | `src/infra/`                 | Real implementations: Supabase Storage, Supabase Auth admin, Vercel AI SDK, provider model catalogs, Inngest, Postgres, AES-GCM.    |
| Jobs         | `src/jobs/`                  | Inngest function bodies: validate the event payload with Zod and call a service.                                                    |
| Shared       | `src/shared/`                | Errors, OpenAPI helpers, pagination cursors, date parsing (`Europe/Rome`), MIME sniffing, log redaction, router factory.            |

## Modules

| Module           | Main files                                                                                                                                       | Purpose                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `account`        | `account.routes.ts`, `account.service.ts`, `account.repo.ts`                                                                                     | `GET /v1/me`, `DELETE /v1/account`                                                                        |
| `receipts`       | `receipts.routes.ts`, `receipts.service.ts`, `receipts.repo.ts`, `receipts.schemas.ts`, `receipts.mappers.ts`                                    | Upload flow, manual entry, list/detail, re-extract, delete, entry edits                                   |
| `extraction`     | `extraction.service.ts`, `extraction-edit.service.ts`, `extractions.repo.ts`, `prompts.ts`, `postprocess.ts`, `tiles.ts`, `extraction.schema.ts` | LLM extraction job and manual corrections                                                                 |
| `ai`             | `ai-router.ts`, `providers.ts`, `models.service.ts`, `llm-call.ts`                                                                               | Provider/model/key selection, model catalog, key test, shared LLM error mapping and usage logging         |
| `settings`       | `settings.routes.ts`, `settings.service.ts`, `settings.repo.ts`                                                                                  | AI settings and encrypted BYOK keys                                                                       |
| `usage`          | `usage.routes.ts`, `usage.service.ts`, `usage.repo.ts`, `pricing.ts`, `quota.ts`                                                                 | LLM usage reports, cost computation, platform quota                                                       |
| `stats`          | `stats.routes.ts`, `stats.service.ts`, `stats.repo.ts`, `merchants.ts`                                                                           | Spending stats, dataset for browser analytics, monthly pre-aggregates, merchant harmonization, cron route |
| `chat`           | `chat.routes.ts`, `chat.service.ts`, `chat.tools.ts`, `grounding.ts`                                                                             | Natural-language Q&A over the user's spending ([details](./chat.md))                                      |
| `reconciliation` | `reconciliation.*.ts`, `statement.ts`, `statement-pdf.ts`, `dedupe.ts`, `categorize.ts`, `reconcile.ts`                                          | Bank accounts, statement import, reconciliation ([details](./reconciliation.md))                          |
| `maintenance`    | `maintenance.service.ts`, `maintenance.repo.ts`                                                                                                  | Housekeeping run by the daily cron                                                                        |

## Container and dependency injection

`src/container.ts` has two functions:

- **`buildContainer(env, infra)`** takes an `Infra` object (db, storage, queue, clock, auth verifier,
  llm, model catalog, user admin, optional rate-limit store) and wires every repository and service.
  The result type is `Container`. Tests call this with PGlite and fakes (`tests/helpers/`).
- **`createContainer(env, inngest)`** builds the real adapters and calls `buildContainer`. It opens
  no connection at startup. Anything missing from the environment is replaced by a stub that throws
  `AppError("SERVICE_UNAVAILABLE")` only when used:
  - no `DATABASE_URL` -> `unavailableDb()` (a `Proxy` that throws on any access);
  - no `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` -> storage and user-admin stubs;
  - no `SUPABASE_JWKS_URL` / `SUPABASE_JWT_ISSUER` -> auth verifier stub;
  - no `KEY_ENCRYPTION_SECRET` -> `cipher` is `null`; BYOK operations answer `503` or fail the extraction with `AI_NOT_CONFIGURED`.

This is why the app boots in development and test without any secret.

The container is attached to every request (`c.set("container", ...)`) and routes reach services
through `c.get("container")`.

## Request lifecycle

Middleware is registered in `src/app.ts` in this order:

| #   | Scope   | Middleware              | Effect                                                                                                                          |
| --- | ------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `*`     | `requestId()`           | Reuses `X-Request-Id` if it matches `^[A-Za-z0-9_-]{8,64}$`, otherwise generates a UUID; echoes it in the response header.      |
| 2   | `*`     | `requestLogger(logger)` | Child pino logger with `requestId`; one `request` log line per request (method, path, status, ms). No query string, no headers. |
| 3   | `*`     | `secureHeaders()`       | Hono default security headers.                                                                                                  |
| 4   | `*`     | `cors(env)`             | Allow-list CORS (see [security](./security.md#cors)).                                                                           |
| 5   | `*`     | container injection     | `c.set("container", container)`.                                                                                                |
| 6   | `/v1/*` | `requireAuth()`         | Verifies the Supabase JWT, sets `userId` and `email`.                                                                           |
| 7   | `/v1/*` | `rateLimit(...)`        | Per-user fixed-window limit by bucket (see [security](./security.md#rate-limits)).                                              |

Then the route handler runs. Request validation is done by `@hono/zod-openapi`; the router created by
`createRouter()` (`src/shared/router.ts`) has a `defaultHook` that turns a failed validation into
`AppError("VALIDATION_ERROR", "Campi non validi: <paths>")`, listing only field paths, never values.

```mermaid
sequenceDiagram
    participant C as Client
    participant M as Middleware
    participant R as Route
    participant S as Service
    participant Repo as Repository
    C->>M: HTTP request
    M->>M: request id, log, headers, CORS
    M->>M: /v1/*: JWT verify, rate limit
    M->>R: validated by Zod
    R->>S: service(userId, input)
    S->>Repo: query filtered by userId
    Repo-->>S: rows
    S-->>R: DTO
    R-->>C: JSON + X-Request-Id
```

### Error handling

`src/middleware/error-handler.ts` is the single place where errors become responses:

- `AppError` -> its mapped status and body `{ "error": { "code", "message", "requestId", ...details } }`.
  Status codes live in `ERROR_CODES` (`src/shared/errors.ts`). Errors with status >= 500 are logged.
- Hono `HTTPException` with status < 500 -> `UNAUTHORIZED` (401) or `VALIDATION_ERROR`, message `"Richiesta non valida"`.
- Anything else -> `500 INTERNAL`, logged as `unhandled error`.
- Unknown route -> `404 NOT_FOUND`.

The full list of codes is in the [API reference](./api.md#errors).

## Routes outside `/v1`

| Path                        | Auth                      | Notes                                                                            |
| --------------------------- | ------------------------- | -------------------------------------------------------------------------------- |
| `GET /health`               | none                      | `{ ok: true, version }`                                                          |
| `GET /openapi.json`         | none                      | OpenAPI 3.1 document generated from the route definitions                        |
| `GET/POST/PUT /api/inngest` | Inngest request signature | Served only when `INNGEST_SIGNING_KEY` is set or dev mode is on; otherwise `503` |
| `GET /cron/recompute-stats` | `Bearer CRON_SECRET`      | Not part of the OpenAPI contract                                                 |

## Background work

Two Inngest functions are registered in `src/infra/queue/inngest.functions.ts`:

| Function id       | Trigger event      | Options                                             | Body                                  |
| ----------------- | ------------------ | --------------------------------------------------- | ------------------------------------- |
| `extract-receipt` | `receipt/uploaded` | `retries: 0`, concurrency 1 per `event.data.userId` | `extraction.process(...)` in one step |
| `recompute-stats` | `stats/recompute`  | debounce 10 s per user, concurrency 1 per user      | `stats.recompute(userId)` in one step |

Events carry ids only (`QueueEvents` in `src/ports/queue.port.ts`); payloads are re-validated with Zod in
`src/jobs/`. See the [extraction pipeline](./extraction-pipeline.md) for details.

## Database access

`src/infra/db/client.ts` creates a `postgres-js` client with `prepare: false` (required by the Supabase
transaction pooler), `max: 1`, `connect_timeout: 10`, `idle_timeout: 20`, `max_lifetime: 300` seconds.
The `Db` type is driver-agnostic so tests can use PGlite with the same schema.

`timestamptz(date)` (`src/infra/db/timestamptz.ts`) casts a `Date` parameter explicitly for comparisons
against SQL expressions such as `coalesce(...)`.
