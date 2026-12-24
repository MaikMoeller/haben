import { inBasisPoints, inCents } from "@haben/core";
import { z } from "zod";

/** Steuerfelder der Belegantwort; die Satzanteile bleiben neben der ausgewiesenen Originalsteuer sichtbar. */
export const documentTaxShape = {
  vorsteuerAnteil: inBasisPoints(z.number().int().min(0).max(10_000))
    .nullable()
    .describe(
      "Abziehbarer Anteil in Basispunkten; bei Entwürfen null = Vorgabe von Firma oder Betrieb, gebucht historisch festgehalten. Gebucht null bei gemischtem Abzug (Positionen verschiedener Betriebe): je Position, siehe lines[].vorsteuerAnteil",
    ),
  vorsteuerAbzug: z
    .boolean()
    .describe(
      "Gespeichert: wenigstens ein Steuersatz oder eine Position erlaubt Vorsteuerabzug; Rückfall für Altbelege ohne Anteil. Bei gemischtem Abzug (vorsteuerAnteil null, lines[].vorsteuerAnteil gesetzt) gilt der Anteil je Position, nicht 100 %",
    ),
  amounts: z
    .array(
      z.object({
        taxRate: inBasisPoints(z.number().int()).describe("Basispunkte"),
        net: inCents(z.number().int()),
        tax: inCents(z.number().int()),
        originalNet: inCents(z.number().int()).nullable().describe("Netto laut Beleg in currency; null bei Belegen in Euro"),
        originalTax: inCents(z.number().int())
          .nullable()
          .describe("Steuer laut Beleg in currency; mit reverseCharge zählt nur tax, die Haben aus dem Netto in Euro rechnet; null bei Belegen in Euro"),
        vorsteuerAnteil: inBasisPoints(z.number().int().min(0).max(10_000))
          .nullable()
          .describe(
            "Abziehbarer Anteil in Basispunkten; null erbt den Beleganteil, bei gemischtem Abzug gilt der Anteil je Position (lines[].vorsteuerAnteil)",
          ),
      }),
    )
    .describe("Beträge je Steuersatz in Euro-Cent; bei Fremdwährung 0, solange exchangeRate fehlt, und daneben die laut Beleg"),
};
