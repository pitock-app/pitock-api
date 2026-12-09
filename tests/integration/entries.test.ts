import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, json, type TestApp } from "../helpers/app.js";

interface Dataset {
  receipts: { id: string; total: number | null; category: string; merchantName: string | null }[];
  items: { id: string; description: string; category: string | null }[];
}
interface Transaction {
  id: string;
  category: string | null;
  counterparty: string | null;
}

let h: TestApp;
let a: string;
let b: string;
let receiptId: string;

const dataset = async () => json<Dataset>(await h.call(a, "GET", "/v1/stats/dataset"));
const transactions = async () =>
  (
    await json<{ transactions: Transaction[] }>(
      await h.call(a, "GET", "/v1/reconciliation?from=2026-11-01&to=2026-11-30"),
    )
  ).transactions;

beforeAll(async () => {
  h = await createTestApp();
  a = await h.t.createUser();
  b = await h.t.createUser();
  const res = await h.call(a, "POST", "/v1/receipts/manual", {
    merchantName: "Bar Sport",
    purchasedAt: "2026-10-01T08:15:00+02:00",
    total: 4.5,
    paymentMethod: "contanti",
    category: "ristorazione",
    items: [
      { description: "Caffè", amount: 2.4 },
      { description: "Brioche", quantity: 2, unitPrice: 1.05 },
    ],
  });
  receiptId = (await json<{ receipt: { id: string } }>(res)).receipt.id;
  const account = await json<{ id: string }>(
    await h.call(a, "POST", "/v1/bank-accounts", { name: "Conto", kind: "bank" }),
  );
  await h.call(a, "POST", `/v1/bank-accounts/${account.id}/import`, {
    fileName: "m.csv",
    data: Buffer.from(
      "Data;Descrizione;Importo\n02/11/2026;ZARA;-40,00\n03/11/2026;BAR;-3,00\n",
    ).toString("base64"),
  });
});
afterAll(() => h.close());

describe("PATCH /v1/entries/{target}/{id}", () => {
  it("cambia la categoria di una riga e lo scontrino nel complesso", async () => {
    const coffee = (await dataset()).items.find((i) => i.description === "Caffè");
    const res = await h.call(a, "PATCH", `/v1/entries/item/${coffee?.id}`, { category: "svago" });
    expect(res.status).toBe(204);
    await h.call(a, "PATCH", `/v1/entries/receipt/${receiptId}`, {
      category: "alimentari",
      merchantName: "Caffè Centrale",
    });
    const ds = await dataset();
    expect(ds.items.find((i) => i.description === "Caffè")?.category).toBe("svago");
    expect(ds.receipts[0]?.category).toBe("alimentari");
    expect(ds.receipts[0]?.merchantName).toBe("Caffè Centrale");
  });

  it("cambia categoria ed esercente di un movimento del conto", async () => {
    const tx = (await transactions())[0];
    await h.call(a, "PATCH", `/v1/entries/bank/${tx?.id}`, {
      category: "abbigliamento",
      merchantName: "Zara",
    });
    const after = (await transactions()).find((t) => t.id === tx?.id);
    expect(after).toMatchObject({ category: "abbigliamento", counterparty: "Zara" });
  });

  it("rifiuta body vuoti, l'esercente su una riga e le voci di altri", async () => {
    const coffee = (await dataset()).items.find((i) => i.description === "Caffè");
    expect((await h.call(a, "PATCH", `/v1/entries/receipt/${receiptId}`, {})).status).toBe(400);
    expect(
      (await h.call(a, "PATCH", `/v1/entries/item/${coffee?.id}`, { merchantName: "X" })).status,
    ).toBe(400);
    expect(
      (await h.call(b, "PATCH", `/v1/entries/receipt/${receiptId}`, { category: "altro" })).status,
    ).toBe(404);
  });
});

describe("DELETE /v1/entries/{target}/{id}", () => {
  it("toglie una riga e ne sottrae l'importo dal totale", async () => {
    const brioche = (await dataset()).items.find((i) => i.description === "Brioche");
    expect((await h.call(b, "DELETE", `/v1/entries/item/${brioche?.id}`)).status).toBe(404);
    expect((await h.call(a, "DELETE", `/v1/entries/item/${brioche?.id}`)).status).toBe(204);
    const ds = await dataset();
    expect(ds.items.map((i) => i.description)).toEqual(["Caffè"]);
    expect(ds.receipts[0]?.total).toBe(2.4);
  });

  it("elimina un movimento del conto e uno scontrino intero", async () => {
    const [first, second] = await transactions();
    expect((await h.call(a, "DELETE", `/v1/entries/bank/${first?.id}`)).status).toBe(204);
    expect((await transactions()).map((t) => t.id)).toEqual([second?.id]);
    expect((await h.call(a, "DELETE", `/v1/entries/receipt/${receiptId}`)).status).toBe(204);
    expect((await dataset()).receipts).toEqual([]);
  });
});
