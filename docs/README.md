# pitock-api developer documentation

This folder documents the internals of `pitock-api`, the Hono/TypeScript backend of Pitock.
The [project README](../README.md) is the entry point (what the product does, quick start,
metric definitions); the pages below go one level deeper and are derived from the source code.

| Page                                            | What it covers                                                                                 |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [Architecture](./architecture.md)               | Layers, modules, ports and adapters, the container, middleware chain and request lifecycle     |
| [API reference](./api.md)                       | Every HTTP endpoint: method, path, auth, request and response shape, error codes               |
| [Data model](./data-model.md)                   | Postgres tables, enums, relations, constraints, migrations and RLS                             |
| [Extraction pipeline](./extraction-pipeline.md) | Upload flow, Inngest jobs, AI router, BYOK and fallback, tiling, post-processing, usage/cost   |
| [Chat assistant](./chat.md)                     | `POST /v1/chat`: tools, number grounding check, limits                                         |
| [Bank reconciliation](./reconciliation.md)      | Bank accounts, statement import (CSV/Markdown/Excel/PDF), categorization, reconciliation rules |
| [Configuration](./configuration.md)             | Every environment variable, defaults and production requirements                               |
| [Development](./development.md)                 | Local setup, scripts, full local pipeline, tests, fixtures, OpenAPI export                     |
| [Deployment](./deployment.md)                   | Vercel, cron, Inngest, Supabase, migrations                                                    |
| [Security](./security.md)                       | Authentication, authorization, rate limits, key encryption, CORS, logging, storage             |

## Conventions used in the code

- User-facing strings (error messages, LLM prompts, OpenAPI summaries) are in **Italian**. Error
  **codes** are stable English identifiers; clients should branch on `error.code`, not on `message`.
- All dates without an explicit offset are interpreted in the `Europe/Rome` time zone
  (`src/shared/dates.ts`).
- Amounts are stored as `numeric(12,2)` and returned as JSON numbers. There is no currency
  conversion except the fixed indicative rates applied during extraction (see
  [extraction pipeline](./extraction-pipeline.md#post-processing)).
- The machine-readable contract is [`openapi.json`](../openapi.json) (OpenAPI 3.1), also served at
  `GET /openapi.json`.
