import { circleKey } from "@haben/core";
import { z } from "zod";
import { lastFinalizedByCircle, numbering } from "../rechnungen/index.ts";
import { customerNumbering, highestCustomerNumber } from "../stammdaten/index.ts";
import { ok, validate, type ApiRequest, type ApiResult } from "./http.ts";
import { contactProblem } from "./invoices.ts";
import type { ApiRoute } from "./routes.ts";
import { isoDate, responseSchemas } from "./schemas.ts";

/*
 * Nummernkreise über die REST-API lesen (#3689): wo der Zähler der Rechnungen und der Kundennummern steht und welche
 * Nummer Haben als Nächstes vergäbe, für ein Backoffice, das im selben Format eigene Nummern schreibt. Nur eine Vorschau
 * wie in den Einstellungen: Nichts wird reserviert, vergeben oder protokolliert.
 */

const invoiceNumberingQuerySchema = z
  .object({
    // abort: Ein ungültiges Datum meldet nur sich selbst, nicht auch noch die Jahre
    date: z.iso
      .date({ abort: true })
      .refine((date) => date >= "2000-01-01" && date <= "2100-12-31", "Datum zwischen 2000-01-01 und 2100-12-31 angeben")
      .optional()
      .describe("Rechnungsdatum JJJJ-MM-TT von 2000 bis 2100, Vorgabe heute"),
    // Kleingeschrieben wie in der Datenbank, sonst fände sich der Kreis des Kunden nicht
    contactId: z.uuid().toLowerCase().optional().describe("Kontakt aus /kontakte; nur beim Zähler je Kunde (perCustomer), sonst 422"),
  })
  .strict();

const customerNumberingQuerySchema = z.object({}).strict();

export const invoiceNumberingSchema = z
  .object({
    date: isoDate.describe("Rechnungsdatum, für das die Angaben gelten"),
    format: z.string().describe("Nummernformat aus den Einstellungen, etwa RE-{JJJJ}-{NNNN}"),
    running: z.boolean().describe("true: Der Zähler läuft über den Jahreswechsel weiter; false: Er beginnt jedes Jahr neu"),
    monthly: z.boolean().describe("true: Der Zähler beginnt jeden Monat neu; false: jährlich oder durchlaufend gemäß running"),
    perCustomer: z.boolean().describe("true: Jeder Kunde hat einen eigenen Zähler; seinen Kreis liefert contactId"),
    circle: z
      .number()
      .int()
      .describe(
        "Kennung des Nummernkreises: 0 bei durchlaufendem Zähler, Kalenderjahr bei jährlichem Zähler, Kalenderjahr × 12 + Monat bei monatlichem Zähler",
      ),
    last: z
      .number()
      .int()
      .describe(
        "Stand des Zählers, 0 = noch keine Nummer. Auch eine von Hand gesetzte nächste Nummer und eine übernommene Fremdrechnung mit höherer " +
          "Nummer im eigenen Format heben ihn. Ist perCustomer true und fehlt contactId, gehören last und lastInvoice zum früheren gemeinsamen Kreis",
      ),
    next: z
      .string()
      .describe(
        "Vorschau der nächsten Rechnungsnummer nach dem Zähler; ob es sie schon gibt, prüft erst das Festschreiben. {KUNDENNR} bleibt stehen, wenn " +
          "contactId fehlt oder der Kontakt keine Kundennummer hat, bei perCustomer false immer: Dann die Kundennummer selbst einsetzen",
      ),
    lastInvoice: z
      .object({ number: z.string(), issueDate: isoDate })
      .nullable()
      .describe("Zuletzt in Haben festgeschriebene Rechnung des Kreises, auch Storno oder Korrektur, ohne Fremdrechnungen; null = noch keine"),
  })
  .register(responseSchemas, { id: "InvoiceNumbering" });

export const customerNumberingSchema = z
  .object({
    format: z.string().describe("Format der Kundennummern aus den Einstellungen, etwa K-{NNNN}; leer = Haben vergibt keine"),
    next: z.number().int().describe("Stand des Zählers: ab hier sucht Haben die nächste freie Nummer"),
    preview: z
      .string()
      .nullable()
      .describe("Kundennummer, die ein neuer Kunde ohne eigene Nummer jetzt bekäme; füllt Lücken und kann unter highest liegen; null ohne Format"),
    highest: z
      .string()
      .nullable()
      .describe("Kundennummer mit der höchsten laufenden Nummer unter denen, die zum Format passen, auch von Hand vergebene und archivierte; null = keine"),
  })
  .register(responseSchemas, { id: "CustomerNumbering" });

async function invoiceNumberingHandler(request: ApiRequest): Promise<ApiResult> {
  const query = validate(invoiceNumberingQuerySchema, request.query);
  if ("failure" in query) return query.failure;
  const { date = request.today, contactId = null } = query.data;
  const problem = await contactProblem(contactId);
  if (problem) return problem;
  // Vor dem Zähler gelesen: Wird dazwischen eine Rechnung festgeschrieben, liegt lastInvoice nie über last
  const lastByCircle = await lastFinalizedByCircle();
  const { format, running, monthly, perCustomer, circle, last, next } = await numbering(date, "rechnung", contactId);
  const lastInvoice = lastByCircle[circleKey(circle, contactId)] ?? null;
  return ok({ date, format, running, monthly, perCustomer, circle, last, next, lastInvoice } satisfies z.input<typeof invoiceNumberingSchema>);
}

async function customerNumberingHandler(request: ApiRequest): Promise<ApiResult> {
  const query = validate(customerNumberingQuerySchema, request.query);
  if ("failure" in query) return query.failure;
  const { format, next, preview } = await customerNumbering();
  const highest = await highestCustomerNumber(format);
  return ok({ format, next, preview, highest } satisfies z.input<typeof customerNumberingSchema>);
}

export const NUMBERING_ROUTES: ApiRoute[] = [
  {
    method: "GET",
    path: "/rechnungen/nummernkreis",
    scope: "rechnungen:lesen",
    // Ein Backoffice, das nur einliefert, braucht dafür kein Recht auf alle Rechnungen
    alternativeScopes: ["rechnungen:extern"],
    tag: "Rechnungen",
    summary: "Nummernkreis der Rechnungen lesen",
    description:
      "Stand des Zählers und nächste Rechnungsnummer für ein Rechnungsdatum. Nur eine Vorschau: Der Aufruf vergibt und reserviert nichts. Bis zum " +
      "Festschreiben kann sich next ändern, etwa durch eine andere Rechnung, eine übernommene Fremdrechnung oder neue Einstellungen. Eine Rechnung " +
      "aus POST /rechnungen/extern zählt erst, wenn sie in Haben übernommen ist; bis dahin bleibt next gleich, und Haben kann dieselbe Nummer selbst " +
      "vergeben. Dann scheitert das Übernehmen. Schon vergebene Nummern deshalb selbst mitzählen und die Rechnungen übernehmen, bevor Haben die " +
      "nächste festschreibt, oder ein eigenes Nummernformat verwenden.",
    query: invoiceNumberingQuerySchema,
    responses: { 200: { schema: "InvoiceNumbering", description: "Der Nummernkreis zum Rechnungsdatum" } },
    errors: { 422: "contactId angegeben, aber der Zähler je Kunde ist aus oder es gibt den Kontakt nicht" },
    handler: invoiceNumberingHandler,
  },
  {
    method: "GET",
    path: "/kontakte/nummernkreis",
    scope: "kontakte:lesen",
    tag: "Kontakte",
    summary: "Nummernkreis der Kundennummern lesen",
    description:
      "Format, Zähler und nächste Kundennummer. Nur eine Vorschau: Der Aufruf vergibt und reserviert nichts. preview ist die Nummer, die " +
      "POST /kontakte ohne kundennummer jetzt vergäbe (reine Lieferanten bekommen keine).",
    query: customerNumberingQuerySchema,
    responses: { 200: { schema: "CustomerNumbering", description: "Der Nummernkreis der Kundennummern" } },
    handler: customerNumberingHandler,
  },
];
