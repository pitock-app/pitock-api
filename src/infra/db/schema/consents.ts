import { pgEnum, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { userIdColumn } from "./common.js";

export const consentKind = pgEnum("consent_kind", ["terms", "health"]);

/** Registro dei consensi (art. 7.1 GDPR). Solo inserimento; sparisce con l'utente. */
export const userConsents = pgTable(
  "user_consents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userIdColumn(),
    kind: consentKind("kind").notNull(),
    version: text("version").notNull(),
    /** Momento dichiarato dal client nei metadati. */
    givenAt: timestamp("given_at", { withTimezone: true }).notNull(),
    /** Momento in cui il server lo ha registrato. */
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    source: text("source").notNull(),
  },
  (t) => [unique("user_consents_user_kind_version_uq").on(t.userId, t.kind, t.version)],
);
