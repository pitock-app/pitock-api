/**
 * Riconciliazione dei movimenti di più conti con gli scontrini: conta ogni spesa una volta sola.
 * Funzione pura, senza I/O: lavora in centesimi e su date YYYY-MM-DD.
 *
 * Passi, in ordine:
 * 1. giroconto: uscita da un conto ed entrata dello stesso importo su un altro conto dell'utente
 *    (ricarica Revolut/Satispay, fondi PayPal, rimborso della carta). Nessuna delle due è spesa;
 * 2. doppione: uscita che cita un altro conto ("PAYPAL *AMAZON") mentre quel conto ha la stessa
 *    uscita negli stessi giorni. Resta la riga del conto citato, che ha l'esercente;
 * 3. saldo carta: uscita uguale alla somma di movimenti consecutivi di una carta di credito
 *    (l'addebito mensile in banca). Le spese vere sono quelle sulla carta;
 * 4. movimenti senza la loro metà: ricariche (Revolut, Satispay, …), saldo della carta,
 *    salvadanaio e prelievi non sono spese anche se l'altro conto non è stato caricato;
 * 5. scontrino: le spese rimaste con uno scontrino dello stesso importo e di date vicine sono
 *    già contate dagli scontrini;
 * le altre entrate (stipendio, rimborsi) non sono spese.
 */

export type AccountKind = "bank" | "credit_card" | "wallet";

export interface RecAccount {
  id: string;
  name: string;
  kind: AccountKind;
}

export interface RecTransaction {
  id: string;
  accountId: string;
  /** YYYY-MM-DD */
  date: string;
  /** Con segno: negativo = uscita. */
  cents: number;
  description: string;
}

export interface RecReceipt {
  id: string;
  /** YYYY-MM-DD, Europe/Rome */
  date: string;
  cents: number;
}

export type RecKind =
  | "expense" // spesa non coperta da uno scontrino
  | "covered" // spesa già contata da uno scontrino
  | "transfer"
  | "duplicate"
  | "settlement"
  | "income";

export interface RecResult {
  kind: RecKind;
  /** Movimento collegato: l'altra metà del giroconto, la riga che resta per un doppione. */
  relatedId: string | null;
  receiptId: string | null;
}

/** Giorni tra uscita ed entrata di un giroconto: le banche contabilizzano con qualche giorno di scarto. */
const TRANSFER_DAYS = 4;
/** Senza parole che indichino un giroconto, la finestra è più stretta. */
const TRANSFER_DAYS_UNHINTED = 2;
const DUPLICATE_DAYS = 5;
/** Un estratto conto della carta viene addebitato entro due mesi dalle sue spese. */
const SETTLEMENT_DAYS = 62;
const RECEIPT_DAYS_BEFORE = 5;
const RECEIPT_DAYS_AFTER = 2;

const TRANSFER_HINT =
  /top.?up|ricaric|bonific|giroconto|giro conto|trasferiment|transfer|deposit|versament|withdraw|fondi|funding|exchange|wallet|pocket|salvadanaio/i;
/**
 * Solo frasi da addebito del saldo: "PAGAMENTO CARTA" da solo è un acquisto col bancomat.
 * UniCredit: "PAGAMENTO PER UTILIZZO CARTE DI CREDITO ESTRATTO 11/2026".
 */
const CARD_HINT =
  /e\/c|estratto conto|utilizzo cart[ae]|saldo carta|cart[ae] di credito|credit card|nexi|cartasi|american express|amex|diners/i;
/**
 * Uscite che spostano soldi senza spenderli, riconosciute anche quando l'altro conto non è
 * caricato. Non "bonifico": un bonifico a una persona è una spesa.
 */
const MOVEMENT_HINT =
  /top.?up|ricaric|giroconto|giro conto|trasferimento (tra|su|a) (conti|conto|me)|salvadanai|deposito risparmi|risparmi|savings|vault|pocket|spiccioli|arrotondament|prelievo|prelevamento|\batm\b|cash withdrawal|withdrawal/i;
/** Conti e app ricaricabili: un'uscita verso di loro è una ricarica, non una spesa. */
const WALLET_HINT = /\b(revolut|satispay|hype|n26|wise|bunq|postepay|lydia|curve)\b/i;
/** Parole del nome di un conto che non lo identificano. */
const NAME_STOPWORDS = new Set([
  "conto",
  "carta",
  "card",
  "credito",
  "credit",
  "debito",
  "debit",
  "corrente",
  "principale",
  "mio",
  "mia",
  "personale",
  "business",
  "the",
  "di",
  "del",
  "della",
  "bank",
  "banca",
]);

const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** Parole con cui il conto compare nelle descrizioni degli altri conti ("revolut", "paypal"). */
const aliases = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !NAME_STOPWORDS.has(w) && !/^\d+$/.test(w));

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function reconcile(
  accounts: RecAccount[],
  transactions: RecTransaction[],
  receipts: RecReceipt[],
): Map<string, RecResult> {
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const aliasWords = new Map(accounts.map((a) => [a.id, aliases(a.name)]));
  const wordRe = new Map<string, RegExp>();
  /**
   * La descrizione cita il conto: una parola del suo nome che non è anche nel nome del conto
   * della riga ("UNICREDIT" su UniCredit non indica la Carta UniCredit).
   */
  const mentions = (t: RecTransaction, accountId: string) => {
    const own = aliasWords.get(t.accountId) ?? [];
    return (aliasWords.get(accountId) ?? []).some((w) => {
      if (own.includes(w)) return false;
      let re = wordRe.get(w);
      if (!re) wordRe.set(w, (re = new RegExp(`\\b${escape(w)}\\b`, "i")));
      return re.test(t.description);
    });
  };

  const sorted = [...transactions].sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
  );
  const result = new Map<string, RecResult>();
  const set = (id: string, kind: RecKind, relatedId: string | null = null) =>
    result.set(id, { kind, relatedId, receiptId: null });
  const free = (t: RecTransaction) => !result.has(t.id);
  const byCents = new Map<number, RecTransaction[]>();
  for (const t of sorted) {
    const list = byCents.get(t.cents);
    if (list) list.push(t);
    else byCents.set(t.cents, [t]);
  }
  const withCents = (cents: number) => byCents.get(cents) ?? [];
  const outflows = () => sorted.filter((t) => t.cents < 0 && free(t));

  // 1. Giroconti: prima le coppie con un indizio nella descrizione, poi le altre più vicine.
  for (const hinted of [true, false]) {
    for (const out of outflows()) {
      let best: RecTransaction | null = null;
      let bestGap = Infinity;
      for (const inc of withCents(-out.cents)) {
        if (inc.accountId === out.accountId || !free(inc)) continue;
        const hint =
          mentions(out, inc.accountId) ||
          mentions(inc, out.accountId) ||
          TRANSFER_HINT.test(out.description) ||
          TRANSFER_HINT.test(inc.description);
        if (hinted && !hint) continue;
        const gap = Math.abs(day(inc.date) - day(out.date));
        if (gap <= (hinted ? TRANSFER_DAYS : TRANSFER_DAYS_UNHINTED) && gap < bestGap) {
          best = inc;
          bestGap = gap;
        }
      }
      if (best) {
        set(out.id, "transfer", best.id);
        set(best.id, "transfer", out.id);
      }
    }
  }

  // 2. Doppioni: la stessa spesa vista dal conto che paga e dal conto che la registra.
  for (const out of outflows()) {
    let best: RecTransaction | null = null;
    let bestGap = Infinity;
    for (const other of withCents(out.cents)) {
      if (other.accountId === out.accountId || other.id === out.id || !free(other)) continue;
      if (!mentions(out, other.accountId)) continue;
      const gap = Math.abs(day(other.date) - day(out.date));
      if (gap <= DUPLICATE_DAYS && gap < bestGap) {
        best = other;
        bestGap = gap;
      }
    }
    if (best) set(out.id, "duplicate", best.id);
  }

  // 3. Saldo delle carte di credito. Gli estratti si susseguono: un saldo parte dal movimento
  // dopo quello precedente (o dal primo caricato). Partire altrove richiede un indizio nella
  // descrizione, altrimenti una somma qualunque di movimenti coinciderebbe troppo spesso per caso.
  const cards = accounts.filter((a) => a.kind === "credit_card");
  const settledUpTo = new Map<string, number>();
  for (const out of outflows()) {
    if (accountById.get(out.accountId)?.kind === "credit_card") continue;
    for (const card of cards) {
      const lines = sorted.filter((t) => t.accountId === card.id && free(t));
      const chainStart = settledUpTo.get(card.id);
      const hinted = mentions(out, card.id) || CARD_HINT.test(out.description);
      let found: { start: number; end: number } | null = null;
      // Le righe più vecchie della finestra non possono stare nell'estratto addebitato ora.
      const inWindow = lines.findIndex((t) => day(out.date) - day(t.date) <= SETTLEMENT_DAYS);
      const anchor = Math.max(chainStart ?? 0, inWindow < 0 ? lines.length : inWindow);
      for (let start = anchor; start < lines.length; start++) {
        if (start > anchor && !hinted) break;
        let sum = 0;
        for (let end = start; end < lines.length; end++) {
          const line = lines[end];
          if (!line || line.date > out.date) break;
          sum += line.cents;
          // Il più recente: l'ultimo estratto chiuso prima dell'addebito.
          if (sum === out.cents && (!found || end > found.end)) found = { start, end };
        }
      }
      if (found) {
        set(out.id, "settlement", lines[found.start]?.id ?? null);
        // Le righe della carta restano spese; si ricorda solo dove riparte il prossimo estratto.
        settledUpTo.set(card.id, found.end + 1);
        break;
      }
    }
  }

  // 4. Movimenti la cui altra metà non è tra i conti caricati.
  const wallets = accounts.filter((a) => a.kind === "wallet");
  const isMovement = (t: RecTransaction) => {
    // Una riga di Revolut che cita Revolut (es. il canone) non è una ricarica.
    const wallet = WALLET_HINT.exec(t.description)?.[1]?.toLowerCase();
    const ownName = accountById.get(t.accountId)?.name.toLowerCase() ?? "";
    return (
      MOVEMENT_HINT.test(t.description) ||
      (wallet !== undefined && !ownName.includes(wallet)) ||
      wallets.some((w) => w.id !== t.accountId && mentions(t, w.id))
    );
  };
  for (const out of outflows()) {
    if (CARD_HINT.test(out.description)) set(out.id, "settlement");
    else if (isMovement(out)) set(out.id, "transfer");
  }

  // 5. Scontrini, ognuno al massimo per una spesa: il più vicino nel tempo.
  const usedReceipts = new Set<string>();
  const receiptsByCents = new Map<number, RecReceipt[]>();
  for (const r of receipts) {
    const list = receiptsByCents.get(r.cents);
    if (list) list.push(r);
    else receiptsByCents.set(r.cents, [r]);
  }
  for (const out of outflows()) {
    let best: RecReceipt | null = null;
    let bestGap = Infinity;
    for (const r of receiptsByCents.get(-out.cents) ?? []) {
      if (usedReceipts.has(r.id)) continue;
      const delta = day(out.date) - day(r.date); // banca dopo lo scontrino: delta positivo
      if (delta > RECEIPT_DAYS_BEFORE || delta < -RECEIPT_DAYS_AFTER) continue;
      if (Math.abs(delta) < bestGap) {
        best = r;
        bestGap = Math.abs(delta);
      }
    }
    if (best) {
      usedReceipts.add(best.id);
      result.set(out.id, { kind: "covered", relatedId: null, receiptId: best.id });
    } else set(out.id, "expense");
  }

  for (const t of sorted) if (free(t)) set(t.id, "income");
  return result;
}
