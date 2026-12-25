import { eq } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { schema } from "../../db/index.ts";
import { assertOpen, DunningError, finalInvoice } from "./dunning.ts";

export const dunningHoldSchema = z.object({
  invoiceId: z.uuid(),
  until: z.iso.date(),
  reason: z.string().trim().min(1).max(200),
});

export type DunningHoldInput = z.input<typeof dunningHoldSchema>;

/** Nimmt die Rechnung bis einschließlich `until` vom Mahnen aus; eine bestehende Ausnahme wird ersetzt */
export async function setDunningHold(actor: string, input: DunningHoldInput, today: string): Promise<void> {
  const { invoiceId, until, reason } = dunningHoldSchema.parse(input);
  if (until < today) throw new DunningError("Das Datum darf nicht in der Vergangenheit liegen.");
  await withActor(actor, async (tx) => {
    // Dieselbe Sperre wie beim Mahnen (dunningDocument): Eine gleichzeitige Mahnung sieht die Ausnahme oder war vorher da
    await tx.select({ id: schema.invoices.id }).from(schema.invoices).where(eq(schema.invoices.id, invoiceId)).for("update");
    const invoice = await finalInvoice(invoiceId, today, tx);
    if (!invoice) throw new DunningError("Rechnung nicht gefunden.");
    assertOpen(invoice);
    await tx
      .insert(schema.dunningHolds)
      .values({ invoiceId, holdUntil: until, reason })
      .onConflictDoUpdate({ target: schema.dunningHolds.invoiceId, set: { holdUntil: until, reason } });
  });
}

/** Aufheben geht jederzeit; ohne Ausnahme geschieht nichts */
export async function liftDunningHold(actor: string, invoiceId: string): Promise<void> {
  await withActor(actor, async (tx) => {
    await tx.delete(schema.dunningHolds).where(eq(schema.dunningHolds.invoiceId, invoiceId));
  });
}
