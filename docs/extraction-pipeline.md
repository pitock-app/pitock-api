# Extraction pipeline

This page follows a receipt from upload to stored extraction, and documents the AI router, BYOK,
fallback, time budget and usage/cost tracking. The overview diagram and the metric formulas are in the
[project README](../README.md#-extraction-pipeline).

## End-to-end flow

```mermaid
sequenceDiagram
    participant W as Client
    participant A as pitock-api
    participant S as Supabase Storage
    participant I as Inngest
    participant L as LLM provider
    W->>A: POST /v1/receipts/upload-url {sha256, mimeType, sizeBytes}
    A->>A: insert receipts_raw (pending_upload)
    A-->>W: signed upload URL (120 s)
    W->>S: upload bytes
    W->>A: POST /v1/receipts/{id}/complete
    A->>S: stat + read first 16 bytes
    A->>A: status = uploaded
    A->>I: event receipt/uploaded {receiptId, userId}
    I->>A: POST /api/inngest (extract-receipt)
    A->>A: claim: uploaded -> processing
    A->>A: AI router: provider, model, key
    A->>S: download file
    A->>A: split tall image into tiles
    A->>L: generateText + structured output (retry once on invalid output)
    A->>A: post-process
    A->>A: tx: extraction + items + llm_usage, status = extracted
    A->>I: event stats/recompute {userId}
```

## Events and Inngest functions

Defined in `src/ports/queue.port.ts` and `src/infra/queue/inngest.functions.ts`. Payloads contain ids only,
never file contents or keys.

| Event              | Payload                                                    | Sent by                                                                                 |
| ------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `receipt/uploaded` | `{ receiptId, userId, reextract?: { provider?, model? } }` | `complete`, `reextract`                                                                 |
| `stats/recompute`  | `{ userId }`                                               | successful extraction, manual entry, corrections, entry edits/deletes, receipt deletion |

| Function          | Settings                                                   | Notes                                                                                                                              |
| ----------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `extract-receipt` | `retries: 0`; concurrency key `event.data.userId`, limit 1 | The job records its own failures, so Inngest retries are disabled. One job per user at a time, so the quota check cannot be raced. |
| `recompute-stats` | debounce 10 s per user; concurrency 1 per user             | A burst of events for the same user collapses into one recompute.                                                                  |

Both payloads are re-validated with Zod (`src/jobs/*.job.ts`); an invalid payload returns `skipped`.

## The `extract-receipt` job

Implemented by `createExtractionService().process` (`src/modules/extraction/extraction.service.ts`).

1. **Load and claim.** Skip if the receipt has no file. Atomically update `status` from `uploaded` to
   `processing` (`UPDATE ... WHERE status IN ('uploaded')`). If no row is updated (duplicate or replayed
   event), the job returns `skipped`.
2. **Time budget.** One `AbortSignal` shared by every model call of this extraction (retry and fallback
   included). Budget = `min(240 s, function deadline - 15 s)`, minimum 1 s, where the deadline comes from
   `getDeadline()` of `@vercel/functions`. Outside Vercel it is 240 s.
3. **Resolve AI config** with the [AI router](#ai-router).
4. **Download** the file from Storage (failure -> `FILE_UNAVAILABLE`).
5. **Tile** tall images (see [Tiling](#tiling)).
6. **Call the model** (see [Model call and retry](#model-call-and-retry)), with BYOK fallback if configured.
7. **Post-process** the output. `is_receipt = false` -> `failed` with `NOT_A_RECEIPT`.
8. **Save** in one transaction: mark the previous extraction non-current, insert the new extraction
   (`method=llm`, provider, model, key source, `PROMPT_VERSION`, raw output, confidence), its items, all
   `llm_usage` rows of this run (the successful one linked to the extraction) and set the receipt to
   `extracted`.
9. Send `stats/recompute`.

On a handled failure, the recorded `llm_usage` rows are inserted and the receipt becomes `failed` with an
error code. On an unexpected error (database, network) the receipt is set to `failed` with `INTERNAL` and the
error is re-thrown, so the receipt never stays in `processing` because of the job itself. A receipt left in
`processing` by a killed function is failed with `TIMEOUT` by the daily cron after 10 minutes.

### Failure codes

Stored in `receipts_raw.error_code` (`extraction-errors.ts`):

| Code                      | Cause                                                                               |
| ------------------------- | ----------------------------------------------------------------------------------- |
| `NOT_A_RECEIPT`           | Model returned `is_receipt = false`                                                 |
| `INVALID_OUTPUT`          | Output failed schema validation on both attempts                                    |
| `UNSUPPORTED_FILE_TYPE`   | Provider/model rejected the file (e.g. PDF not supported)                           |
| `USER_KEY_MISSING`        | BYOK required but no key saved for the provider                                     |
| `USER_KEY_INVALID`        | User key rejected (401/403) or not decryptable                                      |
| `USER_KEY_QUOTA`          | User key out of credit/quota (402/429, or Anthropic 400 "credit balance")           |
| `PLATFORM_QUOTA_EXCEEDED` | Monthly platform quota used                                                         |
| `AI_NOT_CONFIGURED`       | `DEFAULT_MODEL`/`PLATFORM_API_KEY` missing, cipher missing, or BYOK without a model |
| `LLM_UNAVAILABLE`         | Any other provider/network error; auth/quota errors on the platform key             |
| `TIMEOUT`                 | Time budget exhausted, or stuck in `processing` (cron)                              |
| `FILE_UNAVAILABLE`        | File could not be downloaded from Storage                                           |
| `INTERNAL`                | Unexpected error                                                                    |

## AI router

`src/modules/ai/ai-router.ts`. `resolveAiConfig(userId, override?)` returns
`{ primary: { provider, model, apiKey, keySource }, fallbackToPlatform }`.

```mermaid
flowchart TD
    A[settings + override] --> B{provider = override.provider<br/>or saved provider if byok<br/>or DEFAULT_PROVIDER}
    B --> C{mode != byok AND<br/>provider == DEFAULT_PROVIDER?}
    C -- yes --> P[platform config]
    C -- no --> D[model = override.model<br/>or saved model if same provider]
    D --> E{user key and model?}
    E -- yes --> U[user config, keySource = user]
    E -- no --> F{fallback_to_platform?}
    F -- yes --> P
    F -- no --> X[fail: USER_KEY_MISSING<br/>or AI_NOT_CONFIGURED]
    P --> Q{platform calls this month<br/>< PLATFORM_MONTHLY_RECEIPT_LIMIT?}
    Q -- yes --> OK[DEFAULT_PROVIDER, DEFAULT_MODEL,<br/>PLATFORM_API_KEY]
    Q -- no --> QX[fail: PLATFORM_QUOTA_EXCEEDED]
```

Notes:

- The platform always uses `DEFAULT_PROVIDER` + `DEFAULT_MODEL`. A re-extract `model` override is honored
  only with the user's key; a `provider` override different from `DEFAULT_PROVIDER` switches to the user's
  key for that provider.
- No model id is hard-coded: it comes from `DEFAULT_MODEL` or from user settings.
- User keys are decrypted only in memory, with AAD `userId:provider`. A decryption failure yields
  `USER_KEY_INVALID`.

### Providers

`src/modules/ai/providers.ts` maps a provider to a Vercel AI SDK model:

| Provider     | Package                       | Factory                                                                               |
| ------------ | ----------------------------- | ------------------------------------------------------------------------------------- |
| `anthropic`  | `@ai-sdk/anthropic`           | `createAnthropic({ apiKey })(model)`                                                  |
| `openai`     | `@ai-sdk/openai`              | `createOpenAI({ apiKey })(model)`                                                     |
| `openrouter` | `@openrouter/ai-sdk-provider` | `createOpenRouter({ apiKey }).chat(model, { provider: { data_collection: "deny" } })` |

OpenRouter requests always set `provider.data_collection: "deny"`, so providers that retain data or train on it are excluded (platform and BYOK keys alike).

The platform model must accept images and PDFs.

### Platform quota

`countPlatformCallsSince` counts `llm_usage` rows with `key_source = 'platform'` and operation in
`extract`, `reextract`, `statement`, created since the first instant of the current month in
`Europe/Rome`. Failed calls and retries are rows too, so they count. Rows survive receipt deletion. The
same number is exposed as `platformQuota.used` in `GET /v1/me` and `GET /v1/settings/ai`. Chat and
categorization calls on the platform key are not counted.

### BYOK keys

- `PUT /v1/settings/ai/keys/{provider}` verifies the key against the provider without spending tokens,
  then encrypts and stores it (see [security](./security.md#byok-key-encryption)).
- `PUT /v1/settings/ai` with `mode=byok` requires a saved key and a model.
- Deleting the key in use reverts the user to `mode=platform`.

### BYOK fallback

If the primary call uses the user's key and fails with an `auth` or `quota` error:

- with `fallback_to_platform = true`, the same tiles are sent again with the platform config (quota
  checked again); both attempts are recorded in `llm_usage`;
- otherwise the receipt fails with `USER_KEY_INVALID` or `USER_KEY_QUOTA`.

Other errors (timeout, unavailable, unsupported file) do not trigger the fallback.
Chat, statement PDF reading and categorization use only the primary config, without fallback.

## Tiling

`src/modules/extraction/tiles.ts`. PDFs and normal images are sent unchanged. For images:

1. Apply EXIF rotation and resize to at most 1200 px wide (no enlargement).
2. If `height / width <= 2`, send the original file.
3. Otherwise cut vertical tiles of height `width * 1.4` with 12% overlap; if that gives more than 10
   tiles, the tile height grows by 15% until it fits in 10.
4. Each tile is re-encoded as JPEG quality 85.

If the image cannot be decoded, the original file is sent. Multiple tiles use the `tiledPrompt(n)`
prompt, which tells the model that rows repeated across adjacent tiles must be reported once.

## Model call and retry

`src/infra/llm/ai-sdk.adapter.ts`, `generateStructured`:

- `generateText` with `Output.object({ schema })` (Zod `ReceiptExtraction`), system `instructions`
  (`EXTRACTION_INSTRUCTIONS`), one user message with the prompt text and the file(s) as `file` parts
  (PDFs get `filename: "documento.pdf"`), SDK `maxRetries: 1`, the shared abort signal.
- The service re-validates the output with Zod. Up to `MAX_ATTEMPTS = 2` attempts: an output that fails
  validation (or an `invalid_output` error) is retried once; any other error stops immediately.

Provider errors are classified into `LlmError` kinds without exposing the key, request or response:

| Kind               | Condition                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| `timeout`          | `AbortError` / `TimeoutError`                                                                          |
| `invalid_output`   | `NoObjectGeneratedError`, `NoOutputGeneratedError`, `TypeValidationError`, `JSONParseError`            |
| `unsupported_file` | `UnsupportedFunctionalityError`, or HTTP 400/413/415/422 whose body mentions pdf/file/image/media type |
| `auth`             | `LoadAPIKeyError`, HTTP 401/403                                                                        |
| `quota`            | HTTP 402/429, or HTTP 400 with "credit balance"                                                        |
| `unavailable`      | everything else                                                                                        |

A redacted warning line (status and first 500 chars of the provider body) is logged for diagnosis.

### Prompt and schema

`src/modules/extraction/prompts.ts` holds the instructions (Italian) and `PROMPT_VERSION` (currently
`v12`), stored on each extraction. The prompt tells the model, among other things, to omit tax codes,
personal names and card numbers; to treat invoices and bills as receipts; to fold per-item discounts into
the item amount; to report VAT-inclusive line amounts; and to report receipt-level discounts as negative `Sconto` lines; and to exclude other total-breakdown lines.

`src/modules/extraction/extraction.schema.ts` defines `ReceiptExtraction`: `is_receipt`, merchant fields,
`purchased_at` (ISO, no offset = `Europe/Rome`), `currency`, `total`, `tax_total`, `payment_method`,
`category`, optional `avoidability`, `items[]` (description, quantity, unit price, amount, VAT rate, category,
normalized name, brand, size, size unit, avoidability), `confidence` (0-1) and `notes` (empty string when
none). Fields added after the first prompt versions are optional so older models do not fail.

## Post-processing

`src/modules/extraction/postprocess.ts`:

1. Lines whose description starts with a breakdown keyword (IVA/VAT, accise, imponibile, subtotale, totale,
   sconto, abbuono) are dropped, except discount lines (`sconto`/`abbuono` with a negative amount) that are
   needed to reconcile the sum: with product sum `S'` and `|S' - T| > 0.05` but `|S' + D - T| <= 0.05`
   (`D` = sum of the discounts), they are kept as negative items (no category, name, brand or avoidability),
   so lines sum to the paid total. Clients already exclude negative items from product statistics.
2. **Sum check.** With line amounts summing to `S` and total `T`:
   - `|S - T| <= 0.05`: fine;
   - else if `tax_total` is set and `|S + tax - T| <= 0.05` (net lines on an invoice): every line amount and
     unit price is multiplied by `T / S`, spreading VAT proportionally;
   - else `confidence = min(confidence, 0.5)` and a note explains the mismatch.
3. **Currency.** For `USD`, `GBP`, `CHF` amounts are converted to EUR with fixed indicative rates defined in
   `EUR_RATES` and a note records the original amount and rate; currency becomes `EUR`. Other currencies are
   stored as-is.
4. `purchased_at` is parsed in `Europe/Rome` (unreadable -> null); amounts rounded to 2 decimals, quantity
   and size to 3; empty strings become null; `size`/`size_unit` are dropped unless `size > 0`.

## Re-extraction and corrections

- `POST /v1/receipts/{id}/reextract` sends `receipt/uploaded` with `reextract` (operation `reextract` in
  `llm_usage`). The new extraction becomes current; older ones remain in
  `GET /v1/receipts/{id}/extractions`.
- `PATCH /v1/extractions/{id}` and the `/v1/entries` endpoints edit the current extraction in place and set
  `edited_by_user`. See the [API reference](./api.md#corrections).
- Manual receipts never call the LLM.

## Usage and cost tracking

Every LLM call writes one `llm_usage` row: operation, provider, model, key source, input/output/total
tokens, cost, latency, success flag and error code.

| Operation    | Written by                              | When                         |
| ------------ | --------------------------------------- | ---------------------------- |
| `extract`    | extraction job                          | in the save/fail transaction |
| `reextract`  | extraction job (re-extract event)       | same                         |
| `key_test`   | `POST /v1/settings/ai/test`             | after the ping               |
| `chat`       | `POST /v1/chat` (one row per model run) | best-effort                  |
| `statement`  | PDF statement import                    | best-effort                  |
| `categorize` | bank categorization (one row per batch) | best-effort                  |

"Best-effort" (`recordLlmCall` in `src/modules/ai/llm-call.ts`) means a database error while logging is
written to stderr and does not fail the user's request.

**Cost.** `costUsd(price, in, out) = (in * input_per_mtok + out * output_per_mtok) / 1e6`, rounded to 6
decimals, using the `model_prices` row at call time. If the price or a token count is missing, `cost_usd` is
null. Usage reports fill missing costs with current prices where possible (see `GET /v1/usage` in the
[API reference](./api.md#usage)).

## Stats recompute

`recompute-stats` (and the daily cron for every user) calls `stats.recompute(userId)`:

1. In a transaction holding `pg_advisory_xact_lock(hashtext('stats:<userId>'))`, delete and rewrite the
   user's `stats_monthly` rows (month x category) from extracted receipts and current extractions.
2. Harmonize merchant names over the user's whole history and rewrite `merchant_names`, under the lock
   `merchants:<userId>`.

The harmonization algorithm is described in the [project README](../README.md#-server-side-metrics).

## Running it locally

See [development](./development.md#full-local-pipeline).
