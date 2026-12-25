import { z } from "zod";
import {
  addInvoiceAttachment,
  attachmentFileIssue,
  getInvoice,
  InvoiceError,
  listInvoiceAttachments,
  MAX_INVOICE_ATTACHMENTS,
  removeInvoiceAttachment,
  type InvoiceAttachment,
} from "../rechnungen/index.ts";
import { fail, fileProblemFailure, MAX_DOCUMENT_MB, noContent, notFound, ok, UPLOAD_LIMIT, validate, type ApiRequest, type ApiResult } from "./http.ts";
import { INVOICE_NOT_FOUND, LOCKED } from "./invoices.ts";
import type { ApiRoute } from "./routes.ts";
import { requestSchemas, responseSchemas, timestamp } from "./schemas.ts";

/*
 * Anhänge an Rechnungsentwürfen über die REST-API (#272): Ein Werkzeug, das Entwürfe anlegt, hängt Leistungsnachweise
 * oder Prüfberichte als PDF an. Es sind dieselben Anhänge wie beim Upload im Editor (rechnungen/attachments.ts): Prüfung
 * am Inhalt, höchstens zehn, mit dem Festschreiben gesperrt. Welche beim Versand mitgehen, wählt man in Haben.
 */

const ATTACHMENT_NOT_FOUND = "Anhang nicht gefunden.";

const uploadSchema = z
  .object({
    datei: z
      .file({ error: "Die Datei fehlt: bitte als PDF im Feld datei mitschicken." })
      .describe(
        `Die PDF-Datei, höchstens ${MAX_DOCUMENT_MB} MB; Haben erkennt den Typ am Inhalt. Der Dateiname aus dem Upload steht in der E-Mail und im Archiv`,
      ),
  })
  .strict()
  .register(requestSchemas, { id: "InvoiceAttachmentUpload" });

export const invoiceAttachmentSchema = z
  .object({
    id: z.uuid(),
    filename: z.string().describe("Dateiname in der E-Mail und im Jahresarchiv, ohne Pfad, immer mit .pdf"),
    size: z.number().int().describe("Größe in Bytes"),
    sha256: z.string().describe("SHA-256 der Datei, hexadezimal; dieselbe Datei hängt nur einmal an einer Rechnung"),
    createdAt: timestamp,
  })
  .register(responseSchemas, { id: "InvoiceAttachment" });

export const invoiceAttachmentListSchema = z
  .object({ data: z.array(invoiceAttachmentSchema).describe("In der Reihenfolge des Anhängens") })
  .register(responseSchemas, { id: "InvoiceAttachmentList" });

const attachmentOut = ({ id, filename, size, sha256, createdAt }: InvoiceAttachment): z.output<typeof invoiceAttachmentSchema> => ({
  id,
  filename,
  size,
  sha256,
  createdAt: createdAt.toISOString(),
});

async function listHandler(request: ApiRequest): Promise<ApiResult> {
  const id = request.params.id!;
  if (!(await getInvoice(id))) return notFound(INVOICE_NOT_FOUND);
  return ok({ data: (await listInvoiceAttachments(id)).map(attachmentOut) } satisfies z.output<typeof invoiceAttachmentListSchema>);
}

/** 404 für Rechnung oder Anhang, 409 nach dem Festschreiben wie bei PATCH /rechnungen/{id}; sonst null */
async function draftProblem(id: string, anhangId?: string): Promise<ApiResult | null> {
  const found = await getInvoice(id);
  if (!found) return notFound(INVOICE_NOT_FOUND);
  if (anhangId && !(await listInvoiceAttachments(id)).some((a) => a.id === anhangId)) return notFound(ATTACHMENT_NOT_FOUND);
  if (found.invoice.status !== "draft") return fail("conflict", LOCKED);
  return null;
}

/**
 * Scheitert das Schreiben, weil die Rechnung seit der Prüfung festgeschrieben oder gelöscht oder der Anhang schon
 * entfernt wurde, antwortet die API wie die Prüfung davor: 409 nach dem Festschreiben, sonst 404. Jede andere
 * InvoiceError, etwa der elfte Anhang, geht weiter an den Router (422).
 */
async function rejected(error: unknown, id: string, anhangId?: string): Promise<ApiResult> {
  const problem = error instanceof InvoiceError ? await draftProblem(id, anhangId) : null;
  if (problem) return problem;
  throw error;
}

/** Hängt die Datei an wie der Upload im Editor; dieselbe Datei ein zweites Mal liefert den vorhandenen Anhang mit 200 */
async function uploadHandler(request: ApiRequest): Promise<ApiResult> {
  const input = validate(uploadSchema, request.body);
  if ("failure" in input) return input.failure;
  const id = request.params.id!;
  const problem = await draftProblem(id);
  if (problem) return problem;
  const { datei } = input.data;
  // Bun liefert bei leerem Dateinamen im Formular undefined, nicht ""
  const file = { bytes: new Uint8Array(await datei.arrayBuffer()), filename: datei.name || "Anhang.pdf" };
  const issue = attachmentFileIssue(file);
  if (issue) return fileProblemFailure(issue, "datei");
  try {
    const added = await addInvoiceAttachment(request.actor, id, file);
    // Entfernt eine zweite Anfrage den Anhang gleich wieder, ist er weg: 404 statt eines Absturzes
    const attachment = (await listInvoiceAttachments(id)).find((a) => a.id === added.id);
    if (!attachment) return notFound(ATTACHMENT_NOT_FOUND);
    return ok(attachmentOut(attachment), added.duplicate ? 200 : 201);
  } catch (error) {
    return rejected(error, id);
  }
}

async function deleteHandler(request: ApiRequest): Promise<ApiResult> {
  const { id, anhangId } = request.params as { id: string; anhangId: string };
  const problem = await draftProblem(id, anhangId);
  if (problem) return problem;
  try {
    await removeInvoiceAttachment(request.actor, id, anhangId);
    return noContent();
  } catch (error) {
    return rejected(error, id, anhangId);
  }
}

export const INVOICE_ATTACHMENT_ROUTES: ApiRoute[] = [
  {
    method: "GET",
    path: "/rechnungen/{id}/anhaenge",
    scope: "rechnungen:lesen",
    tag: "Rechnungen",
    summary: "Anhänge einer Rechnung auflisten",
    description: "Die zusätzlichen PDF-Anhänge, auch nach dem Festschreiben. Dazu zählen auch die in Haben angehängten.",
    responses: { 200: { schema: "InvoiceAttachmentList", description: "Alle Anhänge der Rechnung" } },
    handler: listHandler,
  },
  {
    method: "POST",
    path: "/rechnungen/{id}/anhaenge",
    scope: "rechnungen:entwuerfe",
    tag: "Rechnungen",
    summary: "PDF an einen Rechnungsentwurf anhängen",
    description:
      `Nur solange Entwurf, etwa ein Leistungsnachweis oder Prüfbericht. Wie beim Upload im Editor: nur PDF, höchstens ${MAX_INVOICE_ATTACHMENTS} je Rechnung, ` +
      "mit dem Festschreiben gesperrt und versiegelt. Dieselbe Datei ein zweites Mal liefert den vorhandenen Anhang mit 200. " +
      "Welche Anhänge mit der E-Mail gehen, wählt man beim Versand in Haben; POST /rechnungen/{id}/festschreiben mit senden schickt sie nur mit anhaenge mit.",
    requestBody: "InvoiceAttachmentUpload",
    multipart: { limit: UPLOAD_LIMIT, fields: ["datei"], mediaTypes: ["application/pdf"], formats: "PDF" },
    responses: {
      201: { schema: "InvoiceAttachment", description: "Angehängt" },
      200: { schema: "InvoiceAttachment", description: "Diese Datei hängt schon an der Rechnung; sie bleibt, wie sie ist" },
    },
    errors: { 409: "Die Rechnung ist festgeschrieben", 422: `Die Rechnung hat schon ${MAX_INVOICE_ATTACHMENTS} Anhänge` },
    handler: uploadHandler,
  },
  {
    method: "DELETE",
    path: "/rechnungen/{id}/anhaenge/{anhangId}",
    scope: "rechnungen:entwuerfe",
    tag: "Rechnungen",
    summary: "Anhang von einem Rechnungsentwurf entfernen",
    description: "Nur solange Entwurf. Nutzt sonst nichts die Datei, ist sie danach aus Haben gelöscht.",
    responses: { 204: { schema: null, description: "Entfernt" } },
    errors: { 404: "Die Rechnung gibt es nicht, oder der Anhang gehört nicht zu ihr", 409: "Die Rechnung ist festgeschrieben" },
    handler: deleteHandler,
  },
];
