import { z } from "zod";
import { CATEGORIES } from "../extraction/extraction.schema.js";

/**
 * Maschera IBAN e sequenze di 12+ cifre (carte, conti) prima dell'invio al provider IA.
 * Esercente, causale, date e importi restano intatti.
 */
export function maskSensitive(text: string): string {
  return text
    .replace(
      /\b[A-Z]{2}\d{2}(?:[A-Z0-9]{11,30}|(?: (?=[A-Z0-9]*\d)[A-Z0-9]{4}){3,7}(?: \d{1,3})?)\b/gi,
      (m) => (/\d/.test(m.slice(4)) ? "[IBAN]" : m),
    )
    .replace(/\b\d(?:[ -]?\d){11,}\b/g, "[NUMERO]");
}

/** Descrizioni per chiamata: abbastanza per un estratto di un mese, poche per una risposta breve. */
export const CATEGORIZE_BATCH = 150;

export const CATEGORIZE_INSTRUCTIONS = `Classifichi le uscite degli estratti conto di un utente italiano.
Per ogni descrizione numerata restituisci:
- index: lo stesso numero;
- category: una tra ${CATEGORIES.join(", ")}. Supermercati e alimentari → alimentari; bar, ristoranti, consegne di cibo → ristorazione; benzinai → carburante; farmacie e medici → salute; bollette, affitto, arredo → casa; abbonamenti digitali, telefonia, assicurazioni, banca → servizi; cinema, viaggi, giochi → svago. Se non è chiaro usa altro;
- merchant: il nome dell'esercente o del servizio, pulito e con le maiuscole normali (es. "PAGAMENTO POS ESSELUNGA MILANO 12/11 CARTA *1234" → "Esselunga"); null se non c'è un esercente (bonifico a una persona, prelievo).
Non inventare esercenti che non compaiono nella descrizione.
Privacy: non riportare mai in nessun campo nomi di persone, IBAN, numeri di carta o di conto né altri identificativi personali; per un bonifico a una persona merchant è null. I segnaposto [IBAN] e [NUMERO] stanno al posto di dati già oscurati: ignorali.`;

export const CategorizeOutput = z.object({
  items: z.array(
    z.object({
      index: z.number().int(),
      category: z.enum(CATEGORIES),
      merchant: z.string().nullable(),
    }),
  ),
});

export const categorizePrompt = (descriptions: string[]) =>
  descriptions.map((d, i) => `${i}. ${maskSensitive(d)}`).join("\n");
