import { SUM_TOLERANCE } from "./postprocess.js";

/** Sotto questa soglia la lettura è poco affidabile (stessa del client). */
export const REVIEW_CONFIDENCE = 0.6;

export type Review = "attention" | "ok";

export interface ReviewInput {
  method: "llm" | "manual";
  confidence: number | null;
  merchantName: string | null;
  total: number | null;
  purchasedAt: Date | null;
  /** Somma degli importi delle righe; null se nessuna riga ha un importo. */
  itemsSum: number | null;
  userConfirmedAt: Date | null;
}

/** Giallo ("attention") se l'estrazione chiede correzioni e l'utente non l'ha confermata. */
export function reviewOf(e: ReviewInput): Review {
  if (e.method === "manual" || e.userConfirmedAt) return "ok";
  const mismatch =
    e.total !== null && e.itemsSum !== null && Math.abs(e.itemsSum - e.total) > SUM_TOLERANCE;
  const problem =
    (e.confidence !== null && e.confidence < REVIEW_CONFIDENCE) ||
    mismatch ||
    !e.merchantName ||
    e.total === null ||
    !e.purchasedAt;
  return problem ? "attention" : "ok";
}

/** Somma degli importi delle righe, arrotondata al centesimo. */
export function sumAmounts(items: readonly { amount: number | null }[]): number | null {
  const amounts = items.map((i) => i.amount).filter((a): a is number => a !== null);
  return amounts.length ? Math.round(amounts.reduce((s, a) => s + a, 0) * 100) / 100 : null;
}
