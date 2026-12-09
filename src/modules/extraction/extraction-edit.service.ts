import type { QueuePort } from "../../ports/queue.port.js";
import { parseIsoInTimeZone } from "../../shared/dates.js";
import { AppError, notFound } from "../../shared/errors.js";
import { toExtraction, toItemFields } from "../receipts/receipts.mappers.js";
import type {
  AvoidabilityPatch,
  EntryParams,
  EntryPatch,
  ExtractionPatch,
} from "../receipts/receipts.schemas.js";
import type { ReconciliationRepo } from "../reconciliation/reconciliation.repo.js";
import type { ExtractionFields, ExtractionsRepo } from "./extractions.repo.js";

export interface ExtractionEditDeps {
  extractions: ExtractionsRepo;
  queue: QueuePort;
  bank: Pick<ReconciliationRepo, "setAvoidability" | "setFields" | "deleteTransaction">;
}

/** Correzione manuale di un'estrazione (sezione 6.3). */
export function createExtractionEditService(d: ExtractionEditDeps) {
  return {
    async update(userId: string, id: string, patch: ExtractionPatch) {
      const current = await d.extractions.findById(userId, id);
      if (!current) throw notFound("Estrazione");
      if (!current.isCurrent) {
        throw new AppError("INVALID_STATE", "Si può modificare solo l'estrazione corrente");
      }

      const { items, purchasedAt, ...rest } = patch;
      const fields: ExtractionFields = { ...rest };
      if (purchasedAt !== undefined) {
        const parsed = purchasedAt === null ? null : parseIsoInTimeZone(purchasedAt);
        if (purchasedAt !== null && !parsed)
          throw new AppError("VALIDATION_ERROR", "Data non valida");
        fields.purchasedAt = parsed;
      }
      const newItems = items?.map(toItemFields);

      const updated = await d.extractions.update(userId, id, fields, newItems);
      if (!updated) throw notFound("Estrazione");
      await d.queue.send("stats/recompute", { userId });
      return toExtraction(updated);
    },

    /** Cambia l'evitabilità di una voce dalla dashboard, senza toccare il resto. */
    async setAvoidability(userId: string, p: AvoidabilityPatch) {
      const done =
        p.target === "item"
          ? await d.extractions.setItemAvoidability(userId, p.id, p.avoidability)
          : p.target === "receipt"
            ? await d.extractions.setReceiptAvoidability(userId, p.id, p.avoidability)
            : await d.bank.setAvoidability(userId, p.id, p.avoidability);
      if (!done) throw notFound("Voce");
    },

    /** Corregge categoria o esercente di una voce dalla dashboard. */
    async updateEntry(userId: string, { target, id }: EntryParams, p: EntryPatch) {
      if (target === "item" && p.merchantName !== undefined) {
        throw new AppError("VALIDATION_ERROR", "L'esercente si cambia sullo scontrino");
      }
      const done =
        target === "item"
          ? await d.extractions.setItemCategory(userId, id, p.category as string)
          : target === "receipt"
            ? await d.extractions.setReceiptFields(userId, id, {
                category: p.category,
                // L'insegna vince nell'armonizzazione dei nomi: senza, la rinomina non si vedrebbe.
                merchantName: p.merchantName,
                merchantBrand: p.merchantName,
              })
            : await d.bank.setFields(userId, id, {
                category: p.category,
                counterparty: p.merchantName,
              });
      if (!done) throw notFound("Voce");
      await d.queue.send("stats/recompute", { userId });
    },

    /** Elimina una riga di scontrino o un movimento del conto (gli scontrini interi altrove). */
    async removeEntry(userId: string, target: "item" | "bank", id: string) {
      const done =
        target === "item"
          ? await d.extractions.deleteItem(userId, id)
          : await d.bank.deleteTransaction(userId, id);
      if (!done) throw notFound("Voce");
      await d.queue.send("stats/recompute", { userId });
    },
  };
}

export type ExtractionEditService = ReturnType<typeof createExtractionEditService>;
