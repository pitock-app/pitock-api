import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LlmError } from "../../src/ports/llm.port.js";
import { createTestApp, json, type TestApp } from "../helpers/app.js";
import { detail, runJobs, uploaded } from "../helpers/extraction.js";
import { usage, validOutput } from "../helpers/fakes.js";

let h: TestApp;

beforeAll(async () => {
  h = await createTestApp();
});
afterAll(() => h.close());
beforeEach(() => {
  h.queue.clear();
  h.llm.reset();
});

interface Item {
  description: string;
  amount: number | null;
  quantity: number | null;
}
interface Full {
  receipt: { status: string; errorCode: string | null };
  extraction: { id: string; review: string; userConfirmedAt: string | null; merchantName: string };
  items: Item[];
}
const full = async (user: string, id: string) =>
  json<Full>(await h.call(user, "GET", `/v1/receipts/${id}`));

/** Scontrino giallo (confidenza bassa), poi corretto dall'utente con PATCH. */
async function yellowThenCorrected() {
  const user = await h.t.createUser();
  const { receiptId } = await uploaded(h, user);
  h.llm.respond({ output: validOutput({ confidence: 0.3 }), usage: usage() });
  await runJobs(h);
  const before = await full(user, receiptId);
  expect(before.extraction.review).toBe("attention");
  const patch = await h.call(user, "PATCH", `/v1/extractions/${before.extraction.id}`, {
    merchantName: "Bar Mario",
    // "Vino" eliminata dall'utente.
    items: [{ description: "Pane", quantity: 3, unitPrice: 2.3, amount: 6.9 }],
    total: 6.9,
  });
  expect(patch.status).toBe(200);
  return { user, receiptId };
}

const list = async (user: string) =>
  json<{ items: { id: string; review: string | null }[] }>(
    await h.call(user, "GET", "/v1/receipts"),
  );

describe("reextract con confirmCurrent", () => {
  it("giallo → correzione → rilancio → verde, anche con confidenza bassa; l'utente vince", async () => {
    const { user, receiptId } = await yellowThenCorrected();
    // Salvare da solo non rende verde.
    expect((await full(user, receiptId)).extraction.review).toBe("attention");

    const res = await h.call(user, "POST", `/v1/receipts/${receiptId}/reextract`, {
      confirmCurrent: true,
    });
    expect(res.status).toBe(202);
    // Il modello ridice "Vino", un altro esercente e un'altra quantità, con confidenza ancora bassa.
    h.llm.respond({
      output: validOutput({ confidence: 0.3, merchant_name: "Altro SRL", total: 12.3 }),
      usage: usage(),
    });
    await runJobs(h);

    // I dati confermati arrivano al modello.
    expect(h.llm.requests[1]?.prompt).toContain("Bar Mario");

    const after = await full(user, receiptId);
    expect(after.receipt).toMatchObject({ status: "extracted", errorCode: null });
    expect(after.extraction).toMatchObject({ review: "ok", merchantName: "Bar Mario" });
    expect(after.extraction.userConfirmedAt).not.toBeNull();
    // Riga eliminata: non ricompare. Quantità dell'utente: non sovrascritta.
    expect(after.items.map((i) => [i.description, i.quantity, i.amount])).toEqual([
      ["Pane", 3, 6.9],
    ]);
    expect((await list(user)).items[0]?.review).toBe("ok");

    const history = await json<{ items: { id: string; isCurrent: boolean }[] }>(
      await h.call(user, "GET", `/v1/receipts/${receiptId}/extractions`),
    );
    expect(history.items).toHaveLength(2);
  });

  it("il modello completa solo i campi vuoti delle righe dell'utente", async () => {
    const user = await h.t.createUser();
    const { receiptId } = await uploaded(h, user);
    h.llm.respond({ output: validOutput({ confidence: 0.3 }), usage: usage() });
    await runJobs(h);
    const { extraction } = await full(user, receiptId);
    await h.call(user, "PATCH", `/v1/extractions/${extraction.id}`, {
      items: [{ description: "Pane" }],
    });
    await h.call(user, "POST", `/v1/receipts/${receiptId}/reextract`, { confirmCurrent: true });
    h.llm.respond({ output: validOutput(), usage: usage() });
    await runJobs(h);
    const after = await full(user, receiptId);
    expect(after.items.map((i) => [i.description, i.amount, i.quantity])).toEqual([
      ["Pane", 2.3, 1],
    ]);
  });

  it("rilancio fallito: correzioni salvate, resta extracted e giallo con errorCode; Riprova funziona", async () => {
    const { user, receiptId } = await yellowThenCorrected();
    await h.call(user, "POST", `/v1/receipts/${receiptId}/reextract`, { confirmCurrent: true });
    h.llm.respond(new LlmError("unavailable", "rete"));
    await runJobs(h);

    const failed = await full(user, receiptId);
    expect(failed.receipt).toMatchObject({ status: "extracted", errorCode: "LLM_UNAVAILABLE" });
    expect(failed.extraction).toMatchObject({ review: "attention", merchantName: "Bar Mario" });
    expect(failed.items).toHaveLength(1);
    expect((await list(user)).items[0]?.review).toBe("attention");

    // Riprova.
    expect(
      (
        await h.call(user, "POST", `/v1/receipts/${receiptId}/reextract`, {
          confirmCurrent: true,
        })
      ).status,
    ).toBe(202);
    h.llm.respond({ output: validOutput({ confidence: 0.3 }), usage: usage() });
    await runJobs(h);
    const ok = await full(user, receiptId);
    expect(ok.receipt).toMatchObject({ status: "extracted", errorCode: null });
    expect(ok.extraction.review).toBe("ok");
  });

  it("doppio invio: un solo rilancio", async () => {
    const { user, receiptId } = await yellowThenCorrected();
    const body = { confirmCurrent: true };
    const [a, b] = await Promise.all([
      h.call(user, "POST", `/v1/receipts/${receiptId}/reextract`, body),
      h.call(user, "POST", `/v1/receipts/${receiptId}/reextract`, body),
    ]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(h.queue.events.filter((e) => e.name === "receipt/uploaded")).toHaveLength(1);
  });

  it("scontrino già verde: nessun rilancio dal client, il PATCH non accoda nulla", async () => {
    const user = await h.t.createUser();
    const { receiptId } = await uploaded(h, user);
    h.llm.respond({ output: validOutput(), usage: usage() });
    await runJobs(h);
    const d = await detail(h, user, receiptId);
    h.queue.clear();
    await h.call(user, "PATCH", `/v1/extractions/${d.extraction?.id}`, { notes: "ok" });
    expect(h.queue.events.filter((e) => e.name === "receipt/uploaded")).toEqual([]);
    expect((await full(user, receiptId)).extraction.review).toBe("ok");
  });
});
