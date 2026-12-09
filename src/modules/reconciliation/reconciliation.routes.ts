import { createRoute } from "@hono/zod-openapi";
import {
  commonErrors,
  DuplicateErrorResponse,
  ErrorResponse,
  IdParam,
  jsonResponse,
  notFoundError,
  security,
} from "../../shared/openapi.js";
import { createRouter } from "../../shared/router.js";
import {
  BankAccount,
  BankAccountInput,
  BankAccountList,
  CategorizeResult,
  ReconciliationQuery,
  ReconciliationResponse,
  StatementImportInput,
  StatementImportResult,
} from "./reconciliation.schemas.js";

const tags = ["reconciliation"];
const body = <T>(schema: T) => ({
  required: true,
  content: { "application/json": { schema } },
});

const listAccounts = createRoute({
  method: "get",
  path: "/v1/bank-accounts",
  tags,
  security,
  summary: "Conti dell'utente con numero e date dei movimenti caricati",
  responses: { 200: jsonResponse(BankAccountList, "Conti"), ...commonErrors },
});

const createAccount = createRoute({
  method: "post",
  path: "/v1/bank-accounts",
  tags,
  security,
  summary: "Crea un conto (banca, carta di credito, Revolut, PayPal, …)",
  request: { body: body(BankAccountInput) },
  responses: {
    201: jsonResponse(BankAccount, "Conto creato"),
    409: jsonResponse(DuplicateErrorResponse, "Esiste già un conto con questo nome"),
    ...commonErrors,
  },
});

const deleteAccount = createRoute({
  method: "delete",
  path: "/v1/bank-accounts/{id}",
  tags,
  security,
  summary: "Cancella il conto e tutti i suoi movimenti",
  request: { params: IdParam },
  responses: { 204: { description: "Cancellato" }, ...notFoundError, ...commonErrors },
});

const importStatement = createRoute({
  method: "post",
  path: "/v1/bank-accounts/{id}/import",
  tags,
  security,
  summary:
    "Importa i movimenti da CSV, Markdown, Excel o PDF; quelli già presenti non si duplicano",
  request: { params: IdParam, body: body(StatementImportInput) },
  responses: {
    200: jsonResponse(StatementImportResult, "Movimenti importati"),
    409: jsonResponse(ErrorResponse, "PDF: chiave AI dell'utente mancante"),
    415: jsonResponse(ErrorResponse, "PDF non supportato dal modello scelto"),
    422: jsonResponse(ErrorResponse, "PDF: chiave AI dell'utente non valida o senza credito"),
    502: jsonResponse(ErrorResponse, "PDF: provider AI non raggiungibile"),
    ...notFoundError,
    ...commonErrors,
  },
});

const categorize = createRoute({
  method: "post",
  path: "/v1/bank-accounts/categorize",
  tags,
  security,
  summary: "Classifica con l'IA categoria ed esercente delle uscite non ancora classificate",
  responses: {
    200: jsonResponse(CategorizeResult, "Uscite classificate"),
    409: jsonResponse(ErrorResponse, "Chiave AI dell'utente mancante"),
    422: jsonResponse(ErrorResponse, "Chiave AI dell'utente non valida o senza credito"),
    502: jsonResponse(ErrorResponse, "Provider AI non raggiungibile"),
    ...commonErrors,
  },
});

const reconciliation = createRoute({
  method: "get",
  path: "/v1/reconciliation",
  tags,
  security,
  summary:
    "Movimenti di tutti i conti riconciliati tra loro e con gli scontrini: ogni spesa contata una volta",
  request: { query: ReconciliationQuery },
  responses: {
    200: jsonResponse(ReconciliationResponse, "Riconciliazione del periodo"),
    ...commonErrors,
  },
});

export const reconciliationRoutes = () =>
  createRouter()
    .openapi(listAccounts, async (c) => {
      const res = await c.get("container").reconciliation.listAccounts(c.get("userId"));
      return c.json(res, 200);
    })
    .openapi(createAccount, async (c) => {
      const res = await c
        .get("container")
        .reconciliation.createAccount(c.get("userId"), c.req.valid("json"));
      return c.json(res, 201);
    })
    .openapi(deleteAccount, async (c) => {
      await c
        .get("container")
        .reconciliation.deleteAccount(c.get("userId"), c.req.valid("param").id);
      return c.body(null, 204);
    })
    .openapi(importStatement, async (c) => {
      const res = await c
        .get("container")
        .reconciliation.importStatement(c.get("userId"), c.req.valid("param").id, {
          name: c.req.valid("json").fileName,
          data: c.req.valid("json").data,
        });
      return c.json(res, 200);
    })
    .openapi(categorize, async (c) => {
      const res = await c.get("container").reconciliation.categorize(c.get("userId"));
      return c.json(res, 200);
    })
    .openapi(reconciliation, async (c) => {
      const res = await c
        .get("container")
        .reconciliation.reconciliation(c.get("userId"), c.req.valid("query"));
      return c.json(res, 200);
    });
