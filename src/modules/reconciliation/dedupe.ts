/**
 * Import incrementale di estratti che si sovrappongono: dei movimenti del file restano solo
 * quelli che il conto non ha già. Gli export dello stesso periodo possono differire nella
 * descrizione (formato, orario, PDF contro CSV) o di qualche giorno nella data (operazione
 * contro valuta), quindi il confronto non richiede descrizioni identiche.
 */

export interface DedupeRow {
  /** YYYY-MM-DD */
  date: string;
  cents: number;
  description: string;
}

/** Scarto massimo tra le date dello stesso movimento in due export diversi. */
export const DATE_TOLERANCE_DAYS = 3;

const GENERIC_WORDS = new Set([
  "pagamento",
  "carta",
  "card",
  "bonifico",
  "addebito",
  "accredito",
  "payment",
  "contactless",
  "mastercard",
  "visa",
  "presso",
  "favore",
  "vostro",
  "vostra",
  "vostri",
  "sepa",
  "operazione",
  "transfer",
  "card_payment",
]);

const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** Testo confrontabile: minuscolo, senza orari, codici e punteggiatura. */
export const normalizeDescription = (d: string) =>
  d
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Parole che identificano il movimento (esercente, controparte), senza quelle di rito. */
const keywords = (d: string) =>
  new Set(
    normalizeDescription(d)
      .split(" ")
      .filter((w) => w.length >= 4 && !/^\d+$/.test(w) && !GENERIC_WORDS.has(w)),
  );

const similar = (a: string, b: string) => {
  const na = normalizeDescription(a);
  const nb = normalizeDescription(b);
  if (na === nb || na === "" || nb === "") return true;
  const ka = keywords(a);
  for (const w of keywords(b)) if (ka.has(w)) return true;
  return false;
};

/**
 * Movimenti del file da inserire. Ogni movimento già presente ne "copre" al massimo uno del
 * file: stesso importo e, in ordine di preferenza, stessa data e descrizione, stessa data
 * (le righe uguali dello stesso giorno contano per numero), data vicina e descrizione simile.
 */
export function freshRows<T extends DedupeRow>(file: T[], existing: DedupeRow[]): T[] {
  const used = new Set<number>();
  const covered = new Set<number>();
  const passes: ((f: T, e: DedupeRow) => boolean)[] = [
    (f, e) =>
      f.date === e.date &&
      normalizeDescription(f.description) === normalizeDescription(e.description),
    (f, e) => f.date === e.date,
    (f, e) =>
      Math.abs(day(f.date) - day(e.date)) <= DATE_TOLERANCE_DAYS &&
      similar(f.description, e.description),
  ];
  for (const pass of passes) {
    file.forEach((f, i) => {
      if (covered.has(i)) return;
      const j = existing.findIndex((e, k) => !used.has(k) && e.cents === f.cents && pass(f, e));
      if (j < 0) return;
      used.add(j);
      covered.add(i);
    });
  }
  return file.filter((_, i) => !covered.has(i));
}
