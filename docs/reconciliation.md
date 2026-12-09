# Bank reconciliation

Users can register their accounts (bank, credit card, wallets such as Revolut or PayPal), import statement
exports and get a reconciled view where each expense is counted once: across accounts and against
receipts. Code: `src/modules/reconciliation/`. Endpoints are listed in the
[API reference](./api.md#bank-accounts-and-reconciliation).

## Account kinds

| Kind          | Meaning                                                                     |
| ------------- | --------------------------------------------------------------------------- |
| `bank`        | Current account                                                             |
| `credit_card` | Credit card settled by a single monthly debit on another account            |
| `wallet`      | Top-up accounts and payment apps (Revolut, PayPal, Satispay, prepaid cards) |

Only `credit_card` is treated specially by settlement matching and sign inversion.

## Statement import

`POST /v1/bank-accounts/{id}/import` receives `{ fileName, data }` with the file in base64 (at most
4,000,000 base64 characters, about 3 MB, to stay below the Vercel request body limit).

### Format detection (`statement.ts#detectFormat`)

By content signature first, then by extension:

| Detected      | Rule                                                            | Reader                                            |
| ------------- | --------------------------------------------------------------- | ------------------------------------------------- |
| `pdf`         | starts with `%PDF`, or name ends in `.pdf`                      | LLM (below)                                       |
| `spreadsheet` | ZIP signature (xlsx), OLE signature (xls), or `.xlsx/.xls/.ods` | SheetJS: the sheet with the most non-empty rows   |
| `text`        | anything else                                                   | Markdown table if at least 2 table rows, else CSV |

Text is decoded as UTF-8, falling back to Windows-1252.

### Column detection (`statement.ts#readRecords`)

1. The header row is the first row (within the first 30) that looks like a header with a date column, so
   bank preambles (holder, IBAN, ...) are skipped.
2. **Date**: a header matching `data|date|giorno|day`, preferring one that is not a value date
   (`valuta|value`); otherwise the column where at least 80% of the non-empty values parse as dates.
3. **Amount**: a header like `importo|amount|netto|lordo|valore|totale` that is not a fee, balance or
   currency column; otherwise a pair of debit/credit columns (`addebiti`/`accrediti`, `dare`/`avere`, ...),
   computed as `credit - |debit|`; otherwise the column where 80% of values parse as amounts.
4. **Status**: a column named `stato|state|status`; rows whose status looks rejected/cancelled/reverted are
   skipped.
5. **Description**: every header matching description-like names, joined with `·`; otherwise the longest
   text column. Truncated to 500 characters.

Rows with no readable date, no amount, or amount 0 are counted as `skipped`. The response reports the
column headers used in `columns`.

### PDF statements (`statement-pdf.ts`)

PDF layouts are too varied for rules, so the configured model reads them: `generateStructured` with
`STATEMENT_INSTRUCTIONS` and the schema `{ transactions: [{ date, amount, description }] }`, signed amounts
(negative = outflow), 120 s timeout. The call goes through the [AI router](./extraction-pipeline.md#ai-router)
(primary config only, no fallback) and is logged in `llm_usage` with `operation = statement`. On the
platform key it **counts toward the monthly quota** like a receipt. A PDF with no movements is a `400`.

### Sign inversion

For non-PDF imports into a `credit_card` account, if more than half of the rows are positive, all signs are
inverted (`inverted: true` in the response): card exports often list purchases as positive amounts.

### Incremental de-duplication (`dedupe.ts#freshRows`)

Overlapping exports can be imported repeatedly. Existing movements of the account in the file's date range
(widened by 3 days) are loaded, and each existing movement "covers" at most one row of the file with the same
amount, in three passes of decreasing strictness:

1. same date and same normalized description;
2. same date (identical rows on the same day count by number);
3. date within 3 days and similar description (shared significant keyword).

Only uncovered rows are inserted (`imported`); covered ones are reported as `duplicates`. Two identical rows
in the same file stay two movements.

### Automatic categorization

If any inserted movement is an outflow, categorization runs right after the import. It is best-effort: if
no model is configured or the provider fails, the import still succeeds and the user can call
`POST /v1/bank-accounts/categorize` later.

## Categorization (`categorize.ts`)

- Collects up to 450 distinct uncategorized outflow descriptions of the user.
- Sends them in batches of 150 numbered lines; the model returns `{ index, category, merchant }` for each
  (category from the [receipt categories](./api.md#enumerations), `merchant` a clean name or null).
- Writes `category` and `counterparty` (trimmed to 120 chars) for every movement with that description.
  Descriptions the model did not answer get `altro`, so they are not retried forever.
- One `llm_usage` row per batch, `operation = categorize`. Not counted in the platform quota.
- Response `{ categorized, remaining }`; `remaining` is true when the 450 limit was hit.

## Reconciliation (`reconcile.ts`)

`GET /v1/reconciliation?from&to` loads all accounts, the movements from `from - 70 days` to `to + 7 days`
and receipts from `from - 7 days` to `to + 7 days` (margins so that card settlements and transfer halves
outside the period can still be matched), then runs the pure function `reconcile()`. It works in cents on
`YYYY-MM-DD` dates and classifies every movement:

| Kind         | Meaning                                                              |
| ------------ | -------------------------------------------------------------------- |
| `transfer`   | Money moved between the user's own accounts (or a top-up/withdrawal) |
| `duplicate`  | The same expense also recorded on another account                    |
| `settlement` | The monthly debit that pays off a credit card                        |
| `covered`    | Expense already counted by a receipt                                 |
| `expense`    | Expense without a receipt                                            |
| `income`     | Any remaining inflow                                                 |

Steps, in order (a movement classified in one step is not considered again):

1. **Transfers.** An outflow and an inflow of the opposite amount on two different accounts. First pass:
   pairs with a hint (one description mentions the other account's name, or contains words such as
   top-up, ricarica, bonifico, giroconto, transfer, ...) within 4 days; second pass: pairs without a hint
   within 2 days. The closest match wins; both halves get `transfer` with each other's id in `relatedId`.
2. **Duplicates.** An outflow that mentions another account by name (e.g. `PAYPAL *AMAZON` on the bank)
   while that account has an outflow of the same amount within 5 days. The mentioning row is the
   `duplicate`; the other row (which has the merchant) stays and is referenced in `relatedId`.
3. **Card settlements.** For an outflow on a non-card account, look for a run of consecutive movements on a
   `credit_card` account, dated within 62 days before it, whose sum equals the outflow. Runs start where the
   previous settlement of that card ended; starting elsewhere requires a hint (card name or phrases such as
   "estratto conto", "carta di credito", "nexi", "amex"). The outflow becomes `settlement`; the card's
   movements stay expenses.
4. **Unpaired movements.** Remaining outflows whose description looks like a card settlement become
   `settlement`; those that look like top-ups, savings transfers or cash withdrawals, or mention a wallet
   (Revolut, Satispay, ...) or a `wallet` account, become `transfer`, even if the other side was not imported.
5. **Receipts.** Remaining outflows are matched to an unused receipt with the same total, dated from 5 days
   before to 2 days after the receipt (bank posting delay). The closest wins: `covered`, with `receiptId`.
   Otherwise `expense`.
6. Everything else is `income`.

### Totals

Only movements dated within `[from, to]` are returned and summed; for transfers only the outflow side is
summed.

| Total                                                         | Definition                                |
| ------------------------------------------------------------- | ----------------------------------------- |
| `receipts`                                                    | Sum of receipt totals dated in the period |
| `uncovered`                                                   | Sum of `expense` movements                |
| `spending`                                                    | `receipts + uncovered`                    |
| `covered`, `transfers`, `duplicates`, `settlements`, `income` | Absolute sums of each kind                |

Receipts are taken from extracted receipts whose current extraction has a non-null total; their date is
the purchase date (or upload date) in `Europe/Rome`, and `merchantName` in the response is the receipt's
brand, falling back to its merchant name.

## User edits on movements

Bank movements share the "entry" endpoints with receipts (`target = bank`):

- `PUT /v1/avoidability` sets `avoidability`;
- `PATCH /v1/entries/bank/{id}` sets `category` and/or `counterparty` (`merchantName`);
- `DELETE /v1/entries/bank/{id}` deletes the movement.
