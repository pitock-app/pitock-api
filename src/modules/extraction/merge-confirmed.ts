import type { ExtractionFields, ExtractionWithItems, ItemFields } from "./extractions.repo.js";

const FIELD_KEYS = [
  "merchantName",
  "merchantBrand",
  "merchantVat",
  "merchantAddress",
  "purchasedAt",
  "currency",
  "total",
  "taxTotal",
  "paymentMethod",
  "category",
  "avoidability",
  "notes",
] as const satisfies readonly (keyof ExtractionFields)[];

const ITEM_KEYS = [
  "quantity",
  "unitPrice",
  "amount",
  "vatRate",
  "category",
  "avoidability",
] as const;
/** Descrizione normalizzata, marca e formato descrivono lo stesso prodotto: si prendono insieme. */
const PRODUCT_KEYS = ["normalizedName", "brand", "size", "sizeUnit"] as const;

const has = (v: unknown) => v !== null && v !== undefined && v !== "";
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Le correzioni dell'utente vincono sempre: ogni campo che ha un valore resta suo, il modello
 * compila solo i vuoti. Le righe sono quelle dell'utente (niente righe eliminate che tornano,
 * niente righe nuove del modello); il modello completa i campi vuoti di quelle che riconosce
 * dalla descrizione.
 * shortcut: un campo svuotato di proposito si distingue da uno mai compilato solo se si
 * traccia ogni modifica; qui viene ricompilato dal modello.
 */
export function mergeConfirmed(
  model: { fields: ExtractionFields; items: ItemFields[] },
  confirmed: ExtractionWithItems,
): { fields: ExtractionFields; items: ItemFields[] } {
  const fields: ExtractionFields = { ...model.fields };
  for (const k of FIELD_KEYS) {
    if (has(confirmed[k])) (fields as Record<string, unknown>)[k] = confirmed[k];
  }

  const pool = [...model.items];
  const items = confirmed.items.map((u): ItemFields => {
    const at = pool.findIndex((m) => norm(m.description) === norm(u.description));
    const m = at >= 0 ? pool.splice(at, 1)[0] : undefined;
    const out: ItemFields = {
      description: u.description,
      quantity: u.quantity,
      unitPrice: u.unitPrice,
      amount: u.amount,
      vatRate: u.vatRate,
      category: u.category,
      avoidability: u.avoidability,
      normalizedName: u.normalizedName,
      brand: u.brand,
      size: u.size,
      sizeUnit: u.sizeUnit,
    };
    if (!m) return out;
    for (const k of ITEM_KEYS) if (!has(u[k])) (out as Record<string, unknown>)[k] = m[k];
    if (PRODUCT_KEYS.every((k) => !has(u[k]))) {
      for (const k of PRODUCT_KEYS) (out as Record<string, unknown>)[k] = m[k];
    }
    return out;
  });
  return { fields, items };
}

/** Dati confermati da mostrare al modello: solo ciò che serve a riconoscere e completare. */
export function confirmedForPrompt(c: ExtractionWithItems) {
  return {
    merchant_name: c.merchantName,
    purchased_at: c.purchasedAt?.toISOString() ?? null,
    currency: c.currency,
    total: c.total,
    tax_total: c.taxTotal,
    payment_method: c.paymentMethod,
    category: c.category,
    items: c.items.map((i) => ({
      description: i.description,
      quantity: i.quantity,
      unit_price: i.unitPrice,
      amount: i.amount,
      vat_rate: i.vatRate,
      category: i.category,
    })),
  };
}
