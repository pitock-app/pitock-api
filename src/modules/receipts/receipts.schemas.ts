import { z } from "@hono/zod-openapi";
import { PROVIDERS } from "../../config/env.js";
import { ALLOWED_MIME_TYPES } from "../../shared/files.js";
import { IsoDateInput } from "../../shared/openapi.js";
import { PaginationQuery } from "../../shared/pagination.js";
import {
  CategorySchema,
  AvoidabilitySchema,
  NullableAvoidability,
  NullableCategory,
  NullablePaymentMethod,
  PaymentMethodSchema,
  SIZE_UNITS,
} from "../extraction/extraction.schema.js";
import { EXTRACTION_ERROR_CODES } from "../extraction/extraction-errors.js";

export const ReceiptSource = z.enum(["camera", "file", "manual"]).openapi("ReceiptSource");
export const ReceiptStatus = z
  .enum(["pending_upload", "uploaded", "processing", "extracted", "failed"])
  .openapi("ReceiptStatus");
export const ReviewSchema = z.enum(["attention", "ok"]).openapi("Review", {
  description:
    "attention = da controllare (giallo: confidenza bassa, righe diverse dal totale o dati mancanti); ok = verde",
});
export const MimeTypeSchema = z.enum(ALLOWED_MIME_TYPES).openapi("MimeType");

const MAX_AMOUNT = 9_999_999_999.99;
const amount = () => z.number().min(-MAX_AMOUNT).max(MAX_AMOUNT);
const text = (max: number) => z.string().trim().min(1).max(max);
const currency = () =>
  z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .transform((v) => v.toUpperCase())
    .openapi({ example: "EUR" });

// ---- upload ----

export const UploadUrlBody = z
  .object({
    source: z.enum(["camera", "file"]),
    sha256: z
      .string()
      .regex(/^[A-Fa-f0-9]{64}$/)
      .transform((v) => v.toLowerCase()),
    mimeType: MimeTypeSchema,
    sizeBytes: z.number().int().positive(),
    capturedAt: IsoDateInput.optional(),
    originalFilename: text(255).optional(),
  })
  .openapi("UploadUrlInput");

export const UploadUrlResponse = z
  .object({
    receiptId: z.uuid(),
    path: z.string(),
    uploadUrl: z.url(),
    token: z.string(),
    expiresAt: z.iso.datetime(),
  })
  .openapi("UploadUrl");

export const CompleteResponse = z
  .object({ status: z.literal("uploaded") })
  .openapi("UploadAccepted");

// ---- manuale ----

const SizeUnit = z.enum(SIZE_UNITS).openapi("SizeUnit");

const ItemInput = z.object({
  description: text(500),
  quantity: z.number().min(-9_999_999).max(9_999_999).optional(),
  unitPrice: amount().optional(),
  amount: amount().optional(),
  vatRate: z.number().min(0).max(100).optional(),
  category: CategorySchema.optional(),
  normalizedName: text(200).nullable().optional().openapi({
    description: "Nome del prodotto senza marca né formato; il client lo rimanda invariato",
  }),
  brand: text(100).nullable().optional(),
  size: z.number().positive().max(9_999_999).nullable().optional(),
  sizeUnit: z.union([SizeUnit, z.null()]).optional(),
  avoidability: z.union([AvoidabilitySchema, z.null()]).optional(),
});
export type ItemInput = z.infer<typeof ItemInput>;

export const AvoidabilityPatch = z
  .object({
    target: z.enum(["item", "receipt", "bank"]).openapi({
      description:
        "item = riga di uno scontrino; receipt = scontrino nel complesso (estrazione corrente); bank = movimento di un conto",
    }),
    id: z.uuid().openapi({ description: "Id della riga, dello scontrino o del movimento" }),
    avoidability: NullableAvoidability,
  })
  .openapi("AvoidabilityPatch");
export type AvoidabilityPatch = z.infer<typeof AvoidabilityPatch>;

export const EntryParams = z.object({
  target: z.enum(["item", "receipt", "bank"]).openapi({
    param: { name: "target", in: "path" },
    description:
      "item = riga di uno scontrino; receipt = scontrino nel complesso (estrazione corrente); bank = movimento di un conto",
  }),
  id: z.uuid().openapi({ param: { name: "id", in: "path" } }),
});
export type EntryParams = z.infer<typeof EntryParams>;

export const EntryPatch = z
  .object({
    category: CategorySchema.optional(),
    merchantName: text(200)
      .optional()
      .openapi({ description: "Solo per receipt e bank: diventa anche l'insegna" }),
  })
  .refine((p) => p.category !== undefined || p.merchantName !== undefined, {
    message: "Indica almeno un campo",
  })
  .openapi("EntryPatch");
export type EntryPatch = z.infer<typeof EntryPatch>;

export const ManualReceiptInput = z
  .object({
    merchantName: text(200),
    merchantBrand: text(100).optional(),
    merchantVat: text(32).optional(),
    purchasedAt: IsoDateInput,
    currency: currency().optional(),
    total: amount(),
    taxTotal: amount().optional(),
    paymentMethod: PaymentMethodSchema,
    category: CategorySchema,
    avoidability: AvoidabilitySchema.optional(),
    notes: z.string().max(2000).optional(),
    items: z.array(ItemInput).max(500).optional(),
  })
  .openapi("ManualReceiptInput");

export type ManualReceiptInput = z.infer<typeof ManualReceiptInput>;

// ---- dettaglio ----

export const Receipt = z
  .object({
    id: z.uuid(),
    source: ReceiptSource,
    status: ReceiptStatus,
    originalFilename: z.string().nullable(),
    sha256: z.string().nullable(),
    mimeType: z.string().nullable(),
    sizeBytes: z.number().int().nullable(),
    capturedAt: z.iso.datetime().nullable(),
    errorCode: z
      .string()
      .nullable()
      .openapi({
        description: `Motivo del fallimento quando status=failed. Valori attuali: ${EXTRACTION_ERROR_CODES.join(", ")}.`,
        example: "NOT_A_RECEIPT",
      }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi("Receipt");

export const ReceiptItem = z
  .object({
    id: z.uuid(),
    position: z.number().int(),
    description: z.string(),
    quantity: z.number().nullable(),
    unitPrice: z.number().nullable(),
    amount: z.number().nullable(),
    vatRate: z.number().nullable(),
    category: NullableCategory,
    normalizedName: z.string().nullable().openapi({
      description:
        'Nome del prodotto senza marca né formato ("Latte intero"), per confrontare gli acquisti',
    }),
    brand: z.string().nullable(),
    size: z.number().nullable().openapi({ description: "Formato della confezione, in `sizeUnit`" }),
    sizeUnit: z.union([SizeUnit, z.null()]),
    avoidability: NullableAvoidability,
  })
  .openapi("ReceiptItem");

export const ExtractionDetail = z
  .object({
    id: z.uuid(),
    receiptId: z.uuid(),
    method: z.enum(["llm", "manual"]),
    provider: z.string().nullable(),
    model: z.string().nullable(),
    keySource: z.enum(["platform", "user"]).nullable(),
    promptVersion: z.string().nullable(),
    merchantName: z.string().nullable(),
    merchantBrand: z.string().nullable().openapi({
      description: 'Insegna del negozio ("Lidl", "IN\'s"), distinta dalla ragione sociale',
    }),
    merchantVat: z.string().nullable(),
    merchantAddress: z.string().nullable(),
    purchasedAt: z.iso.datetime().nullable(),
    currency: z.string(),
    total: z.number().nullable(),
    taxTotal: z.number().nullable(),
    paymentMethod: NullablePaymentMethod,
    category: NullableCategory,
    avoidability: NullableAvoidability,
    confidence: z.number().nullable(),
    notes: z.string().nullable(),
    isCurrent: z.boolean(),
    editedByUser: z.boolean(),
    userConfirmedAt: z.iso.datetime().nullable().openapi({
      description: "Quando l'utente ha confermato i dati con salvataggio e rilancio riuscito",
    }),
    review: ReviewSchema,
    createdAt: z.iso.datetime(),
    items: z.array(ReceiptItem),
  })
  .openapi("ExtractionDetail");

export const ReceiptDetail = z
  .object({
    receipt: Receipt,
    fileUrl: z.url().optional(),
    extraction: ExtractionDetail.optional(),
    items: z.array(ReceiptItem),
    usage: z
      .object({
        provider: z.string(),
        model: z.string(),
        totalTokens: z.number().int().nullable(),
        costUsd: z.number().nullable(),
      })
      .optional(),
  })
  .openapi("ReceiptDetail");

export const ExtractionHistory = z
  .object({ items: z.array(ExtractionDetail) })
  .openapi("ExtractionHistory");

// ---- lista ----

export const ReceiptListQuery = PaginationQuery.extend({
  from: IsoDateInput.optional(),
  to: IsoDateInput.optional(),
  status: ReceiptStatus.optional(),
  category: CategorySchema.optional(),
  source: ReceiptSource.optional(),
  q: z.string().trim().min(1).max(100).optional(),
});

export type ReceiptListQuery = z.infer<typeof ReceiptListQuery>;

export const ReceiptListItem = z
  .object({
    id: z.uuid(),
    source: ReceiptSource,
    status: ReceiptStatus,
    merchantName: z.string().nullable(),
    purchasedAt: z.iso.datetime().nullable(),
    total: z.number().nullable(),
    currency: z.string().nullable(),
    category: NullableCategory,
    review: ReviewSchema.optional().openapi({
      description: "Presente solo per scontrini extracted",
    }),
    thumbnailUrl: z.url().optional(),
    createdAt: z.iso.datetime(),
  })
  .openapi("ReceiptListItem");

export const ReceiptListResponse = z
  .object({ items: z.array(ReceiptListItem), nextCursor: z.string().nullable() })
  .openapi("ReceiptList");

// ---- modifica e rielaborazione ----

export const ExtractionPatch = z
  .object({
    merchantName: text(200).nullable(),
    merchantBrand: text(100).nullable(),
    merchantVat: text(32).nullable(),
    merchantAddress: text(500).nullable(),
    purchasedAt: IsoDateInput.nullable(),
    currency: currency(),
    total: amount().nullable(),
    taxTotal: amount().nullable(),
    paymentMethod: NullablePaymentMethod,
    category: NullableCategory,
    avoidability: NullableAvoidability,
    notes: z.string().max(2000).nullable(),
    items: z.array(ItemInput).max(500),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "nessun campo da modificare" })
  .openapi("ExtractionPatch");

export type ExtractionPatch = z.infer<typeof ExtractionPatch>;

export const ReextractBody = z
  .object({
    provider: z.enum(PROVIDERS).optional(),
    model: text(200).optional(),
    confirmCurrent: z.boolean().optional().openapi({
      description:
        "Il modello riceve l'estrazione corrente come dati confermati dall'utente, che prevalgono sempre; se riesce, lo scontrino diventa verde. Se fallisce lo scontrino resta extracted con errorCode.",
    }),
  })
  .openapi("ReextractInput");

export type ReextractBody = z.infer<typeof ReextractBody>;
