import {
  date,
  foreignKey,
  index,
  numeric,
  pgEnum,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, userIdColumn } from "./common.js";

/**
 * Tipo di conto, usato dalla riconciliazione: solo le `credit_card` vengono saldate
 * con un unico addebito mensile su un altro conto.
 */
export const bankAccountKind = pgEnum("bank_account_kind", ["bank", "credit_card", "wallet"]);

/** Conti dell'utente (banca, carta di credito, Revolut, PayPal, …) di cui carica i movimenti. */
export const bankAccounts = pgTable(
  "bank_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userIdColumn(),
    name: text("name").notNull(),
    kind: bankAccountKind("kind").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("bank_accounts_user_name_uq").on(t.userId, t.name),
    // Destinazione della FK composta dei movimenti: un movimento non può finire sul conto di un altro.
    unique("bank_accounts_id_user_uq").on(t.id, t.userId),
  ],
);

/** Movimenti importati dai CSV: importo con segno, negativo = uscita. */
export const bankTransactions = pgTable(
  "bank_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userIdColumn(),
    accountId: uuid("account_id").notNull(),
    bookedOn: date("booked_on", { mode: "string" }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 2, mode: "number" }).notNull(),
    description: text("description").notNull(),
    /** Categoria delle uscite, scelta dal modello; null finché non sono classificate. */
    category: text("category"),
    /** Nome pulito dell'esercente ("Esselunga"), dal modello; null se non è un esercente. */
    counterparty: text("counterparty"),
    /** Evitabilità scelta dall'utente in dashboard; null se non indicata. */
    avoidability: text("avoidability"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.accountId, t.userId],
      foreignColumns: [bankAccounts.id, bankAccounts.userId],
      name: "bank_transactions_account_user_fk",
    }).onDelete("cascade"),
    index("bank_transactions_user_booked_idx").on(t.userId, t.bookedOn),
    index("bank_transactions_account_idx").on(t.accountId),
  ],
);
