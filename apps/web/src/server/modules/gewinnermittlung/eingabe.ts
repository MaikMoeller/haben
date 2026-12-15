import { z } from "zod";
import { UserError } from "../../errors.ts";

export class GewinnermittlungError extends UserError {}
const cent = z.number().int().min(-100_000_000_00).max(100_000_000_00);
export const bilanzBeginnSchema = z.object({ year: z.number().int().min(2000).max(2100), kind: z.enum(["wechsel", "direkt"]) });
export const bilanzFestschreibenSchema = bilanzBeginnSchema
  .extend({
    stand: z.string().regex(/^[a-f0-9]{64}$/),
    balances: z.array(z.object({ account: z.string().regex(/^\d{4}$/), saldo: cent })).max(500),
    corrections: z.array(z.object({ bezeichnung: z.string().trim().min(3).max(300), betrag: cent, begruendung: z.string().trim().min(10).max(2000) })).max(100),
    bestaetigt: z.literal(true, "Eröffnungsbilanz und Übergangsrechnung müssen geprüft sein."),
  })
  .strict()
  .superRefine((data, ctx) => {
    const problem = (message: string) => ctx.addIssue({ code: "custom", message });
    if (data.kind === "direkt" && data.corrections.length) problem("Beim direkten Bilanzstart gibt es keinen EÜR-Übergangsgewinn.");
  });
