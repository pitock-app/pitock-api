import { z } from "zod";
import { CATEGORIES } from "../extraction/extraction.schema.js";

/** Descrizioni per chiamata: abbastanza per un estratto di un mese, poche per una risposta breve. */
export const CATEGORIZE_BATCH = 150;

export const CATEGORIZE_INSTRUCTIONS = `Classifichi le uscite degli estratti conto di un utente italiano.
Per ogni descrizione numerata restituisci:
- index: lo stesso numero;
- category: una tra ${CATEGORIES.join(", ")}. Supermercati e alimentari → alimentari; bar, ristoranti, consegne di cibo → ristorazione; benzinai → carburante; farmacie e medici → salute; bollette, affitto, arredo → casa; abbonamenti digitali, telefonia, assicurazioni, banca → servizi; cinema, viaggi, giochi → svago. Se non è chiaro usa altro;
- merchant: il nome dell'esercente o del servizio, pulito e con le maiuscole normali (es. "PAGAMENTO POS ESSELUNGA MILANO 12/11 CARTA *1234" → "Esselunga"); null se non c'è un esercente (bonifico a una persona, prelievo).
Non inventare esercenti che non compaiono nella descrizione.`;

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
  descriptions.map((d, i) => `${i}. ${d}`).join("\n");
