import { deliveryRemainder } from "@haben/core";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { schema } from "../../db/index.ts";
import { melden } from "../webhooks/index.ts";
import { lockConfirmationBilling, lockDeliveryNotes } from "./delivery-note-billed.ts";
import { orderState } from "./delivery-notes.ts";
import { OrderConfirmationError } from "./order-confirmations.ts";

/*
 * Storno einer festgeschriebenen Auftragsbestätigung (#4707): Was noch nicht geliefert ist, kommt nicht mehr. Der Beleg bleibt
 * unverändert, das Storno ist eine eigene Zeile. Welche Menge storniert ist, folgt aus den Lieferscheinen, nicht aus einer
 * gespeicherten Zahl: Eine spätere Korrektur eines Lieferscheins stimmt so weiter mit dem Storno überein.
 */

const cancellations = schema.orderConfirmationCancellations;
const noteDrafts = schema.deliveryNoteDrafts;

export const cancelConfirmationSchema = z.strictObject({
  id: z.uuid(),
  reason: z.string().trim().max(500, "Höchstens 500 Zeichen").default(""),
});

/**
 * Storniert alles, was noch nicht geliefert ist. Unter beiden Sperren, damit kein gleichzeitig festgeschriebener Lieferschein
 * und keine gleichzeitige Rechnung das Storno übersieht. Ein Korrekturentwurf sperrt nicht: Er ändert eine bestehende Lieferung.
 */
export async function cancelOrderConfirmation(actor: string, input: z.input<typeof cancelConfirmationSchema>, today: string): Promise<{ date: string }> {
  const { id, reason } = cancelConfirmationSchema.parse(input);
  return withActor(actor, async (tx) => {
    await lockConfirmationBilling(tx);
    await lockDeliveryNotes(tx);
    const { confirmation, order, cancelled } = await orderState(tx, id);
    const name = `Auftragsbestätigung ${confirmation.number}`;
    if (cancelled) throw new OrderConfirmationError(`${name} ist schon storniert.`);
    if (order.every((line) => deliveryRemainder(line.quantity, line.delivered) === 0)) {
      throw new OrderConfirmationError(`${name} ist ganz geliefert, es gibt nichts mehr zu stornieren.`);
    }
    const [draft] = await tx
      .select({ id: noteDrafts.id })
      .from(noteDrafts)
      .where(and(eq(noteDrafts.orderConfirmationId, id), isNull(noteDrafts.replacesId)))
      .limit(1);
    if (draft) throw new OrderConfirmationError("Zur Auftragsbestätigung gibt es einen Lieferscheinentwurf. Schreibe ihn fest oder lösche ihn zuerst.");
    await tx.insert(cancellations).values({ orderConfirmationId: id, date: today, reason });
    await melden(tx, "auftragsbestaetigung.storniert", id);
    return { date: today };
  });
}
