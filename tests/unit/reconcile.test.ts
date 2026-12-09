import { describe, expect, it } from "vitest";
import {
  reconcile,
  type RecAccount,
  type RecReceipt,
  type RecTransaction,
} from "../../src/modules/reconciliation/reconcile.js";

const unicredit: RecAccount = { id: "uc", name: "UniCredit", kind: "bank" };
const card: RecAccount = { id: "cc", name: "Carta UniCredit", kind: "credit_card" };
const revolut: RecAccount = { id: "rv", name: "Revolut", kind: "wallet" };
const satispay: RecAccount = { id: "sp", name: "Satispay", kind: "wallet" };
const paypal: RecAccount = { id: "pp", name: "PayPal", kind: "wallet" };
const ALL = [unicredit, card, revolut, satispay, paypal];

const tx = (
  id: string,
  accountId: string,
  date: string,
  euros: number,
  description = "",
): RecTransaction => ({ id, accountId, date, cents: Math.round(euros * 100), description });

const kinds = (accounts: RecAccount[], txs: RecTransaction[], receipts: RecReceipt[] = []) =>
  Object.fromEntries([...reconcile(accounts, txs, receipts)].map(([id, r]) => [id, r.kind]));

describe("reconcile", () => {
  it("la ricarica Revolut dalla banca è un giroconto, la spesa su Revolut resta", () => {
    const k = kinds(ALL, [
      tx("uc1", "uc", "2026-11-02", -100, "BONIFICO A REVOLUT LTD"),
      tx("rv1", "rv", "2026-11-03", 100, "TOPUP · Top-Up by *1234"),
      tx("rv2", "rv", "2026-11-05", -42.5, "CARD_PAYMENT · Esselunga"),
    ]);
    expect(k).toEqual({ uc1: "transfer", rv1: "transfer", rv2: "expense" });
  });

  it("l'addebito del saldo della carta di credito non è una spesa; le righe della carta sì", () => {
    const k = kinds(ALL, [
      tx("cc1", "cc", "2026-10-03", -20, "AMAZON"),
      tx("cc2", "cc", "2026-10-12", -35.1, "RISTORANTE"),
      tx("cc3", "cc", "2026-10-28", -14.9, "NETFLIX"),
      tx("uc1", "uc", "2026-11-15", -70, "ADDEBITO SALDO E/C CARTA DI CREDITO"),
      tx("uc2", "uc", "2026-11-16", -70, "PALESTRA"),
    ]);
    expect(k).toEqual({
      cc1: "expense",
      cc2: "expense",
      cc3: "expense",
      uc1: "settlement",
      uc2: "expense",
    });
  });

  it("riconosce estratti consecutivi della carta anche senza indizi nella descrizione", () => {
    const k = kinds(ALL, [
      tx("cc1", "cc", "2026-09-10", -10),
      tx("cc2", "cc", "2026-09-20", -15),
      tx("uc1", "uc", "2026-10-15", -25, "ADDEBITO"),
      tx("cc3", "cc", "2026-10-10", -40),
      tx("cc4", "cc", "2026-10-25", 5, "RIMBORSO"),
      tx("uc2", "uc", "2026-11-15", -35, "ADDEBITO"),
    ]);
    expect(k.uc1).toBe("settlement");
    expect(k.uc2).toBe("settlement");
    expect(k.cc4).toBe("income");
  });

  it("PayPal pagato dalla banca con riga di fondi: giroconto + spesa su PayPal", () => {
    const k = kinds(ALL, [
      tx("uc1", "uc", "2026-11-10", -59.99, "PAYPAL *EUROPE"),
      tx("pp1", "pp", "2026-11-09", 59.99, "Bonifico bancario sul conto PayPal"),
      tx("pp2", "pp", "2026-11-09", -59.99, "Zalando · Pagamento Express Checkout"),
    ]);
    expect(k).toEqual({ uc1: "transfer", pp1: "transfer", pp2: "expense" });
  });

  it("PayPal senza riga di fondi: l'addebito in banca è un doppione della spesa su PayPal", () => {
    const k = kinds(ALL, [
      tx("uc1", "uc", "2026-11-11", -59.99, "PAYPAL *ZALANDO"),
      tx("pp1", "pp", "2026-11-09", -59.99, "Zalando"),
    ]);
    expect(k).toEqual({ uc1: "duplicate", pp1: "expense" });
  });

  it("ricarica Satispay e pagamento con Satispay coperto da uno scontrino", () => {
    const result = reconcile(
      ALL,
      [
        tx("uc1", "uc", "2026-11-01", -50, "SATISPAY EUROPE SA RICARICA"),
        tx("sp1", "sp", "2026-11-01", 50, "Ricarica"),
        tx("sp2", "sp", "2026-11-04", -3.2, "Bar Da Gino"),
      ],
      [{ id: "r1", date: "2026-11-04", cents: 320 }],
    );
    expect(result.get("uc1")?.kind).toBe("transfer");
    expect(result.get("sp2")).toEqual({ kind: "covered", relatedId: null, receiptId: "r1" });
  });

  it("uno scontrino copre una sola spesa, la più vicina nel tempo", () => {
    const result = reconcile(
      [unicredit],
      [tx("a", "uc", "2026-11-01", -10, "BAR"), tx("b", "uc", "2026-11-06", -10, "BAR")],
      [{ id: "r1", date: "2026-11-05", cents: 1000 }],
    );
    expect(result.get("a")?.kind).toBe("expense");
    expect(result.get("b")?.receiptId).toBe("r1");
  });

  it("stipendi e rimborsi da fuori sono entrate, non spese", () => {
    expect(kinds([unicredit], [tx("a", "uc", "2026-11-27", 1500, "STIPENDIO")])).toEqual({
      a: "income",
    });
  });

  it("funziona con conti qualsiasi: due banche, una carta per ciascuna", () => {
    const accounts: RecAccount[] = [
      { id: "b1", name: "Intesa", kind: "bank" },
      { id: "b2", name: "Fineco", kind: "bank" },
      { id: "c1", name: "Amex", kind: "credit_card" },
      { id: "c2", name: "Carta Fineco", kind: "credit_card" },
    ];
    const k = kinds(accounts, [
      tx("t1", "b1", "2026-11-01", -500, "GIROCONTO"),
      tx("t2", "b2", "2026-11-02", 500, "GIROCONTO DA INTESA"),
      tx("x1", "c1", "2026-10-05", -80.4),
      tx("x2", "c2", "2026-10-06", -12),
      tx("x3", "c2", "2026-10-20", -8),
      tx("s1", "b1", "2026-11-10", -80.4, "AMERICAN EXPRESS"),
      tx("s2", "b2", "2026-11-10", -20, "ADDEBITO CARTA DI CREDITO"),
    ]);
    expect(k).toMatchObject({
      t1: "transfer",
      t2: "transfer",
      s1: "settlement",
      s2: "settlement",
      x1: "expense",
      x2: "expense",
      x3: "expense",
    });
  });

  it("senza indizi non scambia due spese uguali su conti diversi per un doppione", () => {
    const k = kinds(ALL, [
      tx("uc1", "uc", "2026-11-11", -9.99, "SPOTIFY"),
      tx("rv1", "rv", "2026-11-11", -9.99, "Netflix"),
    ]);
    expect(k).toEqual({ uc1: "expense", rv1: "expense" });
  });

  it("ricariche, saldo carta, salvadanaio e prelievi esclusi anche senza l'altro conto", () => {
    const k = kinds(
      [unicredit, card],
      [
        tx(
          "s1",
          "uc",
          "2026-12-07",
          -100,
          "066 · PAGAMENTO PER UTILIZZO CARTE DI CREDITO ESTRATTO 11/2026 CARTA 5XXXXXXXXXXX9082",
        ),
        tx("r1", "cc", "2026-12-04", -50, "Revolut"),
        tx("r2", "uc", "2026-12-03", -20, "SDD A FAVORE DI SATISPAY EUROPE SA"),
        tx(
          "v1",
          "uc",
          "2026-12-02",
          -0.45,
          "Salvadanaio di Michele · Spiccioli · Deposito Risparmi",
        ),
        tx("p1", "uc", "2026-12-01", -50, "PRELIEVO BANCOMAT UNICREDIT"),
        tx("b1", "uc", "2026-12-01", -300, "BONIFICO A MARIO ROSSI AFFITTO"),
        tx("f1", "uc", "2026-12-01", -2.5, "COMMISSIONI - PROVVIGIONI - SPESE"),
        tx("m1", "cc", "2026-12-05", -27.9, "ITALOTRENO"),
      ],
    );
    expect(k).toEqual({
      s1: "settlement",
      r1: "transfer",
      r2: "transfer",
      v1: "transfer",
      p1: "transfer",
      b1: "expense",
      f1: "expense",
      m1: "expense",
    });
  });

  it("una riga di Revolut che cita Revolut resta una spesa del conto Revolut", () => {
    expect(kinds([revolut], [tx("a", "rv", "2026-12-01", -9.99, "Revolut Premium")])).toEqual({
      a: "expense",
    });
  });
});
