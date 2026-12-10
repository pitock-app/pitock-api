import { z } from "zod";

const Iso = z.iso.datetime({ offset: true });
const Metadata = z.object({
  consent_version: z.string().min(1).max(32),
  terms_accepted_at: Iso.optional(),
  health_consent_at: Iso.optional(),
  consent_at: Iso.optional(),
});

export interface ConsentRecord {
  kind: "terms" | "health";
  version: string;
  givenAt: Date;
  source: "signup_metadata";
}

/**
 * Da `user_metadata` ai consensi da registrare. Nuovo formato: un timestamp per tipo;
 * vecchio formato: `consent_at` vale per entrambi. Metadati assenti o malformati: nessun record.
 */
export function consentRecords(metadata: unknown): ConsentRecord[] {
  const m = Metadata.safeParse(metadata);
  if (!m.success) return [];
  const { consent_version: version, terms_accepted_at, health_consent_at, consent_at } = m.data;
  const isNew = terms_accepted_at !== undefined || health_consent_at !== undefined;
  const out: ConsentRecord[] = [];
  const add = (kind: ConsentRecord["kind"], at: string | undefined) => {
    if (at) out.push({ kind, version, givenAt: new Date(at), source: "signup_metadata" });
  };
  add("terms", isNew ? terms_accepted_at : consent_at);
  add("health", isNew ? health_consent_at : consent_at);
  return out;
}
