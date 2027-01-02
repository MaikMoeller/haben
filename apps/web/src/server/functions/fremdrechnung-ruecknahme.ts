import { createServerFn } from "@tanstack/react-start";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db/index.ts";
import { UserError } from "../errors.ts";
import { authMiddleware } from "../middleware.ts";
import { withdrawForeignInvoice } from "../modules/rechnungen/index.ts";
import { mitVoranmeldungFrage, ruecknahmeFolgen } from "../modules/umsatzsteuer/index.ts";
import { voranmeldungenSchema } from "./schemas.ts";

/** Grund der Rücknahme, wie beim Storno eines Belegs */
const GRUND_MAX = 500;

/** Für die Rückfrage: welche abgegebenen Meldungen die Rücknahme berührt; gebucht wird dabei nichts */
export const getRuecknahmeFolgen = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(async ({ data, context }) => {
    const [invoice] = await db
      .select({ id: schema.invoices.id, taxTreatment: schema.invoices.taxTreatment, buyer: schema.invoices.buyer })
      .from(schema.invoices)
      .where(eq(schema.invoices.id, data));
    if (!invoice) throw new UserError("Rechnung nicht gefunden.");
    return ruecknahmeFolgen(context.user.id, invoice);
  });

/** Die Rückfrage nennt die Voranmeldungen schon; kommt bis zum Bestätigen eine dazu, fragt Haben wie vor jeder Buchung nach (#4413) */
export const withdrawForeignInvoiceFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(voranmeldungenSchema.extend({ id: z.uuid(), grund: z.string().trim().max(GRUND_MAX) }))
  .handler(({ data, context }) =>
    mitVoranmeldungFrage(data.voranmeldungen, async () => {
      await withdrawForeignInvoice(context.user.id, data.id, data.grund);
      return { status: "zurueckgenommen" as const };
    }),
  );
