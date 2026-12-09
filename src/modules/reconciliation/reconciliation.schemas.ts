import { z } from "@hono/zod-openapi";
import { CategorySchema, NullableAvoidability } from "../extraction/extraction.schema.js";

export const BankAccountKind = z
  .enum(["bank", "credit_card", "wallet"])
  .openapi("BankAccountKind", {
    description:
      "bank = conto corrente; credit_card = carta di credito saldata con un addebito mensile su un altro conto; wallet = Revolut, PayPal, Satispay, prepagate",
  });

export const BankAccount = z
  .object({
    id: z.uuid(),
    name: z.string(),
    kind: BankAccountKind,
    transactionCount: z.number().int(),
    firstDate: z.iso.date().nullable(),
    lastDate: z.iso.date().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi("BankAccount");

export const BankAccountList = z.object({ items: z.array(BankAccount) }).openapi("BankAccountList");

export const BankAccountInput = z
  .object({
    name: z.string().trim().min(1).max(60).openapi({ example: "Revolut" }),
    kind: BankAccountKind,
  })
  .openapi("BankAccountInput");

/** Base64 di 3 MB di file: Vercel accetta corpi fino a 4,5 MB. */
export const FILE_MAX_BASE64 = 4_000_000;

export const StatementImportInput = z
  .object({
    fileName: z.string().min(1).max(255).openapi({ example: "movimenti.xlsx" }),
    data: z
      .string()
      .min(1)
      .max(FILE_MAX_BASE64)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/)
      .openapi({
        description:
          "Contenuto del file in base64: CSV, Markdown (tabella), Excel (xlsx, xls) o PDF. Le colonne si riconoscono da sole; i PDF li legge il modello AI configurato e consumano la quota come uno scontrino",
      }),
  })
  .openapi("StatementImportInput");

export const StatementImportResult = z
  .object({
    imported: z.number().int(),
    duplicates: z
      .number()
      .int()
      .openapi({ description: "Movimenti già presenti da un import precedente, saltati" }),
    skipped: z
      .number()
      .int()
      .openapi({ description: "Righe senza data o importo leggibili, oppure rifiutate/annullate" }),
    inverted: z.boolean().openapi({
      description: "Importi positivi letti come spese (estratti della carta di credito)",
    }),
    columns: z
      .object({
        date: z.string(),
        amount: z.string(),
        description: z.array(z.string()),
      })
      .nullable()
      .openapi({ description: "Colonne usate; null per i PDF, letti dal modello" }),
  })
  .openapi("StatementImportResult");

export const ReconciliationQuery = z.object({
  from: z.iso.date().optional().openapi({ description: "Incluso. Default: 3 mesi prima di `to`" }),
  to: z.iso.date().optional().openapi({ description: "Incluso. Default: oggi" }),
});
export type ReconciliationQuery = z.infer<typeof ReconciliationQuery>;

export const ReconciliationKind = z
  .enum(["expense", "covered", "transfer", "duplicate", "settlement", "income"])
  .openapi("ReconciliationKind", {
    description:
      "expense = spesa senza scontrino; covered = spesa già contata da uno scontrino; transfer = giroconto tra conti dell'utente; duplicate = stessa spesa registrata su un altro conto; settlement = addebito del saldo di una carta di credito; income = entrata",
  });

const money = z.number().openapi({ description: "Euro, 2 decimali" });

export const ReconciliationResponse = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    totals: z.object({
      receipts: money.openapi({ description: "Totale degli scontrini nel periodo" }),
      uncovered: money.openapi({ description: "Spese dei conti senza scontrino" }),
      spending: money.openapi({
        description: "Spesa complessiva senza doppioni: scontrini + spese senza scontrino",
      }),
      covered: money,
      transfers: money,
      duplicates: money,
      settlements: money,
      income: money,
    }),
    transactions: z.array(
      z.object({
        id: z.uuid(),
        accountId: z.uuid(),
        accountName: z.string(),
        date: z.iso.date(),
        amount: money.openapi({ description: "Con segno: negativo = uscita" }),
        description: z.string(),
        category: z.union([CategorySchema, z.null()]).openapi({
          description: "Categoria delle uscite scelta dal modello; null se non ancora classificata",
        }),
        counterparty: z
          .string()
          .nullable()
          .openapi({ description: "Esercente ricavato dalla descrizione dal modello" }),
        avoidability: NullableAvoidability.openapi({
          description: "Evitabilità scelta dall'utente; null se non indicata",
        }),
        kind: ReconciliationKind,
        relatedId: z.uuid().nullable().openapi({
          description:
            "Movimento collegato: l'altra metà del giroconto, la riga che resta per un doppione, la prima riga della carta saldata",
        }),
        receiptId: z.uuid().nullable(),
        merchantName: z
          .string()
          .nullable()
          .openapi({ description: "Esercente dello scontrino collegato" }),
      }),
    ),
  })
  .openapi("Reconciliation");

export const CategorizeResult = z
  .object({
    categorized: z.number().int().openapi({ description: "Descrizioni classificate" }),
    remaining: z
      .boolean()
      .openapi({ description: "Ne restano altre: ripetere la richiesta per classificarle" }),
  })
  .openapi("CategorizeResult");
