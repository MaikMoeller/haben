import { asDraft, deliveryNotePdfData, type SheetData, sheetText, texts } from "@haben/dokumente";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../../db/index.ts";
import { loadLetterhead } from "../stammdaten/index.ts";
import { type DocumentPreview, renderPreview } from "./document-preview.ts";
import { DeliveryNoteError } from "./delivery-note-error.ts";
import { deliveryNoteDraftSchema, draftContent } from "./delivery-notes.ts";
import { freeDeliveryNoteDraftSchema, freeLines } from "./delivery-notes-free.ts";

/*
 * Vorschau im Lieferschein-Entwurf (#3119) wie in Rechnung und Mahnung (DESIGN.md, Vorschau der Belegeditoren): der Stand
 * des Formulars, nicht gespeichert, mit derselben Vorlage und demselben Inhalt wie das Entwurfs-PDF, ohne „ENTWURF“ über
 * dem Blatt. Zur Auftragsbestätigung gelten die Mengen je Position, frei Empfänger und Positionen des Formulars.
 */

export const deliveryNotePreviewSchema = z.object({
  id: z.uuid(),
  /** Was der Entwurf beim Speichern schickte: zur Bestätigung deliveryNoteDraftSchema, frei freeDeliveryNoteDraftSchema */
  draft: z.unknown(),
});

export async function deliveryNotePreview(input: z.input<typeof deliveryNotePreviewSchema>): Promise<DocumentPreview> {
  const [row] = await db.select().from(schema.deliveryNoteDrafts).where(eq(schema.deliveryNoteDrafts.id, input.id));
  if (!row) throw new DeliveryNoteError("Lieferschein nicht gefunden.");
  const unsaved = row.orderConfirmationId ? { ...row, ...deliveryNoteDraftSchema.parse(input.draft) } : await freeDraft(row, input.draft);
  const { content } = await draftContent(db, unsaved);
  const letterhead = await loadLetterhead(db, content.seller.profil?.id);
  const t = texts(content.language);
  const { draft: _noMark, ...sheet } = asDraft(deliveryNotePdfData({ ...content, ...letterhead, number: t.draft.mark }), t);
  return renderPreview("lieferschein", "rechnung.typ", sheet, letterhead, () => sheetText(sheet as unknown as SheetData));
}

async function freeDraft(row: typeof schema.deliveryNoteDrafts.$inferSelect, draft: unknown) {
  const { lines, ...values } = freeDeliveryNoteDraftSchema.parse(draft);
  return { ...row, ...values, lines: await freeLines(db, lines) };
}
