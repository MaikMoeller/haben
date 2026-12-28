import { CAR_COST_SHARES, ZM_JAHR } from "@haben/core";
import { z } from "zod";
import { MAX_COST, MAX_TEXT } from "../../../lib/fahrtenbuch.ts";
import { ERSTES_JAHR, LETZTES_JAHR } from "../../../lib/jahre.ts";
import { gbrPartnerNumberSchema } from "../stammdaten/index.ts";

/* Eingaben zum Privatanteil nach dem Fahrtenbuch (#1092) */

const cost = z.number().int().min(0).max(MAX_COST, "Der Betrag ist zu hoch.");

/** Monat 1–12, Quartal 41–44 oder das Jahr (ZM_JAHR) */
const period = z
  .number()
  .int()
  .refine((m) => (m >= 1 && m <= 12) || (m >= 41 && m <= ZM_JAHR), "Wähle einen Monat, ein Quartal oder das Jahr.");

export const privateUseSchema = z.object({
  vehicleId: z.uuid(),
  year: z.number().int().min(ERSTES_JAHR).max(LETZTES_JAHR),
  month: period,
  costs: z.object({ runningWithVat: cost, runningWithoutVat: cost, leasingWithVat: cost, leasingWithoutVat: cost }),
  costShare: z.literal(CAR_COST_SHARES),
  /** Beim Kauf der Anlage Vorsteuer gezogen */
  inputVat: z.boolean(),
});
export type PrivateUseInput = z.infer<typeof privateUseSchema>;

const amount = z.number().int();

export const privateUsePostingSchema = privateUseSchema.extend({
  note: z.string().trim().min(1, "Trag ein, woher die Kosten stammen.").max(MAX_TEXT, `Höchstens ${MAX_TEXT} Zeichen.`),
  gbrPartnerNumber: gbrPartnerNumberSchema.optional(),
  /** Beträge, die die Rückfrage gezeigt hat; ohne Angabe werden sie nicht verglichen */
  shown: z.object({ withdrawal: amount, vatBase: amount, vat: amount }).optional(),
});
export type PrivateUsePostingInput = z.infer<typeof privateUsePostingSchema>;
