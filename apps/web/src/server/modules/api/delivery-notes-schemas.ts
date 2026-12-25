import { inMillis } from "@haben/core";
import { z } from "zod";
import { deliveryNoteDraftSchema, draftSchema, externalReferenceSchema, freeDeliveryNoteDraftSchema } from "../rechnungen/index.ts";
import { deliveryAddressSchema } from "../stammdaten/index.ts";
import { fail, type ApiResult } from "./http.ts";
import { deliveryAddressOut, isoDate, page, pageQuery, requestSchemas, responseSchemas } from "./schemas.ts";

/*
 * Schemas der REST-API für Lieferscheine (#2433). Positionen: zur Auftragsbestätigung verweist jede auf ihre Position,
 * ohne Bestätigung (#390) trägt sie Bezeichnung und Einheit selbst. Ein Schema für beide, damit OpenAPI ein Feld `lines`
 * zeigt; welche Felder gelten, prüfen zeilenZurBestaetigung und freieZeilen je nach Art des Entwurfs.
 */

const zurBestaetigung = deliveryNoteDraftSchema.shape.lines.element.shape;
const frei = freeDeliveryNoteDraftSchema.shape.lines.element.shape;

export const deliveryNoteLineIn = z.strictObject({
  position: zurBestaetigung.position.optional().describe("Mit Auftragsbestätigung: Nummer ihrer Position (Pflicht); ohne: weglassen"),
  quantity: zurBestaetigung.quantity.describe("Menge in Tausendsteln: 1 Stück = 1000. Mit Auftragsbestätigung 0 = steht nicht darauf, ohne über 0"),
  detail: frei.detail.describe("Mit Auftragsbestätigung an ihren Positionstext angehängt, etwa Seriennummern; ohne: zweite Zeile der Position"),
  description: z.optional(frei.description).describe("Ohne Auftragsbestätigung: Bezeichnung (Pflicht); mit: weglassen"),
  itemNumber: frei.itemNumber.describe("Ohne Auftragsbestätigung: Artikelnummer, etwa aus GET /artikel"),
  unit: z.optional(frei.unit).describe("Ohne Auftragsbestätigung: Einheit aus Haben wie bei Rechnungen, etwa Stk. (Pflicht); mit: weglassen"),
});
type LineIn = z.output<typeof deliveryNoteLineIn>;
type Issue = { path: string; message: string };

const { externalSource, externalId } = externalReferenceSchema.shape;

export const deliveryAddressIn = draftSchema.shape.deliveryAddress
  .removeDefault()
  .optional()
  .describe("Lieferanschrift wie bei Rechnungsentwürfen (name, adresszusatz, strasse, plz, ort, land); null = die des Kunden");
export const draftFields = {
  lines: z
    .array(deliveryNoteLineIn)
    .max(500)
    .describe(
      "Positionen dieser Lieferung. Zur Auftragsbestätigung: nicht genannte stehen nicht darauf (Menge 0), beim Anlegen ohne lines jede mit ihrer offenen Menge. Zur Rechnung: ohne lines ihre Positionen. Ohne beides: Pflicht beim Anlegen",
    ),
  deliveryDate: deliveryNoteDraftSchema.shape.deliveryDate.describe(
    "Lieferdatum; fehlt beim Anlegen = Ende des Leistungszeitraums der Bestätigung (ohne Zeitraum heute), zur Rechnung das Ende ihres Leistungszeitraums (sonst Leistungsbeginn oder Rechnungsdatum), ohne beides das Datum des Lieferscheins",
  ),
  issueDate: deliveryNoteDraftSchema.shape.issueDate.describe("Datum des Lieferscheins; fehlt beim Anlegen = heute"),
  note: deliveryNoteDraftSchema.shape.note.describe("Fußtext des Lieferscheins; fehlt beim Anlegen = der Standard-Textbaustein"),
};

export const createSchema = z
  .strictObject({
    orderConfirmationId: z
      .uuid()
      .optional()
      .describe("Festgeschriebene Auftragsbestätigung; fehlt = Lieferschein ohne Bestätigung, etwa zur Rechnung oder für ein Leihgerät"),
    invoiceId: z
      .uuid()
      .optional()
      .describe("Festgeschriebene Rechnung statt einer Auftragsbestätigung: ihr Kunde, ihre Lieferanschrift und ohne lines ihre Positionen"),
    contactId: z.uuid().optional().describe("Nur ohne Auftragsbestätigung und Rechnung: Kunde aus den Kontakten; sonst recipient"),
    recipient: deliveryAddressSchema.optional().describe("Nur ohne Auftragsbestätigung und Rechnung: Empfänger nur für diesen Lieferschein, statt contactId"),
    lines: draftFields.lines.optional(),
    deliveryDate: draftFields.deliveryDate.optional(),
    issueDate: draftFields.issueDate.optional(),
    note: draftFields.note.optional(),
    deliveryAddress: deliveryAddressIn.describe("fehlt = die der Auftragsbestätigung oder Rechnung, sonst die des Empfängers; null = die des Kunden"),
    externalSource: externalSource.optional().describe("Quellsystem; nur zusammen mit externalId"),
    externalId: externalId
      .optional()
      .describe("Vorgang im Quellsystem, etwa das Paket; mit externalSource eindeutig, ein zweiter Aufruf liefert den vorhandenen Lieferschein"),
  })
  .refine((d) => (d.externalSource === undefined) === (d.externalId === undefined), {
    message: "externalSource und externalId nur zusammen angeben",
    path: ["externalId"],
  })
  .register(requestSchemas, { id: "DeliveryNoteCreate" });

export const patchSchema = z
  .strictObject({
    lines: draftFields.lines.optional().describe("Ersetzt alle Positionen; nicht genannte stehen nicht darauf"),
    deliveryDate: draftFields.deliveryDate.optional(),
    issueDate: draftFields.issueDate.optional(),
    note: draftFields.note.optional(),
    deliveryAddress: deliveryAddressIn,
    contactId: z.uuid().optional().describe("Nur ohne Auftragsbestätigung: neuer Kunde aus den Kontakten, ersetzt recipient"),
    recipient: deliveryAddressSchema.optional().describe("Nur ohne Auftragsbestätigung: neuer eingetippter Empfänger, ersetzt contactId"),
  })
  .refine((d) => d.contactId === undefined || d.recipient === undefined, { message: "Entweder contactId oder recipient angeben.", path: ["recipient"] })
  .register(requestSchemas, { id: "DeliveryNotePatch" });

export const warningSchema = z
  .object({
    position: z.number().int(),
    quantity: inMillis(z.number().int()).describe("Menge dieses Lieferscheins in Tausendsteln"),
    remainder: inMillis(z.number().int()).describe("Noch offene Menge der Position in Tausendsteln, ohne Entwürfe"),
    message: z.string(),
  })
  .describe("Mehr als offen: ein Hinweis, keine Sperre");

export const deliveryNoteSchema = z
  .object({
    id: z.uuid(),
    status: z.enum(["draft", "final"]).describe("draft = Entwurf, änderbar; final = festgeschrieben, unveränderlich"),
    number: z.string().nullable().describe("Lieferscheinnummer, erst ab dem Festschreiben"),
    orderConfirmationId: z.uuid().nullable().describe("null beim freien Lieferschein ohne Auftragsbestätigung"),
    orderConfirmationNumber: z.string().nullable(),
    invoiceId: z.uuid().nullable().describe("Rechnung, aus der der Lieferschein entstand; sonst null"),
    invoiceNumber: z.string().nullable(),
    customer: z.string(),
    contactId: z.uuid().nullable().describe("Kunde aus den Kontakten; null beim eingetippten Empfänger"),
    recipient: deliveryAddressOut.describe("Nur im Entwurf ohne Auftragsbestätigung: der eingetippte Empfänger; sonst null"),
    issueDate: isoDate,
    deliveryDate: isoDate,
    note: z.string(),
    deliveryAddress: deliveryAddressOut,
    externalSource: z.string().nullable(),
    externalId: z.string().nullable(),
    lines: z.array(
      z.object({
        position: z.number().int().describe("Nummer der Position in der Auftragsbestätigung, ohne Bestätigung laufend"),
        description: z.string(),
        itemNumber: z.string().describe("Artikelnummer; leer = keine"),
        unit: z.string(),
        quantity: inMillis(z.number().int()).describe("Menge dieser Lieferung in Tausendsteln; 0 = steht nicht darauf"),
        detail: z.string().describe("Mit Bestätigung der angehängte Text, etwa Seriennummern; ohne Bestätigung die zweite Zeile der Position; leer = keiner"),
      }),
    ),
    warnings: z.array(warningSchema).describe("Nur im Entwurf: Positionen mit mehr als der offenen Menge"),
    pdfUrl: z.url().describe("PDF; im Entwurf mit „ENTWURF“ frisch gesetzt, festgeschrieben das gespeicherte"),
    url: z.url().describe("Seite des Lieferscheins in Haben"),
  })
  .register(responseSchemas, { id: "DeliveryNote" });
page(deliveryNoteSchema).register(responseSchemas, { id: "DeliveryNoteList" });

export const querySchema = z
  .strictObject({
    orderConfirmationId: z.uuid().optional().describe("Nur Lieferscheine zu dieser Auftragsbestätigung"),
    status: z.enum(["draft", "final"]).optional(),
    externalSource: externalSource.optional().describe("Quellsystem; nur zusammen mit externalId"),
    externalId: externalId.optional().describe("Vorgang; nur zusammen mit externalSource"),
    ...pageQuery,
  })
  .refine((q) => (q.externalSource === undefined) === (q.externalId === undefined), {
    path: ["externalId"],
    message: "externalSource und externalId müssen gemeinsam angegeben werden.",
  });

const abgelehnt = (issues: Issue[]): { failure: ApiResult } => ({
  failure: fail("unprocessable", issues[0]!.message, { issues }),
});

/** Positionen zur Bestätigung: Nummer Pflicht, Bezeichnung, Einheit und Artikelnummer kommen aus der Bestätigung */
export function zeilenZurBestaetigung(lines: LineIn[]) {
  const issues = lines.flatMap((line, i): Issue[] => [
    ...(line.position === undefined ? [{ path: `lines.${i}.position`, message: `Position ${i + 1}: Nummer der Position fehlt.` }] : []),
    ...(["description", "unit", "itemNumber"] as const)
      .filter((feld) => line[feld] !== undefined)
      .map((feld) => ({ path: `lines.${i}.${feld}`, message: `Position ${i + 1}: ${feld} gibt es nur ohne Auftragsbestätigung.` })),
  ]);
  if (issues.length) return abgelehnt(issues);
  return { data: lines.map(({ position, quantity, detail }) => ({ position: position!, quantity, ...(detail ? { detail } : {}) })) };
}

/** Freie Positionen (#390): Bezeichnung, Einheit und eine Menge über 0 Pflicht, laufend nummeriert, ohne Bezug auf eine Bestätigung */
export function freieZeilen(lines: LineIn[]) {
  const issues = lines.flatMap((line, i): Issue[] => [
    ...(line.position === undefined ? [] : [{ path: `lines.${i}.position`, message: `Position ${i + 1}: position gibt es nur mit Auftragsbestätigung.` }]),
    ...(line.description === undefined ? [{ path: `lines.${i}.description`, message: `Position ${i + 1}: Bezeichnung fehlt.` }] : []),
    ...(line.unit === undefined ? [{ path: `lines.${i}.unit`, message: `Position ${i + 1}: Einheit fehlt.` }] : []),
    // Wie freeLineSchema (#3100): Eine Position ohne Menge fiele vom Lieferschein; hier mit Feld statt Zod-Meldung
    ...(line.quantity < 1 ? [{ path: `lines.${i}.quantity`, message: `Position ${i + 1}: Menge muss über 0 liegen.` }] : []),
  ]);
  if (issues.length) return abgelehnt(issues);
  return {
    data: lines.map(({ description, unit, quantity, detail, itemNumber }) => ({
      description: description!,
      unit: unit!,
      quantity,
      ...(detail ? { detail } : {}),
      ...(itemNumber ? { itemNumber } : {}),
    })),
  };
}
