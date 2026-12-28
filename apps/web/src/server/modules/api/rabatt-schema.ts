import { DISCOUNT_AMOUNT_MAX, inBasisPoints, inCents } from "@haben/core";
import { z } from "zod";

const DISCOUNT_PERCENT = "Prozent in Basispunkten: 1000 = 10 %";
const DISCOUNT_AMOUNT = "Betrag in Cent der Rechnungswährung, netto oder brutto je nach priceMode";

/** Gesamtrabatt der Eingabe: wie im Editor größer als 0 (parseDiscount); mit Minus gibt es einen Betrag nur an Storno und Korrektur */
export const discountInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("prozent"), value: inBasisPoints(z.number().int().min(1).max(10_000)).describe(DISCOUNT_PERCENT) }).strict(),
  z.object({ kind: z.literal("betrag"), value: inCents(z.number().int().min(1).max(DISCOUNT_AMOUNT_MAX)).describe(DISCOUNT_AMOUNT) }).strict(),
]);

export const discountOut = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("prozent"), value: inBasisPoints(z.number().int()).describe(DISCOUNT_PERCENT) }),
    z.object({
      kind: z.literal("betrag"),
      value: inCents(z.number().int()).describe(`${DISCOUNT_AMOUNT}; an Storno und Korrektur mit umgekehrtem Vorzeichen des Belegs, auf den sie sich beziehen`),
    }),
  ])
  .nullable()
  .describe("Gesamtrabatt; net, tax und gross enthalten ihn schon, net der Positionen nicht. null = keiner");
