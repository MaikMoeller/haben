import { mitFestemSatz } from "@haben/core";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { BELEG_POSITIONEN_MAX } from "../../../lib/belegpositionsgrenze.ts";
import { withActor } from "../../db/actor.ts";
import { schema } from "../../db/index.ts";
import { assertCustomer, customerDraft, insertDraft } from "../rechnungen/index.ts";
import { RechargeError } from "./fehler.ts";
import { isOpen } from "./lesen.ts";

/*
 * Weiterberechnungen abrechnen (#1519), wie Zeiteinträge (leistungen/abrechnen.ts): Die gewählten offenen eines Kunden
 * werden ein Rechnungsentwurf mit seinen Vorgaben und je einer Position. Auf die Position kommen nur Bezeichnung, Menge
 * und Verkaufspreis; Lieferant und Einkaufspreis sieht der Kunde nicht. Der Steuersatz ist der einer neuen Position, denn
 * es ist deine eigene Leistung (§ 10 Abs. 1 UStG). Löscht man den Entwurf, löst die Datenbank die Verknüpfung (on delete
 * set null), nach dem Storno der Rechnung gilt sie nicht mehr (onActiveInvoice).
 */

export const rechargeBillingSchema = z.object({
  contactId: z.uuid("Kunde fehlt"),
  rechargeIds: z
    .array(z.uuid("Weiterberechnung ungültig"))
    .min(1, "Wähle mindestens eine Weiterberechnung")
    .max(BELEG_POSITIONEN_MAX, `Höchstens ${BELEG_POSITIONEN_MAX} Weiterberechnungen auf einer Rechnung`)
    .transform((ids) => [...new Set(ids)]),
});

export type RechargeBillingInput = z.input<typeof rechargeBillingSchema>;

/** Legt aus den gewählten offenen Weiterberechnungen einen Rechnungsentwurf an und verknüpft sie damit */
export async function billRecharges(actor: string, input: RechargeBillingInput, today: string): Promise<{ invoiceId: string }> {
  const { contactId, rechargeIds } = rechargeBillingSchema.parse(input);
  const r = schema.documentRecharges;
  return withActor(actor, async (tx) => {
    await assertCustomer(tx, contactId);
    // Gesperrt, damit zwei gleichzeitige Abrechnungen dieselben nicht beide nehmen: Die zweite sieht sie danach als abgerechnet
    const recharges = await tx
      .select()
      .from(r)
      .where(and(inArray(r.id, rechargeIds), eq(r.contactId, contactId), isOpen))
      .orderBy(asc(r.createdAt), asc(r.id))
      .for("update");
    if (recharges.length !== rechargeIds.length) {
      throw new RechargeError("Mindestens eine gewählte Weiterberechnung ist nicht mehr offen oder gehört zu einem anderen Kunden. Lade die Seite neu.");
    }
    const { draft, taxRate } = await customerDraft(tx, contactId, today);
    const lines = recharges.map((recharge) => ({
      description: recharge.description,
      quantity: recharge.quantity,
      unit: recharge.unit,
      unitPrice: recharge.unitPriceCents,
      taxRate,
    }));
    const invoice = await insertDraft(tx, { ...draft, lines: mitFestemSatz(lines, draft.taxTreatment) });
    await tx.update(r).set({ invoiceId: invoice.id, updatedAt: sql`now()` }).where(inArray(r.id, rechargeIds));
    return { invoiceId: invoice.id };
  });
}
