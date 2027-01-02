import { addDays, addMonthsAnchored, keepLayout, quoteRecurringProblem } from "@haben/core";
import { eq } from "drizzle-orm";
import { referenzWerte } from "../../../lib/referenzen.ts";
import { schema, type Tx } from "../../db/index.ts";
import { melden } from "../webhooks/index.ts";
import { positionAus } from "./quote-draft-input.ts";
import { lockQuote } from "./quote-lock.ts";
import { getQuote } from "./quotes-read.ts";
import { RecurringError } from "./recurring-error.ts";

/* Wiederkehrende Rechnung aus den laufenden Positionen eines Angebots (#4218) */

/** Vorbelegung des Formulars „Neue Vorlage“ aus dem Angebot */
export async function quoteTemplate(quoteId: string) {
  const found = await getQuote(quoteId);
  if (!found) throw new RecurringError("Angebot nicht gefunden.");
  const { quote, lines } = found;
  const problem = quoteRecurringProblem(quote);
  if (problem) throw new RecurringError(problem);
  return {
    quoteId,
    number: quote.number,
    laufzeit: { minTerm: quote.minTermMonths !== null, notice: quote.noticePeriod !== null },
    vorlage: {
      name: `Angebot ${quote.number}`,
      contactId: quote.contactId ?? "",
      contactPersonId: quote.contactPersonId,
      letterheadProfileId: quote.letterheadProfileId,
      taxTreatment: quote.taxTreatment,
      taxDetails: quote.taxDetails,
      exemptionReason: quote.exemptionReason,
      priceMode: quote.priceMode,
      recurrence: quote.recurrence!,
      ...referenzWerte(quote),
      // Überschrift und Zwischensumme des Abschnitts wandern mit, wie bei den einmaligen Positionen (#2084)
      // Die Vorlage beginnt ohne gegliederte Nummerierung, ihre Zwischensummen zählen also seit der vorigen
      lines: keepLayout(lines, (line) => Boolean(line.recurring), false).map(positionAus),
    },
  };
}

/**
 * Beim Anlegen: das Angebot sperren, nur einmal und nur für denselben Kunden; es gilt damit als angenommen. Liefert die
 * Laufzeit aus dem Angebot, wenn das Formular keine nennt: Mindestlaufzeit ab dem ersten Termin, nur zusammen mit der Frist.
 */
export async function takeOverQuote(
  tx: Tx,
  quoteId: string,
  vorlage: { contactId: string; nextDate: string; minTermEnd?: string | null; noticePeriod?: string | null },
) {
  const quote = await lockQuote(tx, quoteId);
  const problem = quoteRecurringProblem(quote) ?? (quote.contactId === vorlage.contactId ? null : "Die Vorlage geht an den Kunden des Angebots.");
  if (problem) throw new RecurringError(problem);
  if (quote.decision !== "angenommen") {
    await tx.update(schema.quotes).set({ decision: "angenommen", decidedAt: new Date(), updatedAt: new Date() }).where(eq(schema.quotes.id, quoteId));
    await melden(tx, "angebot.angenommen", quoteId);
  }
  const { minTermMonths, noticePeriod } = quote;
  if (vorlage.minTermEnd || vorlage.noticePeriod || !minTermMonths || !noticePeriod) return {};
  const anchor = Number(vorlage.nextDate.slice(8, 10));
  return { minTermEnd: addDays(addMonthsAnchored(vorlage.nextDate, minTermMonths, anchor), -1), noticePeriod };
}
