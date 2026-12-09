import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, json, type TestApp } from "../helpers/app.js";
import * as XLSX from "xlsx";
import { LlmError } from "../../src/ports/llm.port.js";
import { PDF, usage } from "../helpers/fakes.js";
import { seedExtractedFile } from "../helpers/seed.js";

interface Account {
  id: string;
  name: string;
  kind: string;
  transactionCount: number;
  firstDate: string | null;
  lastDate: string | null;
}

interface Reconciliation {
  from: string;
  to: string;
  totals: Record<string, number>;
  transactions: {
    description: string;
    accountName: string;
    category: string | null;
    counterparty: string | null;
    kind: string;
    receiptId: string | null;
    merchantName: string | null;
  }[];
}

let h: TestApp;
let a: string;
let b: string;

const createAccount = async (userId: string, name: string, kind: string) =>
  json<Account>(await h.call(userId, "POST", "/v1/bank-accounts", { name, kind }));

const importFile = (userId: string, accountId: string, fileName: string, bytes: Uint8Array) =>
  h.call(userId, "POST", `/v1/bank-accounts/${accountId}/import`, {
    fileName,
    data: Buffer.from(bytes).toString("base64"),
  });

const importCsv = (userId: string, accountId: string, csv: string) =>
  importFile(userId, accountId, "movimenti.csv", new TextEncoder().encode(csv));

const UNICREDIT_CSV =
  "Data;Descrizione;Importo\n" +
  "02/11/2026;RICARICA REVOLUT;-100,00\n" +
  "03/11/2026;RICARICA SATISPAY;-50,00\n" +
  "15/11/2026;ADDEBITO SALDO E/C CARTA DI CREDITO;-55,10\n" +
  "20/11/2026;PAGAMENTO POS FARMACIA;-18,40\n" +
  "27/11/2026;STIPENDIO;1500,00\n";

// La carta scrive le spese in positivo: il backend le inverte.
const CARD_CSV =
  "Data operazione;Descrizione;Importo\n" +
  "05/10/2026;AMAZON;20,00\n" +
  "12/10/2026;RISTORANTE;35,10\n";

const REVOLUT_CSV =
  "Type,Started Date,Description,Amount,State\n" +
  "TOPUP,2026-11-02 09:00:00,Top-Up by *1234,100.00,COMPLETED\n" +
  "CARD_PAYMENT,2026-11-04 12:00:00,Esselunga,-42.50,COMPLETED\n" +
  "CARD_PAYMENT,2026-11-06 12:00:00,Cinema,-9.00,DECLINED\n";

const SATISPAY_CSV =
  "date,name,amount\n" +
  "2026-11-03T08:00:00Z,Ricarica,50.00\n" +
  "2026-11-08T08:00:00Z,Bar Da Gino,-3.20\n";

beforeAll(async () => {
  h = await createTestApp();
  a = await h.t.createUser();
  b = await h.t.createUser();
});
afterAll(() => h.close());

describe("conti e import", () => {
  it("crea un conto; lo stesso nome due volte → 409 DUPLICATE", async () => {
    const res = await h.call(a, "POST", "/v1/bank-accounts", { name: "Test", kind: "bank" });
    expect(res.status).toBe(201);
    expect(await res.clone().json()).not.toHaveProperty("userId");
    const again = await h.call(a, "POST", "/v1/bank-accounts", { name: "Test", kind: "wallet" });
    expect(again.status).toBe(409);
    const body = await json<{ error: { code: string; duplicateOf: string } }>(again);
    expect(body.error).toMatchObject({
      code: "DUPLICATE",
      duplicateOf: (await json<Account>(res)).id,
    });
  });

  it("un export sovrapposto non duplica i movimenti già importati", async () => {
    const acc = await createAccount(a, "Sovrapposto", "bank");
    const first = await json(
      await importCsv(
        a,
        acc.id,
        "Data;Descrizione;Importo\n01/11/2026;BAR;-2,00\n01/11/2026;BAR;-2,00\n",
      ),
    );
    expect(first).toMatchObject({ imported: 2, duplicates: 0 });
    const second = await json(
      await importCsv(
        a,
        acc.id,
        "Data;Descrizione;Importo\n01/11/2026;BAR;-2,00\n01/11/2026;BAR;-2,00\n01/11/2026;BAR;-2,00\n02/11/2026;PANE;-1,00\n",
      ),
    );
    expect(second).toMatchObject({ imported: 2, duplicates: 2 });
    const list = await json<{ items: Account[] }>(await h.call(a, "GET", "/v1/bank-accounts"));
    expect(list.items.find((x) => x.id === acc.id)).toMatchObject({
      transactionCount: 4,
      firstDate: "2026-11-01",
      lastDate: "2026-11-02",
    });
    expect((await h.call(a, "DELETE", `/v1/bank-accounts/${acc.id}`)).status).toBe(204);
  });

  it("un CSV illeggibile → 400", async () => {
    const acc = await createAccount(a, "Rotto", "bank");
    expect((await importCsv(a, acc.id, "niente da leggere")).status).toBe(400);
  });

  it("legge Excel (date e numeri delle celle), Markdown e testo in Windows-1252", async () => {
    const acc = await createAccount(a, "Formati", "bank");
    const sheet = XLSX.utils.aoa_to_sheet([
      ["Estratto conto"],
      ["Data", "Descrizione", "Importo"],
      [new Date(2026, 10, 3), "BAR", -2.5],
      [new Date(2026, 10, 4), "STIPENDIO", 1500],
    ]);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Movimenti");
    const xlsx = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer,
    );
    expect(await json(await importFile(a, acc.id, "estratto.xlsx", xlsx))).toMatchObject({
      imported: 2,
    });
    const xls = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "biff8" }) as ArrayBuffer,
    );
    // Stessi movimenti in .xls: già presenti, non si duplicano.
    expect(await json(await importFile(a, acc.id, "estratto.xls", xls))).toMatchObject({
      imported: 0,
      duplicates: 2,
    });

    const md =
      "# Movimenti\n\n| Data | Descrizione | Importo |\n|---|---|---:|\n| 05/11/2026 | **PANE** | -1,20 |\n";
    expect(
      await json(await importFile(a, acc.id, "estratto.md", new TextEncoder().encode(md))),
    ).toMatchObject({ imported: 1 });

    // "CAFFÈ" in Windows-1252: È = 0xC8.
    const latin1 = Uint8Array.from([
      ...new TextEncoder().encode("Data;Descrizione;Importo\n06/11/2026;CAFF"),
      0xc8,
      ...new TextEncoder().encode(";-1,10\n"),
    ]);
    await importFile(a, acc.id, "estratto.csv", latin1);
    const rows = await h.t.query<{ description: string }>(
      `select description from bank_transactions where account_id = '${acc.id}' order by booked_on`,
    );
    expect(rows.map((r) => r.description)).toEqual(["BAR", "STIPENDIO", "PANE", "CAFFÈ"]);
  });

  it("PDF: movimenti letti dal modello, chiamata registrata in llm_usage", async () => {
    const acc = await createAccount(a, "PDF", "credit_card");
    h.llm.reset();
    h.llm.respond({
      output: {
        transactions: [
          { date: "2026-11-02", amount: -20, description: "AMAZON" },
          { date: "2026-11-03", amount: 5, description: "RIMBORSO" },
          { date: "non è una data", amount: -1, description: "?" },
        ],
      },
      usage: usage(),
    });
    const res = await importFile(a, acc.id, "estratto.pdf", PDF());
    expect(res.status).toBe(200);
    // Le spese della carta restano negative: il segno lo decide il modello, niente inversione.
    expect(await json(res)).toMatchObject({
      imported: 2,
      skipped: 1,
      inverted: false,
      columns: null,
    });
    expect(h.llm.requests[0]?.files[0]?.mimeType).toBe("application/pdf");
    const calls = await h.t.query<{ operation: string; success: boolean }>(
      `select operation, success from llm_usage where user_id = '${a}' and operation = 'statement'`,
    );
    expect(calls).toEqual([{ operation: "statement", success: true }]);

    h.llm.respond(new LlmError("unsupported_file", "PDF non supportato"));
    expect((await importFile(a, acc.id, "altro.pdf", PDF(2048))).status).toBe(415);
  });

  it("classifica le uscite con l'IA: dopo l'import e con POST /categorize", async () => {
    const user = await h.t.createUser();
    const acc = await createAccount(user, "Banca", "bank");
    h.llm.reset();
    // Il primo tentativo (dopo l'import) fallisce: l'import resta valido.
    h.llm.respond(new LlmError("unavailable", "giù"));
    const csv =
      "Data;Descrizione;Importo\n01/11/2026;PAGAMENTO POS ESSELUNGA MILANO;-30,00\n" +
      "02/11/2026;PAGAMENTO POS ESSELUNGA MILANO;-12,00\n03/11/2026;BONIFICO A MARIO;-50,00\n" +
      "04/11/2026;STIPENDIO;1000,00\n";
    expect((await importCsv(user, acc.id, csv)).status).toBe(200);

    h.llm.respond((req) => {
      expect(req.prompt).toContain("ESSELUNGA");
      expect(req.prompt).not.toContain("STIPENDIO");
      // Una riga per descrizione: "0. …", "1. …".
      const items = req.prompt
        .split("\n")
        .map((line, index) =>
          line.includes("ESSELUNGA")
            ? { index, category: "alimentari", merchant: "Esselunga" }
            : { index, category: "altro", merchant: null },
        );
      return {
        output: { items },
        usage: usage(),
      };
    });
    const res = await h.call(user, "POST", "/v1/bank-accounts/categorize");
    expect(await json(res)).toEqual({ categorized: 2, remaining: false });

    const r = await json<Reconciliation>(
      await h.call(user, "GET", "/v1/reconciliation?from=2026-11-01&to=2026-11-30"),
    );
    const esselunga = r.transactions.filter((t) => t.description.includes("ESSELUNGA"));
    expect(esselunga.map((t) => [t.category, t.counterparty])).toEqual([
      ["alimentari", "Esselunga"],
      ["alimentari", "Esselunga"],
    ]);
    expect(r.transactions.find((t) => t.description === "STIPENDIO")).toMatchObject({
      category: null,
    });
    // Niente da classificare: nessuna chiamata al modello.
    expect(await json(await h.call(user, "POST", "/v1/bank-accounts/categorize"))).toEqual({
      categorized: 0,
      remaining: false,
    });
  });

  it("B riceve 404 sui conti di A e non li vede", async () => {
    const acc = await createAccount(a, "Privato", "bank");
    expect((await importCsv(b, acc.id, UNICREDIT_CSV)).status).toBe(404);
    expect((await h.call(b, "DELETE", `/v1/bank-accounts/${acc.id}`)).status).toBe(404);
    const list = await json<{ items: Account[] }>(await h.call(b, "GET", "/v1/bank-accounts"));
    expect(list.items).toEqual([]);
  });
});

describe("GET /v1/reconciliation", () => {
  it("conta ogni spesa una volta: giroconti, saldo carta e scontrini", async () => {
    const user = await h.t.createUser();
    const uc = await createAccount(user, "UniCredit", "bank");
    const cc = await createAccount(user, "Carta UniCredit", "credit_card");
    const rv = await createAccount(user, "Revolut", "wallet");
    const sp = await createAccount(user, "Satispay", "wallet");
    expect(await json(await importCsv(user, cc.id, CARD_CSV))).toMatchObject({ inverted: true });
    await importCsv(user, uc.id, UNICREDIT_CSV);
    expect(await json(await importCsv(user, rv.id, REVOLUT_CSV))).toMatchObject({
      imported: 2,
      skipped: 1,
    });
    await importCsv(user, sp.id, SATISPAY_CSV);
    const bar = await seedExtractedFile(h.t.db, user, {
      merchantName: "Bar Da Gino",
      total: 3.2,
      purchasedAt: new Date("2026-11-08T07:30:00Z"),
    });
    await seedExtractedFile(h.t.db, user, {
      merchantName: "Libreria",
      total: 12,
      purchasedAt: new Date("2026-11-10T10:00:00Z"),
    });

    const res = await h.call(user, "GET", "/v1/reconciliation?from=2026-10-01&to=2026-11-30");
    expect(res.status).toBe(200);
    const r = await json<Reconciliation>(res);
    const kindOf = Object.fromEntries(r.transactions.map((t) => [t.description, t.kind]));
    expect(kindOf).toEqual({
      AMAZON: "expense",
      RISTORANTE: "expense",
      "RICARICA REVOLUT": "transfer",
      "TOPUP · Top-Up by *1234": "transfer",
      "RICARICA SATISPAY": "transfer",
      Ricarica: "transfer",
      "CARD_PAYMENT · Esselunga": "expense",
      "Bar Da Gino": "covered",
      "ADDEBITO SALDO E/C CARTA DI CREDITO": "settlement",
      "PAGAMENTO POS FARMACIA": "expense",
      STIPENDIO: "income",
    });
    expect(r.transactions.find((t) => t.kind === "covered")).toMatchObject({
      receiptId: bar.receipt.id,
      merchantName: "Bar Da Gino",
    });
    // Spese senza scontrino: 20 + 35,10 + 42,50 + 18,40; scontrini: 3,20 + 12.
    expect(r.totals).toEqual({
      receipts: 15.2,
      uncovered: 116,
      spending: 131.2,
      covered: 3.2,
      transfers: 150,
      duplicates: 0,
      settlements: 55.1,
      income: 1500,
    });

    // B non vede nulla di questo utente.
    const other = await json<Reconciliation>(
      await h.call(b, "GET", "/v1/reconciliation?from=2026-10-01&to=2026-11-30"),
    );
    expect(other.transactions).toEqual([]);
  });

  it("periodo di default: 90 giorni fino a oggi; from dopo to → 400", async () => {
    const r = await json<Reconciliation>(await h.call(a, "GET", "/v1/reconciliation"));
    expect(r.to).toBe("2026-10-04");
    expect(r.from).toBe("2026-07-06");
    expect(
      (await h.call(a, "GET", "/v1/reconciliation?from=2026-11-02&to=2026-11-01")).status,
    ).toBe(400);
  });

  it("cancellare l'account cancella conti e movimenti", async () => {
    const user = await h.t.createUser();
    const acc = await createAccount(user, "Da cancellare", "bank");
    await importCsv(user, acc.id, UNICREDIT_CSV);
    expect((await h.call(user, "DELETE", "/v1/account", { confirm: "ELIMINA" })).status).toBe(204);
    const rows = await h.t.query<{ n: number }>(
      `select count(*)::int as n from bank_transactions where user_id = '${user}'`,
    );
    expect(rows[0]?.n).toBe(0);
  });
});
