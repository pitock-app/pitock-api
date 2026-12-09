import { describe, expect, it } from "vitest";
import { freshRows } from "../../src/modules/reconciliation/dedupe.js";

const r = (date: string, euros: number, description: string) => ({
  date,
  cents: Math.round(euros * 100),
  description,
});

describe("freshRows: export sovrapposti", () => {
  it("aggiunge solo i giorni nuovi di un export che si sovrappone", () => {
    const existing = [r("2026-11-01", -2, "BAR"), r("2026-11-02", -30, "ESSELUNGA")];
    const file = [r("2026-11-02", -30, "ESSELUNGA"), r("2026-11-03", -5, "PANE")];
    expect(freshRows(file, existing)).toEqual([r("2026-11-03", -5, "PANE")]);
  });

  it("righe uguali dello stesso giorno contano per numero (export tagliato a metà giornata)", () => {
    const existing = [r("2026-11-05", -1.2, "CAFFE")];
    const file = [r("2026-11-05", -1.2, "CAFFE"), r("2026-11-05", -1.2, "CAFFE")];
    expect(freshRows(file, existing)).toHaveLength(1);
  });

  it("stesso movimento da formati diversi: orario, maiuscole, data valuta", () => {
    const existing = [
      r("2026-11-10", -27.9, "07:09 · ITALOTRENO"),
      r(
        "2026-11-12",
        -12.22,
        "PAGAMENTO MASTERCARD CONTACTLESS DEL 10/11 CARTA *2504 DI EUR 12,22 FARMACIA ROSSI",
      ),
    ];
    const file = [
      r("2026-11-10", -27.9, "Italotreno"),
      r("2026-11-10", -12.22, "Farmacia Rossi Milano"),
      r("2026-11-10", -12.22, "Libreria"),
    ];
    // La farmacia è la stessa (data operazione contro valuta), la libreria no.
    expect(freshRows(file, existing)).toEqual([r("2026-11-10", -12.22, "Libreria")]);
  });

  it("non confonde due spese diverse dello stesso importo in giorni vicini", () => {
    const existing = [r("2026-11-10", -9.99, "NETFLIX")];
    expect(freshRows([r("2026-11-11", -9.99, "SPOTIFY")], existing)).toHaveLength(1);
  });
});
