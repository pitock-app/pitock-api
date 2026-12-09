import { describe, expect, it } from "vitest";
import {
  CsvFormatError,
  parseAmountCents,
  parseCsvRecords,
  parseDate,
  readStatement,
} from "../../src/modules/reconciliation/statement.js";

describe("parseAmountCents", () => {
  it.each([
    ["-12,50", -1250],
    ["1.234,56", 123456],
    ["-1,234.56", -123456],
    ["-3.20", -320],
    ["1.234", 123400],
    ["€ 7", 700],
    ["+15,00", 1500],
    ["12,00-", -1200],
    ["(4,10)", -410],
  ])("%s → %i", (text, cents) => {
    expect(parseAmountCents(text)).toBe(cents);
  });

  it("rifiuta il testo", () => {
    expect(parseAmountCents("abc")).toBeNull();
    expect(parseAmountCents("")).toBeNull();
  });
});

describe("parseDate", () => {
  it.each([
    ["01/12/2026", "2026-12-01"],
    ["1-2-26", "2026-02-01"],
    ["2026-12-03 14:22:01", "2026-12-03"],
    ["03.04.2026", "2026-04-03"],
  ])("%s → %s", (text, iso) => {
    expect(parseDate(text)).toBe(iso);
  });

  it("rifiuta date inesistenti", () => {
    expect(parseDate("31/02/2026")).toBeNull();
    expect(parseDate("ieri")).toBeNull();
  });
});

describe("parseCsvRecords", () => {
  it("campi tra virgolette con separatori, a capo e virgolette raddoppiate", () => {
    const csv = 'Type,Description,Amount\nCARD_PAYMENT,"Bar, ""Da Gino""\nTorino",-3.20\n\n';
    expect(parseCsvRecords(csv)).toEqual([
      ["Type", "Description", "Amount"],
      ["CARD_PAYMENT", 'Bar, "Da Gino"\nTorino', "-3.20"],
    ]);
  });
});

describe("readStatement", () => {
  it("UniCredit: preambolo, punto e virgola, BOM e dare/avere separati", () => {
    const csv =
      "﻿Conto corrente;IT00X0000000000000000000000\n\n" +
      "Data operazione;Data valuta;Descrizione;Addebiti;Accrediti\n" +
      "01/12/2026;01/12/2026;PAGAMENTO POS ESSELUNGA;12,50;\n" +
      "02/12/2026;02/12/2026;STIPENDIO;;1.500,00\n";
    const r = readStatement(csv);
    expect(r.transactions).toEqual([
      { date: "2026-12-01", cents: -1250, description: "PAGAMENTO POS ESSELUNGA" },
      { date: "2026-12-02", cents: 150000, description: "STIPENDIO" },
    ]);
    expect(r.columns.date).toBe("Data operazione");
  });

  it("Revolut: scarta le righe rifiutate e unisce tipo e descrizione", () => {
    const csv =
      "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance\n" +
      "TOPUP,Current,2026-11-03 10:00:00,2026-11-03 10:00:01,Top-Up by *1234,100.00,0.00,EUR,COMPLETED,100.00\n" +
      "CARD_PAYMENT,Current,2026-11-05 12:00:00,,Esselunga,-42.50,0.00,EUR,DECLINED,100.00\n";
    const r = readStatement(csv);
    expect(r.transactions).toEqual([
      { date: "2026-11-03", cents: 10000, description: "TOPUP · Top-Up by *1234" },
    ]);
    expect(r.skipped).toBe(1);
    expect(r.columns.amount).toBe("Amount");
  });

  it("PayPal: usa il lordo, non la tariffa", () => {
    const csv =
      '"Data","Ora","Fuso orario","Nome","Tipo","Stato","Valuta","Lordo","Tariffa","Netto"\n' +
      '"09/11/2026","10:00:00","CET","Zalando","Pagamento Express Checkout","Completata","EUR","-59,99","0,00","-59,99"\n';
    expect(readStatement(csv).transactions).toEqual([
      {
        date: "2026-11-09",
        cents: -5999,
        description: "Zalando · Pagamento Express Checkout",
      },
    ]);
  });

  it("senza intestazioni note riconosce le colonne dal contenuto", () => {
    const csv = "col1;col2;col3\n2026-11-01;Bar;-2,00\n2026-11-02;Pane;-1,50\n";
    expect(readStatement(csv).transactions.map((t) => t.cents)).toEqual([-200, -150]);
  });

  it("un file senza movimenti è un errore di formato", () => {
    expect(() => readStatement("solo testo")).toThrow(CsvFormatError);
  });
});
