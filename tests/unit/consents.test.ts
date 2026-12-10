import { describe, expect, it } from "vitest";
import { consentRecords } from "../../src/modules/account/consents.js";
import {
  CATEGORIZE_INSTRUCTIONS,
  categorizePrompt,
  maskSensitive,
} from "../../src/modules/reconciliation/categorize.js";

describe("consentRecords", () => {
  it("nuovo formato: un record per tipo con il suo timestamp", () => {
    const r = consentRecords({
      consent_version: "2026-12-b",
      terms_accepted_at: "2026-12-01T10:00:00.000Z",
      age_confirmed: true,
      health_consent_at: "2026-12-01T10:00:05.000Z",
    });
    expect(r.map((x) => [x.kind, x.version, x.givenAt.toISOString()])).toEqual([
      ["terms", "2026-12-b", "2026-12-01T10:00:00.000Z"],
      ["health", "2026-12-b", "2026-12-01T10:00:05.000Z"],
    ]);
  });

  it("vecchio formato: consent_at vale per entrambi", () => {
    const r = consentRecords({ consent_at: "2026-06-01T10:00:00Z", consent_version: "2026-12" });
    expect(r.map((x) => x.kind)).toEqual(["terms", "health"]);
    expect(r.every((x) => x.version === "2026-12")).toBe(true);
  });

  it.each([
    undefined,
    null,
    "x",
    {},
    { consent_version: "v" },
    { consent_at: "2026-06-01T10:00:00Z" },
    { consent_at: "ieri", consent_version: "v" },
    { terms_accepted_at: 5, consent_version: "v" },
    { consent_at: "2026-06-01T10:00:00Z", consent_version: "" },
  ])("metadati non validi %j: nessun record", (m) => {
    expect(consentRecords(m)).toEqual([]);
  });
});

describe("maskSensitive", () => {
  it("oscura IBAN e numeri lunghi, lascia esercente, date e importi", () => {
    expect(maskSensitive("BONIFICO A ROSSI IT60X0542811101000000123456 CAUSALE AFFITTO")).toBe(
      "BONIFICO A ROSSI [IBAN] CAUSALE AFFITTO",
    );
    expect(maskSensitive("IT60 X054 2811 1010 0000 0123 456")).toBe("[IBAN]");
    expect(maskSensitive("POS ESSELUNGA MILANO 12/11 CARTA 4111 1111 1111 1111")).toBe(
      "POS ESSELUNGA MILANO 12/11 CARTA [NUMERO]",
    );
    expect(maskSensitive("PAGAMENTO 1234567890123456 NEGOZIO")).toBe("PAGAMENTO [NUMERO] NEGOZIO");
    expect(maskSensitive("ESSELUNGA 12/11/2026 EUR 1234,56 CARTA *1234")).toBe(
      "ESSELUNGA 12/11/2026 EUR 1234,56 CARTA *1234",
    );
  });
});

describe("prompt di categorizzazione", () => {
  it("vieta nomi di persone, IBAN e numeri di carta e maschera l'input", () => {
    expect(CATEGORIZE_INSTRUCTIONS).toMatch(/nomi di persone, IBAN, numeri di carta/);
    expect(categorizePrompt(["A IT60X0542811101000000123456"])).toBe("0. A [IBAN]");
  });
});
