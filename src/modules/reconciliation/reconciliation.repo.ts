import { and, asc, count, eq, gte, isNotNull, isNull, lt, lte, max, min, sql } from "drizzle-orm";
import type { Db } from "../../infra/db/client.js";
import {
  bankAccounts,
  bankTransactions,
  extractions,
  receiptsRaw,
} from "../../infra/db/schema/index.js";
import { localWhen } from "../stats/stats.repo.js";
import type { AccountKind } from "./reconcile.js";

export interface NewTransaction {
  bookedOn: string;
  amount: number;
  description: string;
}

/** Date YYYY-MM-DD, entrambe incluse. */
export interface DayRange {
  from: string;
  to: string;
}

const localDay = sql<string>`to_char(${localWhen}, 'YYYY-MM-DD')`;

/** Conti, movimenti e scontrini per la riconciliazione: ogni query filtra per `userId`. */
export function createReconciliationRepo(db: Db) {
  return {
    async listAccounts(userId: string) {
      return db
        .select({
          id: bankAccounts.id,
          name: bankAccounts.name,
          kind: bankAccounts.kind,
          createdAt: bankAccounts.createdAt,
          transactionCount: count(bankTransactions.id),
          firstDate: min(bankTransactions.bookedOn),
          lastDate: max(bankTransactions.bookedOn),
        })
        .from(bankAccounts)
        .leftJoin(
          bankTransactions,
          and(eq(bankTransactions.accountId, bankAccounts.id), eq(bankTransactions.userId, userId)),
        )
        .where(eq(bankAccounts.userId, userId))
        .groupBy(bankAccounts.id)
        .orderBy(asc(bankAccounts.createdAt), asc(bankAccounts.name));
    },

    async findAccount(userId: string, id: string) {
      const [row] = await db
        .select()
        .from(bankAccounts)
        .where(and(eq(bankAccounts.userId, userId), eq(bankAccounts.id, id)));
      return row ?? null;
    },

    async findAccountByName(userId: string, name: string) {
      const [row] = await db
        .select({ id: bankAccounts.id })
        .from(bankAccounts)
        .where(and(eq(bankAccounts.userId, userId), eq(bankAccounts.name, name)));
      return row ?? null;
    },

    async createAccount(userId: string, name: string, kind: AccountKind) {
      const [row] = await db.insert(bankAccounts).values({ userId, name, kind }).returning();
      if (!row) throw new Error("insert bank_accounts senza risultato");
      return row;
    },

    /** Cancella il conto e, a cascata, i suoi movimenti. */
    async deleteAccount(userId: string, id: string): Promise<boolean> {
      const rows = await db
        .delete(bankAccounts)
        .where(and(eq(bankAccounts.userId, userId), eq(bankAccounts.id, id)))
        .returning({ id: bankAccounts.id });
      return rows.length > 0;
    },

    /** Movimenti già presenti sul conto nelle date dell'import, per non contarli due volte. */
    async accountTransactions(userId: string, accountId: string, range: DayRange) {
      return db
        .select({
          bookedOn: bankTransactions.bookedOn,
          amount: bankTransactions.amount,
          description: bankTransactions.description,
        })
        .from(bankTransactions)
        .where(
          and(
            eq(bankTransactions.userId, userId),
            eq(bankTransactions.accountId, accountId),
            gte(bankTransactions.bookedOn, range.from),
            lte(bankTransactions.bookedOn, range.to),
          ),
        );
    },

    async insertTransactions(userId: string, accountId: string, rows: NewTransaction[]) {
      if (rows.length === 0) return;
      await db.insert(bankTransactions).values(rows.map((r) => ({ ...r, userId, accountId })));
    },

    async transactions(userId: string, range: DayRange) {
      return db
        .select({
          id: bankTransactions.id,
          accountId: bankTransactions.accountId,
          bookedOn: bankTransactions.bookedOn,
          amount: bankTransactions.amount,
          description: bankTransactions.description,
          category: bankTransactions.category,
          counterparty: bankTransactions.counterparty,
          avoidability: bankTransactions.avoidability,
        })
        .from(bankTransactions)
        .where(
          and(
            eq(bankTransactions.userId, userId),
            gte(bankTransactions.bookedOn, range.from),
            lte(bankTransactions.bookedOn, range.to),
          ),
        )
        .orderBy(asc(bankTransactions.bookedOn), asc(bankTransactions.id));
    },

    /** Descrizioni distinte delle uscite non ancora classificate, dalle più recenti. */
    async uncategorizedDescriptions(userId: string, limit: number): Promise<string[]> {
      const rows = await db
        .select({ description: bankTransactions.description })
        .from(bankTransactions)
        .where(
          and(
            eq(bankTransactions.userId, userId),
            lt(bankTransactions.amount, 0),
            isNull(bankTransactions.category),
          ),
        )
        .groupBy(bankTransactions.description)
        .orderBy(sql`max(${bankTransactions.bookedOn}) desc`)
        .limit(limit);
      return rows.map((r) => r.description);
    },

    /** Stessa descrizione, stessa classificazione: vale per tutte le uscite non classificate. */
    /** Evitabilità di un movimento; false se il movimento non è dell'utente. */
    async setAvoidability(userId: string, id: string, value: string | null) {
      const rows = await db
        .update(bankTransactions)
        .set({ avoidability: value })
        .where(and(eq(bankTransactions.userId, userId), eq(bankTransactions.id, id)))
        .returning({ id: bankTransactions.id });
      return rows.length > 0;
    },

    /** Categoria o esercente di un movimento corretti dall'utente; false se non è suo. */
    async setFields(
      userId: string,
      id: string,
      fields: { category?: string; counterparty?: string },
    ) {
      const rows = await db
        .update(bankTransactions)
        .set(fields)
        .where(and(eq(bankTransactions.userId, userId), eq(bankTransactions.id, id)))
        .returning({ id: bankTransactions.id });
      return rows.length > 0;
    },

    async deleteTransaction(userId: string, id: string) {
      const rows = await db
        .delete(bankTransactions)
        .where(and(eq(bankTransactions.userId, userId), eq(bankTransactions.id, id)))
        .returning({ id: bankTransactions.id });
      return rows.length > 0;
    },

    async setCategories(
      userId: string,
      rows: { description: string; category: string; counterparty: string | null }[],
    ) {
      await db.transaction(async (tx) => {
        for (const r of rows) {
          await tx
            .update(bankTransactions)
            .set({ category: r.category, counterparty: r.counterparty })
            .where(
              and(
                eq(bankTransactions.userId, userId),
                eq(bankTransactions.description, r.description),
                lt(bankTransactions.amount, 0),
                isNull(bankTransactions.category),
              ),
            );
        }
      });
    },

    /** Scontrini estratti con totale, per data locale (acquisto o, se manca, caricamento). */
    async receipts(userId: string, range: DayRange) {
      return db
        .select({
          id: receiptsRaw.id,
          date: localDay,
          total: extractions.total,
          merchantName: sql<
            string | null
          >`coalesce(${extractions.merchantBrand}, ${extractions.merchantName})`,
        })
        .from(receiptsRaw)
        .innerJoin(
          extractions,
          and(
            eq(extractions.receiptId, receiptsRaw.id),
            eq(extractions.userId, userId),
            eq(extractions.isCurrent, true),
          ),
        )
        .where(
          and(
            eq(receiptsRaw.userId, userId),
            eq(receiptsRaw.status, "extracted"),
            isNotNull(extractions.total),
            gte(localDay, range.from),
            lte(localDay, range.to),
          ),
        );
    },
  };
}

export type ReconciliationRepo = ReturnType<typeof createReconciliationRepo>;
