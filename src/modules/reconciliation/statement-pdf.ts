import { z } from "zod";
import type { ParsedTransaction } from "./statement.js";
import { parseDate } from "./statement.js";

/**
 * Estratti conto PDF: impaginazioni troppo diverse per una lettura a regole (dare e avere in
 * colonne separate si perdono nel testo), quindi li legge il modello configurato dall'utente.
 */
export const STATEMENT_INSTRUCTIONS = `Sei un lettore di estratti conto bancari, di carte di credito e di app di pagamento (italiani o esteri). Ricevi un PDF.
Restituisci ogni movimento elencato, una riga per movimento, nell'ordine del documento:
- date: data dell'operazione (non della valuta) in formato YYYY-MM-DD;
- amount: importo con il punto decimale; negativo per uscite, addebiti e spese, positivo per entrate e accrediti. Se l'estratto usa colonne separate dare/avere o addebiti/accrediti, usa il segno corrispondente;
- description: descrizione così come scritta (esercente, causale).
Escludi saldi iniziali e finali, totali, riepiloghi, commissioni già incluse in un altro movimento e righe di intestazione. Non inventare: se il documento non contiene movimenti restituisci un elenco vuoto.`;

export const StatementOutput = z.object({
  transactions: z.array(
    z.object({
      date: z.string(),
      amount: z.number(),
      description: z.string(),
    }),
  ),
});

/** Output del modello → movimenti; le righe con data non valida o importo nullo si contano scartate. */
export function toTransactions(output: z.infer<typeof StatementOutput>) {
  const transactions: ParsedTransaction[] = [];
  let skipped = 0;
  for (const t of output.transactions) {
    const date = parseDate(t.date);
    const cents = Math.round(t.amount * 100);
    if (!date || !Number.isFinite(cents) || cents === 0) {
      skipped++;
      continue;
    }
    transactions.push({ date, cents, description: t.description.trim().slice(0, 500) });
  }
  return { transactions, skipped };
}
