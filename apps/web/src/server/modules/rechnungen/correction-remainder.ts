import { formatEuro, totalsFromTaxes } from "@haben/core";
import { and, eq, isNotNull, or } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import type { LineInput } from "./draft-schema.ts";
import { InvoiceError } from "./invoice-error.ts";
import { correctionBasis } from "./invoice-taxes.ts";
import type { Invoice } from "./invoices.ts";
import { invoiceEntgeltWrittenOff } from "./zahlungsstand.ts";

/**
 * Rechnungsrest in Belegwährung, unabhängig von Zahlungen. Die Schlussrechnung enthält die Abzüge bereits
 * (§ 14 Abs. 5 Satz 2 UStG), der Gesamtstand auch die Steuer der Korrekturen (§ 17 Abs. 1 UStG, #2079).
 */
async function remainder(invoice: Invoice, q: Db | Tx) {
  if (invoice.kind !== "rechnung" || invoice.status !== "final" || invoice.variant !== "schluss") return null;
  const { document } = await correctionBasis(q, invoice.id);
  const { gross } = totalsFromTaxes(document);
  const writtenOff = gross > 0 ? (await invoiceEntgeltWrittenOff(invoice.id, q)).amount : 0;
  const problem =
    gross <= 0
      ? "Es bleibt kein Restbetrag zum Korrigieren."
      : writtenOff > 0
        ? `${formatEuro(writtenOff)} sind als Skonto oder Forderungsausfall ausgebucht. Hebe zuerst die Ausbuchung auf.`
        : (await hasAssignments(invoice.id, q))
          ? "Beim Zusammenfassen nach Steuersatz würden Kostenstellen oder eigene Erlöskonten verloren gehen. Prüfe die Beträge und Zuordnungen im Korrekturentwurf."
          : null;
  return { gross, problem, document };
}

/** Die automatische Auswahl verdichtet je Steuersatz. Dabei würden Zuordnungen aus Rechnung und Korrekturen entfallen. */
async function hasAssignments(id: string, q: Db | Tx): Promise<boolean> {
  const { invoices, invoiceLines } = schema;
  const [zuordnung] = await q
    .select({ id: invoiceLines.id })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(
      and(
        eq(invoices.status, "final"),
        or(eq(invoices.id, id), and(eq(invoices.correctsId, id), eq(invoices.kind, "korrektur"))),
        or(isNotNull(invoiceLines.kost1Id), isNotNull(invoiceLines.kost2Id), isNotNull(invoiceLines.ownAccountId)),
      ),
    )
    .limit(1);
  return Boolean(zuordnung);
}

/** Im Entwurf rechnet der Editor die Steuer aus dem Gesamtstand (#2079). An der Schlussrechnung zeigt das Menü
 * den Rest als Vorschau. Beim Anlegen wird er unter der Rechnungssperre neu geprüft. */
export async function correctionDetails(invoice: Invoice) {
  const basis =
    invoice.status === "draft" && invoice.kind === "korrektur" && invoice.correctsId ? (await correctionBasis(db, invoice.correctsId)).document : null;
  const rest = await remainder(invoice, db);
  return { correctionBasis: basis, correctionRemainder: rest && { gross: rest.gross, problem: rest.problem } };
}

/** Eine bearbeitbare Position je Satz. Die Rabatte, Abschläge und bisherigen Korrekturen sind schon abgezogen. */
export async function remainingLines(invoice: Invoice, tx: Tx): Promise<LineInput[]> {
  const rest = await remainder(invoice, tx);
  if (!rest) throw new InvoiceError("Den gesamten Restbetrag kannst du nur für eine Schlussrechnung übernehmen.");
  if (rest.problem) throw new InvoiceError(rest.problem);
  const description = invoice.language === "en" ? "Remaining amount of final invoice" : "Restbetrag der Schlussrechnung";
  return rest.document
    .filter((t) => t.base !== 0 || t.tax !== 0)
    .sort((a, b) => b.rate - a.rate)
    .map((t) => ({
      description: `${description} ${invoice.number}`,
      quantity: 1000,
      unit: "Psch.",
      unitPrice: -(invoice.priceMode === "brutto" ? t.base + t.tax : t.base),
      taxRate: t.rate as LineInput["taxRate"],
    }));
}
