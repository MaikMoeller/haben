export { createPapierkramClient, papierkramDomain, PapierkramApiError, type PapierkramRecord } from "./client.ts";
export type PapierkramClient = ReturnType<typeof import("./client.ts").createPapierkramClient>;
export { mapPapierkramInvoice, type PapierkramMappedInvoice } from "./rechnung.ts";
export { mapPapierkramExpense, type PapierkramMappedExpense, readPapierkramExpensePositions } from "./ausgabe.ts";
