# API reference

The authoritative, typed contract is [`openapi.json`](../openapi.json) (OpenAPI 3.1), generated from the
route definitions by `pnpm openapi:export` and also served at `GET /openapi.json`. This page explains
each endpoint's behavior, which the schema alone does not show.

## General rules

- **Base path**: all application endpoints are under `/v1`.
- **Auth**: every `/v1/*` route requires `Authorization: Bearer <Supabase access token>`
  (security scheme `bearerAuth`). See [security](./security.md#authentication).
- **Content type**: JSON request and response bodies.
- **Dates**: ISO 8601. Inputs without an offset (date-only or local date-time) are interpreted in
  `Europe/Rome`. Impossible dates such as `2026-02-30` are rejected.
- **Range ends**: where a `to` query parameter accepts a date-only value, it covers the whole day
  (the server converts it to an exclusive upper bound at the start of the next day).
- **Pagination** (`/v1/receipts`, `/v1/usage/calls`): `?cursor=&limit=` with `limit` 1-100, default 20.
  Response `{ items, nextCursor }`; `nextCursor` is an opaque base64url string or `null` on the last page.
  Ordering is `created_at desc, id desc`.
- **Request id**: every response carries `X-Request-Id`; error bodies repeat it as `error.requestId`.
- **Rate limit**: exceeding the per-minute limit returns `429 RATE_LIMITED` with a `Retry-After` header.

### Errors

Every error response has this shape:

```json
{ "error": { "code": "NOT_FOUND", "message": "Risorsa non trovata", "requestId": "..." } }
```

`DUPLICATE` errors add `duplicateOf` (the id of the existing resource). Messages are in Italian and
not meant to be parsed.

| Code                      | HTTP | Raised when                                                                                   |
| ------------------------- | ---- | --------------------------------------------------------------------------------------------- |
| `VALIDATION_ERROR`        | 400  | Invalid body/query/params, invalid cursor or date range                                       |
| `UNAUTHORIZED`            | 401  | Missing/invalid/expired token, wrong cron secret                                              |
| `FORBIDDEN`               | 403  | Defined, currently not raised by any route                                                    |
| `NOT_FOUND`               | 404  | Resource missing or owned by another user                                                     |
| `DUPLICATE`               | 409  | Same file (SHA-256) already uploaded; bank account name already used                          |
| `INVALID_STATE`           | 409  | Operation not allowed in the receipt's/extraction's current state                             |
| `UPLOAD_MISSING`          | 409  | `complete` called but the object is not in Storage                                            |
| `USER_KEY_MISSING`        | 409  | BYOK needed but no key saved for the provider                                                 |
| `FILE_TOO_LARGE`          | 413  | Declared size above `MAX_UPLOAD_BYTES`                                                        |
| `UNSUPPORTED_FILE_TYPE`   | 415  | Model/provider does not accept the file (chat, statement PDF)                                 |
| `UPLOAD_MISMATCH`         | 422  | Uploaded object differs from the declared size/type                                           |
| `USER_KEY_INVALID`        | 422  | Provider rejected the user's key, or the stored key cannot be decrypted                       |
| `USER_KEY_QUOTA`          | 422  | Provider reports exhausted credit/quota for the user's key                                    |
| `RATE_LIMITED`            | 429  | Per-user rate limit exceeded                                                                  |
| `PLATFORM_QUOTA_EXCEEDED` | 429  | Monthly platform quota used up (synchronous LLM operations)                                   |
| `INTERNAL`                | 500  | Unhandled error                                                                               |
| `PROVIDER_UNAVAILABLE`    | 502  | LLM provider error, unreachable, or invalid model output                                      |
| `SERVICE_UNAVAILABLE`     | 503  | A dependency is not configured (DB, storage, auth, cipher, Inngest, cron) or JWKS unreachable |

Every authenticated route can also return `400`, `401`, `429`, `500` and `503`.

## Endpoint index

| Method       | Path                              | Summary                                               |
| ------------ | --------------------------------- | ----------------------------------------------------- |
| GET          | `/health`                         | Liveness, public                                      |
| GET          | `/openapi.json`                   | Contract, public                                      |
| GET          | `/v1/me`                          | Current user, AI mode, platform quota                 |
| DELETE       | `/v1/account`                     | Delete user, files and data                           |
| POST         | `/v1/receipts/upload-url`         | Create receipt, get signed upload URL                 |
| POST         | `/v1/receipts/{id}/complete`      | Confirm upload, queue extraction                      |
| POST         | `/v1/receipts/manual`             | Manual receipt (no LLM)                               |
| GET          | `/v1/receipts`                    | Paginated list with filters                           |
| GET          | `/v1/receipts/{id}`               | Detail with current extraction and signed file URL    |
| DELETE       | `/v1/receipts/{id}`               | Delete file, extractions, items                       |
| GET          | `/v1/receipts/{id}/extractions`   | Extraction history                                    |
| POST         | `/v1/receipts/{id}/reextract`     | Queue a new extraction                                |
| PATCH        | `/v1/extractions/{id}`            | Correct the current extraction                        |
| PUT          | `/v1/avoidability`                | Set avoidability of an item, receipt or bank movement |
| PATCH        | `/v1/entries/{target}/{id}`       | Change category / merchant of an entry                |
| DELETE       | `/v1/entries/{target}/{id}`       | Delete an item, receipt or bank movement              |
| GET          | `/v1/settings/ai`                 | AI settings, saved keys (last4), quota                |
| PUT          | `/v1/settings/ai`                 | Update mode, provider, model, fallback                |
| PUT          | `/v1/settings/ai/keys/{provider}` | Verify, encrypt and save a key                        |
| DELETE       | `/v1/settings/ai/keys/{provider}` | Delete a key                                          |
| GET          | `/v1/settings/ai/models`          | Live model list of a provider                         |
| POST         | `/v1/settings/ai/test`            | Minimal call to test key + model                      |
| GET          | `/v1/usage`                       | LLM usage totals and series                           |
| GET          | `/v1/usage/calls`                 | Recent LLM calls                                      |
| GET          | `/v1/stats`                       | Spending statistics                                   |
| GET          | `/v1/stats/dataset`               | Receipts + items page for browser analytics           |
| POST         | `/v1/chat`                        | Natural-language question about spending              |
| GET          | `/v1/bank-accounts`               | List bank accounts                                    |
| POST         | `/v1/bank-accounts`               | Create a bank account                                 |
| DELETE       | `/v1/bank-accounts/{id}`          | Delete account and its movements                      |
| POST         | `/v1/bank-accounts/{id}/import`   | Import a statement file                               |
| POST         | `/v1/bank-accounts/categorize`    | LLM categorization of uncategorized expenses          |
| GET          | `/v1/reconciliation`              | Movements reconciled across accounts and receipts     |
| GET/POST/PUT | `/api/inngest`                    | Inngest handler (not in the contract)                 |
| GET          | `/cron/recompute-stats`           | Daily cron (not in the contract)                      |

---

## System

### `GET /health`

Public. `200 { "ok": true, "version": "<APP_VERSION>" }`.

### `GET /openapi.json`

Public. OpenAPI 3.1 document, title `Pitock API`, version `APP_VERSION`.

---

## Account

### `GET /v1/me`

`200`:

```json
{
  "userId": "uuid",
  "email": "string | null",
  "ai": { "mode": "platform | byok", "provider": "string | null", "model": "string | null" },
  "platformQuota": { "used": 0, "limit": 100 }
}
```

With `mode=platform` (or no settings) `provider`/`model` are `DEFAULT_PROVIDER`/`DEFAULT_MODEL`;
with `byok` they are the user's saved choice. `platformQuota` is explained in
[extraction pipeline](./extraction-pipeline.md#platform-quota).

### `DELETE /v1/account`

Body `{ "confirm": "ELIMINA" }` (literal). `204`.

Order of operations (`account.service.ts`), each step idempotent so the request can be retried:

1. Delete all Storage objects referenced by the user's receipts (batches of 100), then the whole `{userId}/` folder.
2. Delete all rows of the user in one transaction.
3. Delete the Supabase Auth user (a 404 from Supabase is ignored).
4. Clean the `{userId}/` folder again, for uploads that landed during the deletion.

If Storage fails in step 1, nothing else is deleted.

---

## Receipts

### `POST /v1/receipts/upload-url`

Creates a `receipts_raw` row in `pending_upload` and returns a signed upload URL valid 120 seconds.

Body:

| Field              | Type                                                             | Notes                         |
| ------------------ | ---------------------------------------------------------------- | ----------------------------- |
| `source`           | `camera` \| `file`                                               |                               |
| `sha256`           | 64 hex chars                                                     | lower-cased by the server     |
| `mimeType`         | `image/jpeg` \| `image/png` \| `image/webp` \| `application/pdf` |                               |
| `sizeBytes`        | positive integer                                                 | must be <= `MAX_UPLOAD_BYTES` |
| `capturedAt`       | ISO date, optional                                               |                               |
| `originalFilename` | string 1-255, optional                                           |                               |

`201`: `{ receiptId, path, uploadUrl, token, expiresAt }`. The storage path is `{userId}/{receiptId}.{ext}`.

Errors: `413 FILE_TOO_LARGE`; `409 DUPLICATE` with `duplicateOf` if the user already has a receipt with
the same SHA-256 in any state other than `pending_upload`. A previous `pending_upload` with the same hash
is deleted (row and object) and the upload starts over.

The client then uploads the bytes directly to Supabase Storage with `uploadUrl`/`token`; file bytes never
pass through the API.

### `POST /v1/receipts/{id}/complete`

Re-checks the uploaded object, moves the receipt to `uploaded` and sends the Inngest event
`receipt/uploaded`. `202 { "status": "uploaded" }`.

Checks, in order:

1. The receipt has a file and is in `pending_upload`, else `409 INVALID_STATE`.
2. The object exists in Storage, else `409 UPLOAD_MISSING`.
3. Real size <= `MAX_UPLOAD_BYTES`, equal to the declared `sizeBytes`, and the MIME type sniffed from the
   first 16 bytes (magic numbers) equals the declared one. Otherwise the object **and** the row are
   deleted and the response is `422 UPLOAD_MISMATCH` (so the same file can be uploaded again without a `409`).

### `POST /v1/receipts/manual`

Creates a receipt with `source=manual`, `status=extracted` and an extraction with `method=manual` in one
transaction (the request body is stored as `raw_json`). No LLM call. Queues `stats/recompute`.

Body (`ManualReceiptInput`):

| Field           | Type                                                            | Required |
| --------------- | --------------------------------------------------------------- | -------- |
| `merchantName`  | string 1-200                                                    | yes      |
| `merchantBrand` | string 1-100                                                    | no       |
| `merchantVat`   | string 1-32                                                     | no       |
| `purchasedAt`   | ISO date                                                        | yes      |
| `currency`      | 3 letters, default `EUR`                                        | no       |
| `total`         | number                                                          | yes      |
| `taxTotal`      | number                                                          | no       |
| `paymentMethod` | `contanti` \| `carta` \| `bancomat` \| `altro` \| `sconosciuto` | yes      |
| `category`      | see [categories](#enumerations)                                 | yes      |
| `avoidability`  | `essenziale` \| `utile` \| `superfluo`                          | no       |
| `notes`         | string <= 2000                                                  | no       |
| `items`         | array (<= 500) of `ItemInput`                                   | no       |

`ItemInput`: `description` (required, 1-500), and optional `quantity`, `unitPrice`, `amount`, `vatRate` (0-100),
`category`, `normalizedName`, `brand`, `size` (> 0), `sizeUnit` (`g`,`kg`,`ml`,`cl`,`l`,`pz`), `avoidability`.

`201`: `ReceiptDetail` (see below).

### `GET /v1/receipts`

Query: `cursor`, `limit`, `from`, `to`, `status`, `category`, `source`, `q` (1-100 chars).

- `from`/`to` filter on `coalesce(purchased_at, created_at)`; a date-only `to` includes the whole day.
- `category` filters on the current extraction's category.
- `q` is a case-insensitive substring match on the merchant name or the original filename
  (`%`, `_` and `\` are escaped).

`200`: `{ items: ReceiptListItem[], nextCursor }` where `ReceiptListItem` is
`{ id, source, status, merchantName, purchasedAt, total, currency, category, thumbnailUrl?, createdAt }`.
Merchant/total/category come from the current extraction (left join, so `null` for receipts not yet
extracted). `thumbnailUrl` is declared in the schema but the current implementation does not set it.

### `GET /v1/receipts/{id}`

`200` `ReceiptDetail`:

```ts
{
  receipt: Receipt;               // raw row: id, source, status, originalFilename, sha256, mimeType,
                                  // sizeBytes, capturedAt, errorCode, createdAt, updatedAt
  fileUrl?: string;               // signed read URL, 600 s; omitted for manual or pending_upload
  extraction?: ExtractionDetail;  // current extraction, with items
  items: ReceiptItem[];           // same as extraction.items, [] if none
  usage?: { provider, model, totalTokens, costUsd }; // the successful call that produced it
}
```

`receipt.errorCode` is set when `status=failed`; values are listed in
[extraction pipeline](./extraction-pipeline.md#failure-codes).

### `DELETE /v1/receipts/{id}`

Deletes the Storage object (idempotent), then the row (extractions and items cascade). Queues
`stats/recompute`. `204`. `llm_usage` rows survive with `receipt_id` set to null.

### `GET /v1/receipts/{id}/extractions`

`200 { items: ExtractionDetail[] }`, newest first, including non-current versions.

### `POST /v1/receipts/{id}/reextract`

Optional body `{ provider?, model? }`. Not allowed for `source=manual` (`409 INVALID_STATE`). The receipt
must be `extracted` or `failed`; it goes back to `uploaded` with `errorCode=null` and `receipt/uploaded`
is sent with the override. `202 { "status": "uploaded" }`. The job creates a new current extraction; the
previous one stays in the history. How the override is resolved is described in
[AI router](./extraction-pipeline.md#ai-router).

---

## Corrections

### `PATCH /v1/extractions/{id}`

Edits the extraction **in place** (it must be the current one, else `409 INVALID_STATE`), sets
`edited_by_user=true` and queues `stats/recompute`. All fields are optional but at least one is required:
`merchantName`, `merchantBrand`, `merchantVat`, `merchantAddress`, `purchasedAt`, `currency`, `total`,
`taxTotal`, `paymentMethod`, `category`, `avoidability`, `notes`, `items`. Most fields accept `null`.
If `items` is present it **replaces all** lines. `200` `ExtractionDetail`.

### `PUT /v1/avoidability`

Body `{ target: "item" | "receipt" | "bank", id, avoidability: "essenziale" | "utile" | "superfluo" | null }`.

- `item`: a `receipt_items` row;
- `receipt`: the current extraction of receipt `id`;
- `bank`: a `bank_transactions` row.

`204`, or `404` if the target does not belong to the user. Does not queue a recompute.

### `PATCH /v1/entries/{target}/{id}`

Body `{ category?, merchantName? }` (at least one). `target` as above.

- `item`: only `category` (sending `merchantName` is a `400`).
- `receipt`: updates the current extraction's `category` and sets **both** `merchant_name` and
  `merchant_brand` to `merchantName` (the brand wins in merchant harmonization); marks it edited.
- `bank`: updates `category` and `counterparty`.

Queues `stats/recompute`. `204`.

### `DELETE /v1/entries/{target}/{id}`

- `receipt`: same as `DELETE /v1/receipts/{id}`.
- `item`: deletes the line and subtracts its amount from the extraction total (amount, or
  `unitPrice * (quantity ?? 1)`, or 0), marking the extraction edited.
- `bank`: deletes the bank movement.

Queues `stats/recompute`. `204`.

---

## AI settings

Bucket `settings` of the rate limiter (60 requests/minute). See also
[BYOK](./extraction-pipeline.md#byok-keys) and [key encryption](./security.md#byok-key-encryption).

### `GET /v1/settings/ai`

`200` `AiSettings`:

```json
{
  "mode": "platform",
  "provider": null,
  "model": null,
  "fallbackToPlatform": false,
  "keys": [{ "provider": "openai", "last4": "abcd", "verifiedAt": "2026-..." }],
  "platformQuota": { "used": 3, "limit": 100 }
}
```

### `PUT /v1/settings/ai`

Body `{ mode: "platform" | "byok", provider?, model?, fallbackToPlatform? }`. Omitted fields keep their
saved value. `model` must match `^[\w.:/@+-]+$`, max 200. With `mode=byok`, `provider` and `model` are
required (`400`) and a key for that provider must be saved (`409 USER_KEY_MISSING`). `200` `AiSettings`.

### `PUT /v1/settings/ai/keys/{provider}`

`provider`: `anthropic` | `openai` | `openrouter`. Body `{ apiKey }` (16-512 chars, no whitespace).

The key is first verified against the provider without consuming tokens (Anthropic and OpenAI: model
list endpoint; OpenRouter: `/api/v1/key`). Then it is encrypted and upserted. `200`
`{ provider, last4, verifiedAt }`. Errors: `422 USER_KEY_INVALID` (401/403 from provider),
`422 USER_KEY_QUOTA` (402/429), `502 PROVIDER_UNAVAILABLE`, `503` if the cipher is not configured.

### `DELETE /v1/settings/ai/keys/{provider}`

Deletes the key; if the user was in `byok` mode on that provider, mode reverts to `platform` in the same
transaction. `204`, or `404` if there was no key.

### `GET /v1/settings/ai/models?provider=`

Live model list fetched with the user's saved key (10 s timeout).
`200 { models: [{ id, label, supportsImages, supportsPdf }] }`.

- Anthropic: capabilities from the API (`null` if not declared), up to 5 pages of 1000.
- OpenAI: all models, sorted by id, capabilities `null`.
- OpenRouter: public list, works without a saved key; only models with `image` input modality;
  `supportsPdf` true when `file` is an input modality.

Errors: `409 USER_KEY_MISSING` (Anthropic/OpenAI without key), `422`, `502`.

### `POST /v1/settings/ai/test`

Body `{ provider, model, apiKey? }`. Without `apiKey` the saved key is used (`409` if none). Sends a
minimal prompt (`maxOutputTokens: 16`, no retries) and records an `llm_usage` row with
`operation=key_test`, `key_source=user`.

`200 { ok: true }` or `200 { ok: false, error: { code: "USER_KEY_INVALID" | "USER_KEY_QUOTA" | "LLM_UNAVAILABLE", message } }`.
Provider failures are reported in the body, not as HTTP errors.

---

## Usage

### `GET /v1/usage`

Query: `from` (default: first day of the current month, `Europe/Rome`), `to` (inclusive; default now),
`groupBy` = `day` (default) | `model`.

`200` `UsageSummary`:

```ts
{
  from: string; to: string;        // to is the normalized exclusive bound
  totals: Totals;
  series: ({ key: string } & Totals)[];   // key = YYYY-MM-DD (Europe/Rome) or "provider/model"
  byModel: ({ provider: string; model: string } & Totals)[];
}
type Totals = { calls, inputTokens, outputTokens, costUsd, unpricedCalls };
```

Cost is `llm_usage.cost_usd` when stored, else computed from the current `model_prices` row; calls with
neither are counted in `unpricedCalls` and excluded from `costUsd`.

### `GET /v1/usage/calls`

Paginated. Each item: `{ id, createdAt, operation, provider, model, keySource, inputTokens, outputTokens,
totalTokens, costUsd, latencyMs, success, errorCode, receiptId, merchantName }`. `operation` is one of
`extract`, `reextract`, `key_test`, `chat`, `statement`, `categorize`. `merchantName` comes from the
current extraction of the linked receipt.

---

## Stats

Only receipts with `status=extracted` and their **current** extraction are counted. The receipt date is
`coalesce(purchased_at, created_at)`. Formulas are documented in the
[project README](../README.md#-server-side-metrics).

### `GET /v1/stats`

Query: `from`, `to` (both optional), `granularity` = `month` (default) | `year`.

`200`:

```ts
{
  from: string | null;
  to: string | null; // to = exclusive bound
  granularity: "month" | "year";
  totals: {
    (total, nReceipts, average);
  }
  byCategory: {
    (category, total, nReceipts);
  }
  []; // unknown categories folded into "altro"
  byPeriod: {
    (period, total, nReceipts);
  }
  []; // "YYYY-MM" or "YYYY", Europe/Rome
  topMerchants: {
    (merchantName, total, nReceipts);
  }
  []; // top 10, harmonized names
  bySource: {
    (source, total, nReceipts);
  }
  [];
}
```

Amounts rounded to 2 decimals. The values are computed live from `receipts_raw` + `extractions`;
`stats_monthly` is not read by this endpoint.

### `GET /v1/stats/dataset`

Query: `from`, `to`, `cursor` (<= 300 chars), `limit` 1-1000, default 500 (receipts per page).

`200`:

```ts
{
  from, to,
  truncated: boolean;            // true when nextCursor != null
  nextCursor: string | null;     // pages go from most recent to oldest
  receipts: { id, date, merchantName, merchantOriginal, total, category, avoidability, source }[];
  items: { id, receiptId, description, quantity, unitPrice, amount, category, normalizedName,
           brand, size, sizeUnit, avoidability }[];   // all items of the receipts in this page
}
```

`merchantName` is the harmonized name, `merchantOriginal` the extracted one. Item `category` falls back
to the receipt category.

---

## Chat

### `POST /v1/chat`

Rate-limit bucket `chat` (10 requests/minute). Body:

```json
{ "messages": [{ "role": "user", "content": "Quanto ho speso al supermercato a ottobre?" }] }
```

1-20 messages, each 1-2000 chars after trim; the last one must be from `user`. The server does not store
the conversation.

`200 { answer: string, grounded: boolean, charts: { type: "bar"|"line"|"pie", title, points: { label, value }[] }[] }`
(at most 3 charts). Errors: `409 USER_KEY_MISSING`, `422 USER_KEY_INVALID|USER_KEY_QUOTA`,
`429 PLATFORM_QUOTA_EXCEEDED`, `502 PROVIDER_UNAVAILABLE`, `503`. Details in [chat](./chat.md).

---

## Bank accounts and reconciliation

Details of parsing and matching are in [bank reconciliation](./reconciliation.md).

### `GET /v1/bank-accounts`

`200 { items: { id, name, kind, transactionCount, firstDate, lastDate, createdAt }[] }`.

### `POST /v1/bank-accounts`

Body `{ name: string 1-60, kind: "bank" | "credit_card" | "wallet" }`. `201` `BankAccount`.
`409 DUPLICATE` with `duplicateOf` if the user already has an account with that name.

### `DELETE /v1/bank-accounts/{id}`

Deletes the account and (cascade) its movements. `204` or `404`.

### `POST /v1/bank-accounts/{id}/import`

Body `{ fileName: string 1-255, data: base64 string <= 4,000,000 chars }`. Formats: CSV, Markdown table,
Excel (xlsx/xls/ods) or PDF. PDFs are read by the configured LLM (operation `statement`, counts toward the
platform quota). Movements already present on the account are skipped.

`200`:

```ts
{
  imported: number;
  duplicates: number;   // already present from a previous import
  skipped: number;      // rows without readable date/amount, or rejected/cancelled
  inverted: boolean;    // positive amounts read as expenses (credit card exports)
  columns: { date: string; amount: string; description: string[] } | null; // null for PDF
}
```

After inserting, if any new movement is an expense, categorization runs best-effort (its failure does not
fail the import). Errors: `400` (empty or unparseable file), `404`, `409`/`415`/`422`/`429`/`502` from the LLM
path for PDFs.

### `POST /v1/bank-accounts/categorize`

Classifies category and merchant of up to 450 uncategorized expense descriptions (batches of 150 per LLM
call, operation `categorize`). `200 { categorized: number, remaining: boolean }`; repeat while `remaining`
is true.

### `GET /v1/reconciliation`

Query: `from`, `to` as `YYYY-MM-DD`, both inclusive. Defaults: `to` = today (`Europe/Rome`),
`from` = `to` minus 90 days. `from > to` is a `400`.

`200`:

```ts
{
  from, to,
  totals: { receipts, uncovered, spending, covered, transfers, duplicates, settlements, income },
  transactions: {
    id, accountId, accountName, date, amount, description,
    category, counterparty, avoidability,
    kind: "expense" | "covered" | "transfer" | "duplicate" | "settlement" | "income",
    relatedId, receiptId, merchantName
  }[];
}
```

`spending = receipts + uncovered`. Amounts in euros, 2 decimals; `amount` is signed (negative = outflow).

---

## Non-contract routes

### `GET|POST|PUT /api/inngest`

The Inngest serve handler. Authenticated by the Inngest request signature (`INNGEST_SIGNING_KEY`).
Returns `503 SERVICE_UNAVAILABLE` when neither a signing key nor dev mode is configured.

### `GET /cron/recompute-stats`

Requires `Authorization: Bearer <CRON_SECRET>` (compared in constant time on SHA-256 digests);
`503` if `CRON_SECRET` is not set, `401` if wrong. Runs maintenance cleanup, then recomputes stats for every
user. `200`:

```json
{
  "ok": true,
  "users": 12,
  "failed": 0,
  "cleanup": { "failedProcessing": 0, "deletedUploads": 0, "purgedRateLimits": 0 }
}
```

`ok` is false if any user failed or the cleanup threw (`cleanup` is then `null`).

---

## Enumerations

| Name            | Values                                                                                                                                          |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Category        | `alimentari`, `ristorazione`, `trasporti`, `carburante`, `salute`, `casa`, `abbigliamento`, `tecnologia`, `svago`, `servizi`, `igiene`, `altro` |
| PaymentMethod   | `contanti`, `carta`, `bancomat`, `altro`, `sconosciuto`                                                                                         |
| Avoidability    | `essenziale`, `utile`, `superfluo`                                                                                                              |
| SizeUnit        | `g`, `kg`, `ml`, `cl`, `l`, `pz`                                                                                                                |
| ReceiptSource   | `camera`, `file`, `manual`                                                                                                                      |
| ReceiptStatus   | `pending_upload`, `uploaded`, `processing`, `extracted`, `failed`                                                                               |
| Provider        | `anthropic`, `openai`, `openrouter`                                                                                                             |
| AiMode          | `platform`, `byok`                                                                                                                              |
| BankAccountKind | `bank`, `credit_card`, `wallet`                                                                                                                 |
| MimeType        | `image/jpeg`, `image/png`, `image/webp`, `application/pdf`                                                                                      |
