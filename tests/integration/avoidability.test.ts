import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, json, type TestApp } from "../helpers/app.js";

interface Dataset {
  receipts: { id: string; avoidability: string | null }[];
  items: { id: string; description: string; avoidability: string | null }[];
}

let h: TestApp;
let a: string;
let b: string;
let receiptId: string;

const dataset = async (userId: string) =>
  json<Dataset>(await h.call(userId, "GET", "/v1/stats/dataset"));
const put = (userId: string, body: unknown) => h.call(userId, "PUT", "/v1/avoidability", body);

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
      { description: "Caffè", amount: 2.4, avoidability: "utile" },
      { description: "Brioche", amount: 2.1 },
    ],
  });
  receiptId = (await json<{ receipt: { id: string } }>(res)).receipt.id;
});
afterAll(() => h.close());

describe("PUT /v1/avoidability", () => {
  it("cambia una riga senza toccare le altre", async () => {
    const coffee = (await dataset(a)).items.find((i) => i.description === "Caffè");
    expect(coffee?.id).toBeTruthy();
    expect(
      (await put(a, { target: "item", id: coffee?.id, avoidability: "superfluo" })).status,
    ).toBe(204);
    const items = (await dataset(a)).items;
    expect(items.find((i) => i.description === "Caffè")?.avoidability).toBe("superfluo");
    expect(items.find((i) => i.description === "Brioche")?.avoidability).toBeNull();
  });

  it("cambia lo scontrino nel complesso e lo azzera con null", async () => {
    await put(a, { target: "receipt", id: receiptId, avoidability: "essenziale" });
    expect((await dataset(a)).receipts[0]?.avoidability).toBe("essenziale");
    await put(a, { target: "receipt", id: receiptId, avoidability: null });
    expect((await dataset(a)).receipts[0]?.avoidability).toBeNull();
  });

  it("cambia un movimento del conto", async () => {
    const account = await json<{ id: string }>(
      await h.call(a, "POST", "/v1/bank-accounts", { name: "Conto", kind: "bank" }),
    );
    await h.call(a, "POST", `/v1/bank-accounts/${account.id}/import`, {
      fileName: "m.csv",
      data: Buffer.from("Data;Descrizione;Importo\n02/11/2026;ZARA;-40,00\n").toString("base64"),
    });
    const rec = async () =>
      json<{ transactions: { id: string; avoidability: string | null }[] }>(
        await h.call(a, "GET", "/v1/reconciliation?from=2026-11-01&to=2026-11-30"),
      );
    const tx = (await rec()).transactions[0];
    expect(tx?.avoidability).toBeNull();
    expect((await put(a, { target: "bank", id: tx?.id, avoidability: "superfluo" })).status).toBe(
      204,
    );
    expect((await rec()).transactions[0]?.avoidability).toBe("superfluo");
  });

  it("le voci di un altro utente danno 404; un livello sconosciuto 400", async () => {
    expect((await put(b, { target: "receipt", id: receiptId, avoidability: "utile" })).status).toBe(
      404,
    );
    expect((await put(a, { target: "receipt", id: receiptId, avoidability: "boh" })).status).toBe(
      400,
    );
  });
});
