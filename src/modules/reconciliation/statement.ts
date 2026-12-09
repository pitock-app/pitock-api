import * as XLSX from "xlsx";

/**
 * Lettura degli estratti conto (CSV, Markdown, Excel) senza un formato fisso: le colonne si
 * riconoscono dall'intestazione (UniCredit, Revolut, PayPal, Satispay, …) o dal contenuto.
 * I PDF non passano da qui: li legge il modello (`statement-pdf.ts`).
 */

export interface ParsedTransaction {
  /** YYYY-MM-DD */
  date: string;
  /** In centesimi, con segno: negativo = uscita. */
  cents: number;
  description: string;
}

export interface CsvImport {
  transactions: ParsedTransaction[];
  /** Righe senza data o importo leggibili, oppure rifiutate/annullate. */
  skipped: number;
  /** Intestazioni usate, per mostrare all'utente cosa è stato letto. */
  columns: { date: string; amount: string; description: string[] };
}

export class CsvFormatError extends Error {}

const DESCRIPTION_MAX = 500;
/** Le righe di preambolo (intestatario, IBAN, …) prima dell'intestazione vera. */
const HEADER_SEARCH_ROWS = 30;

function detectDelimiter(text: string): string {
  const sample = text.split(/\r?\n/, 20).join("\n");
  const counts = [";", ",", "\t", "|"].map((d) => [d, sample.split(d).length] as const);
  return counts.reduce((best, c) => (c[1] > best[1] ? c : best))[0];
}

/** CSV con campi tra virgolette (anche con separatori e a capo dentro) e virgolette raddoppiate. */
export function parseCsvRecords(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(src);
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i);
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      records.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  row.push(field);
  records.push(row);
  return records.filter((r) => r.some((c) => c.trim() !== ""));
}

/**
 * Importo in formato italiano ("-1.234,56") o inglese ("-1,234.56"), con o senza "€".
 * Un solo separatore seguito da gruppi di 3 cifre vale come migliaia ("1.234" = 1234).
 */
export function parseAmountCents(input: string): number | null {
  let text = input.replace(/\s|€|eur/gi, "").replace(/^\+/, "");
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (text.endsWith("-")) {
    negative = true;
    text = text.slice(0, -1);
  }
  if (!/^-?[\d.,]*\d[\d.,]*$/.test(text)) return null;
  const comma = text.lastIndexOf(",");
  const dot = text.lastIndexOf(".");
  let normalized: string;
  if (comma >= 0 && dot >= 0) {
    normalized = comma > dot ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");
  } else {
    const sep = comma >= 0 ? "," : dot >= 0 ? "." : null;
    const thousands = sep && new RegExp(`^-?\\d{1,3}(\\${sep}\\d{3})+$`).test(text);
    normalized = !sep ? text : thousands ? text.split(sep).join("") : text.replace(sep, ".");
  }
  const value = Number(normalized);
  if (!Number.isFinite(value)) return null;
  const cents = Math.round(value * 100);
  return negative ? -Math.abs(cents) : cents;
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Data ISO ("2026-12-01", anche con l'ora) o europea ("01/12/2026", "1-12-26", "01.12.2026").
 * shortcut: "03/04/2026" è sempre giorno/mese; riconoscere il formato mese/giorno dai dati se servirà.
 */
export function parseDate(input: string): string | null {
  const text = input.trim();
  let y: number, m: number, d: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  const eu = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?!\d)/.exec(text);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (eu) {
    [d, m, y] = [Number(eu[1]), Number(eu[2]), Number(eu[3])];
    if (y < 100) y += 2000;
  } else return null;
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d)
    return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

const norm = (h: string) =>
  h
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

const DATE_HEADER = /\b(data|date|giorno|day)\b|^data/;
const VALUE_DATE_HEADER = /valuta|value/;
const AMOUNT_HEADER = /importo|amount|\bnetto\b|\bnet\b|lordo|gross|valore|\btotale?\b/;
const NOT_AMOUNT_HEADER = /fee|commission|tariffa|saldo|balance|valuta|currency|divisa/;
const DEBIT_HEADER = /addebit|uscit|\bdare\b|debit|prelev|\bspes[ae]\b/;
const CREDIT_HEADER = /accredit|entrat|\bavere\b|credit|versament/;
const DESCRIPTION_HEADER =
  /descri|causale|\bnome\b|\bname\b|merchant|esercente|beneficiar|dettagl|controparte|counterpart|\bnote\b|\btipo\b|\btype\b|operazione|riferimento|reference/;
const STATUS_HEADER = /^(stato|state|status)$/;
const REJECTED_STATUS = /declin|revert|rifiut|annull|respint|fail|cancel|stornat/;

/** Prima riga che sembra un'intestazione con una colonna data: salta il preambolo delle banche. */
function findHeaderRow(records: string[][]): number {
  const limit = Math.min(records.length, HEADER_SEARCH_ROWS);
  for (let i = 0; i < limit; i++) {
    const cells = (records[i] ?? []).map(norm);
    if (cells.filter((c) => c !== "").length >= 2 && cells.some((c) => DATE_HEADER.test(c)))
      return i;
  }
  return 0;
}

/** Colonna in cui almeno l'80% dei valori non vuoti supera `test`. */
function columnByContent(
  rows: string[][],
  width: number,
  test: (v: string) => boolean,
  exclude: Set<number>,
) {
  for (let c = 0; c < width; c++) {
    if (exclude.has(c)) continue;
    const values = rows.map((r) => (r[c] ?? "").trim()).filter((v) => v !== "");
    if (values.length > 0 && values.filter(test).length / values.length >= 0.8) return c;
  }
  return -1;
}

/** Testo CSV o tabella Markdown. */
export const readStatement = (text: string) => readRecords(textRecords(text));

/** Righe già divise in celle (CSV, Markdown o foglio di calcolo) → movimenti. */
export function readRecords(records: string[][]): CsvImport {
  const headerIndex = findHeaderRow(records);
  const headers = records[headerIndex] ?? [];
  const rows = records.slice(headerIndex + 1);
  if (headers.length < 2 || rows.length === 0)
    throw new CsvFormatError("Nessun movimento nel file");
  const h = headers.map(norm);
  const find = (re: RegExp, exclude: (s: string) => boolean = () => false) =>
    h.findIndex((s) => re.test(s) && !exclude(s));

  const used = new Set<number>();
  let dateCol = find(DATE_HEADER, (s) => VALUE_DATE_HEADER.test(s));
  if (dateCol < 0) dateCol = find(DATE_HEADER);
  if (dateCol < 0) dateCol = columnByContent(rows, h.length, (v) => parseDate(v) !== null, used);
  if (dateCol < 0) throw new CsvFormatError("Colonna della data non trovata");
  used.add(dateCol);

  let amountCol = find(AMOUNT_HEADER, (s) => NOT_AMOUNT_HEADER.test(s) || DATE_HEADER.test(s));
  let debitCol = -1;
  let creditCol = -1;
  if (amountCol < 0) {
    debitCol = find(DEBIT_HEADER);
    creditCol = find(CREDIT_HEADER, (s) => DEBIT_HEADER.test(s));
    if (debitCol < 0 || creditCol < 0) {
      debitCol = creditCol = -1;
      amountCol = columnByContent(rows, h.length, (v) => parseAmountCents(v) !== null, used);
    }
  }
  if (amountCol < 0 && debitCol < 0) throw new CsvFormatError("Colonna dell'importo non trovata");
  for (const c of [amountCol, debitCol, creditCol]) if (c >= 0) used.add(c);

  const statusCol = find(STATUS_HEADER);
  if (statusCol >= 0) used.add(statusCol);
  let descriptionCols = h.flatMap((s, i) =>
    !used.has(i) && DESCRIPTION_HEADER.test(s) ? [i] : [],
  );
  if (descriptionCols.length === 0) {
    // Ripiego: la colonna di testo più lunga.
    const lengths = h.map((_, c) =>
      used.has(c) ? -1 : rows.reduce((sum, r) => sum + (r[c]?.trim().length ?? 0), 0),
    );
    const longest = lengths.indexOf(Math.max(...lengths));
    descriptionCols = longest >= 0 && (lengths[longest] ?? 0) > 0 ? [longest] : [];
  }

  const transactions: ParsedTransaction[] = [];
  let skipped = 0;
  for (const r of rows) {
    const date = parseDate(r[dateCol] ?? "");
    let cents: number | null;
    if (amountCol >= 0) cents = parseAmountCents(r[amountCol] ?? "");
    else {
      const debit = parseAmountCents(r[debitCol] ?? "");
      const credit = parseAmountCents(r[creditCol] ?? "");
      cents = debit === null && credit === null ? null : (credit ?? 0) - Math.abs(debit ?? 0);
    }
    const status = statusCol >= 0 ? norm(r[statusCol] ?? "") : "";
    if (!date || cents === null || cents === 0 || REJECTED_STATUS.test(status)) {
      skipped++;
      continue;
    }
    const description = descriptionCols
      .map((c) => r[c]?.trim() ?? "")
      .filter((v) => v !== "")
      .join(" · ")
      .replace(/\s+/g, " ")
      .slice(0, DESCRIPTION_MAX);
    transactions.push({ date, cents, description });
  }
  if (transactions.length === 0) throw new CsvFormatError("Nessun movimento leggibile nel file");

  return {
    transactions,
    skipped,
    columns: {
      date: headers[dateCol] ?? "",
      amount:
        amountCol >= 0
          ? (headers[amountCol] ?? "")
          : `${headers[debitCol] ?? ""} / ${headers[creditCol] ?? ""}`,
      description: descriptionCols.map((c) => headers[c] ?? ""),
    },
  };
}

export type StatementFormat = "pdf" | "spreadsheet" | "text";

/** Formato dal contenuto (firma del file), poi dall'estensione: i nomi possono mentire. */
export function detectFormat(fileName: string, bytes: Uint8Array): StatementFormat {
  const head = Array.from(bytes.subarray(0, 8));
  const starts = (sig: number[]) => sig.every((b, i) => head[i] === b);
  if (starts([0x25, 0x50, 0x44, 0x46])) return "pdf"; // %PDF
  if (starts([0x50, 0x4b, 0x03, 0x04])) return "spreadsheet"; // zip: xlsx
  if (starts([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "spreadsheet"; // OLE: xls
  if (/\.pdf$/i.test(fileName)) return "pdf";
  // .xls può essere anche HTML o testo travestito: SheetJS li legge tutti.
  if (/\.(xlsx|xls|ods)$/i.test(fileName)) return "spreadsheet";
  return "text";
}

/** Le banche italiane esportano spesso in Windows-1252: senza ripiego le accentate diventano "�". */
export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const MD_SEPARATOR = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;

/** Tabella Markdown (`| Data | Importo |`) se c'è, altrimenti CSV. */
export function textRecords(text: string): string[][] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const table = lines.filter((l) => l.startsWith("|") && !MD_SEPARATOR.test(l));
  if (table.length >= 2) {
    return table.map((l) =>
      l
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split(/(?<!\\)\|/)
        .map((c) =>
          c
            .replace(/\\\|/g, "|")
            .replace(/\*\*|__|`/g, "")
            .trim(),
        ),
    );
  }
  return parseCsvRecords(text);
}

const pad2 = (n: number) => String(n).padStart(2, "0");

function cellText(v: unknown): string {
  if (v instanceof Date) {
    // SheetJS crea le date a mezzanotte locale, a volte con qualche secondo di scarto.
    const d = new Date(v.getTime() + 60_000);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : v.toFixed(2);
  return typeof v === "string" ? v : typeof v === "boolean" ? String(v) : "";
}

/** Foglio con più righe di un file Excel (xlsx, xls, ods), con date e numeri già normalizzati. */
export function spreadsheetRecords(bytes: Uint8Array): string[][] {
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(bytes, { type: "array", cellDates: true, dense: true });
  } catch {
    throw new CsvFormatError("File Excel non leggibile");
  }
  let best: string[][] = [];
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name];
    if (!sheet) continue;
    const rows = XLSX.utils
      .sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: "" })
      .map((r) => r.map(cellText))
      .filter((r) => r.some((c) => c.trim() !== ""));
    if (rows.length > best.length) best = rows;
  }
  return best;
}
