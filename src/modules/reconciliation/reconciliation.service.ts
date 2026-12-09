import { isUniqueViolation } from "../../infra/db/errors.js";
import type { Clock } from "../../ports/clock.port.js";
import { DEFAULT_TIME_ZONE } from "../../shared/dates.js";
import { AppError, notFound } from "../../shared/errors.js";
import type { z } from "zod";
import type { LlmFile, LlmPort } from "../../ports/llm.port.js";
import { LlmError } from "../../ports/llm.port.js";
import type { AiRouter } from "../ai/ai-router.js";
import { llmErrorToAppError, recordLlmCall } from "../ai/llm-call.js";
import { asAvoidability } from "../receipts/receipts.mappers.js";
import { asCategory } from "../stats/stats.service.js";
import type { UsageRepo } from "../usage/usage.repo.js";
import {
  CsvFormatError,
  decodeText,
  detectFormat,
  readRecords,
  spreadsheetRecords,
  textRecords,
  type CsvImport,
} from "./statement.js";
import {
  CATEGORIZE_BATCH,
  CATEGORIZE_INSTRUCTIONS,
  CategorizeOutput,
  categorizePrompt,
} from "./categorize.js";
import { DATE_TOLERANCE_DAYS, freshRows } from "./dedupe.js";
import { STATEMENT_INSTRUCTIONS, StatementOutput, toTransactions } from "./statement-pdf.js";
import { reconcile, type AccountKind, type RecKind } from "./reconcile.js";
import type { ReconciliationRepo } from "./reconciliation.repo.js";
import type { ReconciliationQuery } from "./reconciliation.schemas.js";

export interface ReconciliationDeps {
  repo: ReconciliationRepo;
  clock: Clock;
  router: AiRouter;
  llm: LlmPort;
  usage: UsageRepo;
}

/** Un PDF di molte pagine richiede più di una risposta breve; resta sotto il limite di Vercel. */
const LLM_TIMEOUT_MS = 120_000;
/** Descrizioni classificate per richiesta: le altre alla prossima. */
const CATEGORIZE_MAX = 450;

const DEFAULT_DAYS = 90;
/**
 * Movimenti letti oltre i bordi del periodo: il saldo di una carta arriva fino a 62 giorni dopo
 * le sue spese, l'altra metà di un giroconto qualche giorno prima o dopo.
 */
const MARGIN_BEFORE_DAYS = 70;
const MARGIN_AFTER_DAYS = 7;

const today = (now: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "short" }).format(now);
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const cents = (euros: number) => Math.round(euros * 100);
const euros = (c: number) => c / 100;

export function createReconciliationService(d: ReconciliationDeps) {
  const requireAccount = async (userId: string, id: string) => {
    const account = await d.repo.findAccount(userId, id);
    if (!account) throw notFound("Conto");
    return account;
  };

  /** Movimenti di un PDF letti dal modello dell'utente (o della piattaforma), con il costo registrato. */
  /**
   * Una chiamata al modello dell'utente (o della piattaforma) con output strutturato,
   * registrata in `llm_usage`. Gli errori diventano errori HTTP pubblici.
   */
  const structured = async <T>(
    userId: string,
    operation: "statement" | "categorize",
    schema: z.ZodType<T>,
    req: { instructions: string; prompt: string; files: LlmFile[] },
  ): Promise<T> => {
    let config;
    try {
      // shortcut: niente fallback sulla piattaforma se la chiave utente fallisce, come la chat.
      config = (await d.router.resolveAiConfig(userId)).primary;
    } catch (err) {
      throw llmErrorToAppError(err, null);
    }
    const started = d.clock.now();
    let res;
    try {
      res = await d.llm.generateStructured({
        provider: config.provider,
        model: config.model,
        apiKey: config.apiKey,
        ...req,
        schema,
        abortSignal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      });
    } catch (err) {
      const llmErr = err instanceof LlmError ? err : null;
      await recordLlmCall(d, userId, {
        operation,
        config,
        started,
        usage: llmErr?.usage ?? null,
        errorCode: llmErr?.kind ?? "internal",
      });
      throw llmErrorToAppError(err, config.keySource);
    }
    const parsed = schema.safeParse(res.output);
    await recordLlmCall(d, userId, {
      operation,
      config,
      started,
      usage: res.usage,
      errorCode: parsed.success ? null : "invalid_output",
    });
    if (!parsed.success)
      throw new AppError("PROVIDER_UNAVAILABLE", "Risposta del modello non valida");
    return parsed.data;
  };

  const readPdf = async (userId: string, bytes: Uint8Array) => {
    const output = await structured(userId, "statement", StatementOutput, {
      instructions: STATEMENT_INSTRUCTIONS,
      prompt: "Estrai i movimenti da questo estratto conto.",
      files: [{ bytes, mimeType: "application/pdf" }],
    });
    const result = toTransactions(output);
    if (result.transactions.length === 0)
      throw new CsvFormatError("Nessun movimento trovato nel PDF");
    return result;
  };

  /** Classifica categoria ed esercente delle uscite non ancora classificate dell'utente. */
  const categorize = async (userId: string) => {
    const descriptions = await d.repo.uncategorizedDescriptions(userId, CATEGORIZE_MAX);
    let categorized = 0;
    for (let i = 0; i < descriptions.length; i += CATEGORIZE_BATCH) {
      const batch = descriptions.slice(i, i + CATEGORIZE_BATCH);
      const output = await structured(userId, "categorize", CategorizeOutput, {
        instructions: CATEGORIZE_INSTRUCTIONS,
        prompt: categorizePrompt(batch),
        files: [],
      });
      const byIndex = new Map(output.items.map((it) => [it.index, it]));
      // Senza risposta per una descrizione: "altro", così non si riprova all'infinito.
      await d.repo.setCategories(
        userId,
        batch.map((description, index) => {
          const it = byIndex.get(index);
          return {
            description,
            category: it?.category ?? "altro",
            counterparty: it?.merchant?.trim().slice(0, 120) || null,
          };
        }),
      );
      categorized += batch.length;
    }
    return { categorized, remaining: descriptions.length === CATEGORIZE_MAX };
  };

  return {
    async listAccounts(userId: string) {
      const rows = await d.repo.listAccounts(userId);
      return { items: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) };
    },

    async createAccount(userId: string, input: { name: string; kind: AccountKind }) {
      try {
        const row = await d.repo.createAccount(userId, input.name, input.kind);
        return {
          id: row.id,
          name: row.name,
          kind: row.kind,
          transactionCount: 0,
          firstDate: null,
          lastDate: null,
          createdAt: row.createdAt.toISOString(),
        };
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const existing = await d.repo.findAccountByName(userId, input.name);
        throw new AppError("DUPLICATE", "Esiste già un conto con questo nome", {
          duplicateOf: existing?.id ?? "",
        });
      }
    },

    async deleteAccount(userId: string, id: string) {
      if (!(await d.repo.deleteAccount(userId, id))) throw notFound("Conto");
    },

    /**
     * Importa un estratto sul conto, in modo incrementale: si aggiungono solo i movimenti che il
     * conto non ha già (`freshRows`), così gli export sovrapposti allungano lo storico senza
     * doppioni; due righe identiche nello stesso file restano due movimenti.
     */
    async importStatement(userId: string, accountId: string, file: { name: string; data: string }) {
      const account = await requireAccount(userId, accountId);
      const bytes = new Uint8Array(Buffer.from(file.data, "base64"));
      if (bytes.length === 0) throw new AppError("VALIDATION_ERROR", "File vuoto");
      const format = detectFormat(file.name, bytes);
      let statement: Omit<CsvImport, "columns"> & { columns: CsvImport["columns"] | null };
      try {
        statement =
          format === "pdf"
            ? { ...(await readPdf(userId, bytes)), columns: null }
            : readRecords(
                format === "spreadsheet"
                  ? spreadsheetRecords(bytes)
                  : textRecords(decodeText(bytes)),
              );
      } catch (err) {
        if (err instanceof CsvFormatError) throw new AppError("VALIDATION_ERROR", err.message);
        throw err;
      }
      const txs = statement.transactions;
      // Gli estratti delle carte spesso scrivono le spese in positivo.
      const positives = txs.filter((t) => t.cents > 0).length;
      // Il modello mette già il segno giusto ai movimenti dei PDF.
      const inverted =
        format !== "pdf" && account.kind === "credit_card" && positives > txs.length - positives;
      const rows = txs.map((t) => ({ ...t, cents: inverted ? -t.cents : t.cents }));

      const dates = rows.map((r) => r.date).sort();
      // I movimenti già presenti possono avere date spostate di qualche giorno.
      const existing = await d.repo.accountTransactions(userId, accountId, {
        from: addDays(dates[0] ?? "", -DATE_TOLERANCE_DAYS),
        to: addDays(dates.at(-1) ?? "", DATE_TOLERANCE_DAYS),
      });
      const fresh = freshRows(
        rows,
        existing.map((e) => ({
          date: e.bookedOn,
          cents: cents(e.amount),
          description: e.description,
        })),
      );
      await d.repo.insertTransactions(
        userId,
        accountId,
        fresh.map((r) => ({
          bookedOn: r.date,
          amount: euros(r.cents),
          description: r.description,
        })),
      );
      // Best-effort: senza modello configurato o con il provider giù l'import resta valido;
      // le uscite si classificano poi con `POST /v1/bank-accounts/categorize`.
      if (fresh.some((r) => r.cents < 0)) await categorize(userId).catch(() => undefined);
      return {
        imported: fresh.length,
        duplicates: rows.length - fresh.length,
        skipped: statement.skipped,
        inverted,
        columns: statement.columns,
      };
    },

    categorize,

    async reconciliation(userId: string, q: ReconciliationQuery) {
      const to = q.to ?? today(d.clock.now());
      const from = q.from ?? addDays(to, -DEFAULT_DAYS);
      if (from > to) throw new AppError("VALIDATION_ERROR", "Campi non validi: from, to");

      const [accounts, txs, receipts] = await Promise.all([
        d.repo.listAccounts(userId),
        d.repo.transactions(userId, {
          from: addDays(from, -MARGIN_BEFORE_DAYS),
          to: addDays(to, MARGIN_AFTER_DAYS),
        }),
        d.repo.receipts(userId, {
          from: addDays(from, -MARGIN_AFTER_DAYS),
          to: addDays(to, MARGIN_AFTER_DAYS),
        }),
      ]);
      const results = reconcile(
        accounts,
        txs.map((t) => ({
          id: t.id,
          accountId: t.accountId,
          date: t.bookedOn,
          cents: cents(t.amount),
          description: t.description,
        })),
        receipts.map((r) => ({ id: r.id, date: r.date, cents: cents(r.total ?? 0) })),
      );

      const accountName = new Map(accounts.map((a) => [a.id, a.name]));
      const merchant = new Map(receipts.map((r) => [r.id, r.merchantName]));
      const sums: Record<RecKind, number> = {
        expense: 0,
        covered: 0,
        transfer: 0,
        duplicate: 0,
        settlement: 0,
        income: 0,
      };
      const transactions = txs
        .filter((t) => t.bookedOn >= from && t.bookedOn <= to)
        .map((t) => {
          const r = results.get(t.id) ?? {
            kind: "expense" as const,
            relatedId: null,
            receiptId: null,
          };
          // Dei giroconti conta solo l'uscita: l'entrata è lo stesso denaro.
          if (r.kind !== "transfer" || t.amount < 0) sums[r.kind] += Math.abs(cents(t.amount));
          return {
            id: t.id,
            accountId: t.accountId,
            accountName: accountName.get(t.accountId) ?? "",
            date: t.bookedOn,
            amount: t.amount,
            description: t.description,
            category: t.category === null ? null : asCategory(t.category),
            counterparty: t.counterparty,
            avoidability: asAvoidability(t.avoidability),
            kind: r.kind,
            relatedId: r.relatedId,
            receiptId: r.receiptId,
            merchantName: r.receiptId ? (merchant.get(r.receiptId) ?? null) : null,
          };
        });
      const receiptsTotal = receipts
        .filter((r) => r.date >= from && r.date <= to)
        .reduce((sum, r) => sum + cents(r.total ?? 0), 0);

      return {
        from,
        to,
        totals: {
          receipts: euros(receiptsTotal),
          uncovered: euros(sums.expense),
          spending: euros(receiptsTotal + sums.expense),
          covered: euros(sums.covered),
          transfers: euros(sums.transfer),
          duplicates: euros(sums.duplicate),
          settlements: euros(sums.settlement),
          income: euros(sums.income),
        },
        transactions,
      };
    },
  };
}

export type ReconciliationService = ReturnType<typeof createReconciliationService>;
