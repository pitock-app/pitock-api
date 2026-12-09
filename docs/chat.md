# Chat assistant

`POST /v1/chat` answers natural-language questions about the user's spending, using the user's AI
configuration and a small set of read-only tools over their receipts. Code: `src/modules/chat/`.

## Request handling

1. **AI config.** `resolveAiConfig(userId)` from the [AI router](./extraction-pipeline.md#ai-router),
   primary config only (no BYOK fallback). Router failures are mapped to HTTP errors by
   `llmErrorToAppError` (`src/modules/ai/llm-call.ts`):
   `USER_KEY_MISSING` (409), `USER_KEY_INVALID` (422), `PLATFORM_QUOTA_EXCEEDED` (429),
   anything else (for example `AI_NOT_CONFIGURED`) -> `503 SERVICE_UNAVAILABLE`. On the platform key the
   monthly quota is checked, but chat calls are not counted toward it.
2. **Model run.** `LlmPort.chat` -> `generateText` with tools, `stopWhen: stepCountIs(6)` (at most 6 model
   steps), SDK `maxRetries: 1`, 45 s timeout. System instructions (Italian) include today's date in
   `Europe/Rome` and require that every number in the answer comes from a tool result.
3. **Grounding check** (below). If it fails, or the model returned no text, the model is run **once more**
   with the previous answer and a corrective user message.
4. **Response.** If the final answer passes the check it is returned with `grounded: true`; otherwise the
   answer is replaced by a fixed fallback sentence and `grounded: false`.

Each model run writes one `llm_usage` row with `operation = chat` (best-effort). So a question costs at
most 2 runs x 6 steps = 12 model calls, which is why the `chat` rate-limit bucket is 10 requests/minute.

Provider errors map to `422 USER_KEY_INVALID` / `422 USER_KEY_QUOTA` (user key only),
`415 UNSUPPORTED_FILE_TYPE`, or `502 PROVIDER_UNAVAILABLE`.

## Tools

Defined in `chat.tools.ts`. `userId` is closed over by the tool factory: the model cannot choose it.
Arguments are re-validated with Zod; invalid arguments return an error object to the model instead of
throwing. Every call (input and output) is recorded for the grounding check.

All tools take a period `from`/`to` as `YYYY-MM-DD`, both inclusive (`Europe/Rome`).

| Tool            | Extra arguments                                                                                                                                                                                                                       | Returns                                                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_products` | `category?`                                                                                                                                                                                                                           | Product names bought in the period with counts and spending, most frequent first                                                                                                 |
| `spending`      | `groupBy` (`none`, `category`, `month`, `merchant`, `product`), `category?`, `merchant?` (substring), `avoidability?`, `products?` (exact names from `list_products`, max 200), `chart` (`none`, `bar`, `line`, `pie`), `chartTitle?` | `rows` with `share` percentages, `sumOfRows` when more than one row, `truncated` when the row limit (50) was hit, and `level` (`righe` for product-level sums, else `scontrini`) |
| `find_receipts` | `merchant?`, `category?`                                                                                                                                                                                                              | Receipts in the period (date, merchant, total), newest first, at most 20                                                                                                         |

Data comes from `StatsRepo` (`breakdown`, `productNames`, `receiptList`) and covers extracted receipts with
their current extraction. Bank movements are not queried by the chat tools.

### Charts

When `spending` is called with `chart != none`, `groupBy != none` and at least two rows, a chart
`{ type, title, points: [{ label, value }] }` is collected with the values computed by the database.
Duplicate charts are removed and the last 3 are returned.

## Grounding check

`grounding.ts#ungroundedNumbers(text, sources)` extracts every number from the answer and accepts it if:

- it is an integer <= 10 (small counts written in prose), or
- some number in the sources equals it after rounding to 0, 1 or 2 decimals.

Sources are the JSON of all tool calls (arguments and results), today's date and the user's messages.
Numbers are read in both Italian and English notation (`1.234,5`, `12.50`); a token with a single
separator may have two readings and is accepted if either matches.

## Limits

| Limit                        | Value       | Where             |
| ---------------------------- | ----------- | ----------------- |
| Messages per request         | 1-20        | `chat.schemas.ts` |
| Characters per message       | 1-2000      | `chat.schemas.ts` |
| Model steps per run          | 6           | `chat.service.ts` |
| Runs per request             | 2 (1 retry) | `chat.service.ts` |
| Timeout per run              | 45 s        | `chat.service.ts` |
| Charts returned              | 3           | `chat.service.ts` |
| Requests per user per minute | 10          | `src/app.ts`      |

The conversation is not stored on the server; the client sends the history each time.
