import type { OwnInvoiceVerdict } from "@haben/core";
import { eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema } from "../../db/index.ts";
import { creditNoteHint, erkennungRecord, ownInvoiceHint } from "./own-invoice.ts";
import { schreibePositionenAusBeleg } from "./positionen.ts";

/**
 * Ohne Felder aus E-Rechnung oder KI: nur der Hinweis aus der Textebene des PDFs auf die eigene Ausgangsrechnung oder die
 * erhaltene Gutschrift; ohne Erkennung bleibt der Beleg, wie er ist. Die Gutschrift geht vor, denn auch sie trägt die
 * eigenen Steuerdaten und würde sonst als eigene Rechnung gelesen.
 */
export async function applyBelegHinweis(actor: string, id: string, verdict: OwnInvoiceVerdict, creditNote: OwnInvoiceVerdict): Promise<void> {
  const gutschrift = creditNoteHint(creditNote);
  const hint = gutschrift ?? ownInvoiceHint(verdict);
  if (!hint) return;
  await withActor(actor, async (tx) => {
    const [doc] = await tx.select().from(schema.documents).where(eq(schema.documents.id, id)).for("update");
    if (!doc || doc.lockedAt) return;
    // Keine Ausgabe: die Positionen ohne Kategorie und ohne Privatanteil, die Beträge bleiben
    const amounts = await tx.select().from(schema.documentAmounts).where(eq(schema.documentAmounts.documentId, id));
    const fremd = doc.currency !== "EUR";
    await schreibePositionenAusBeleg(tx, id, { category: null, ownAccountId: null, privateShare: 0, fremd }, amounts);
    await tx
      .update(schema.documents)
      .set({
        category: null,
        ownAccountId: null,
        privateShare: 0,
        extractionStatus: "fertig",
        extractionError: hint,
        extraction: gutschrift ? { gutschrift: erkennungRecord(creditNote) } : { eigeneRechnung: erkennungRecord(verdict) },
        updatedAt: new Date(),
      })
      .where(eq(schema.documents.id, id));
  });
}
