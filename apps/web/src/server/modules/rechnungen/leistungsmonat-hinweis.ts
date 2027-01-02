import { and, eq, or } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { anzahlungsAbzuege } from "./advance-deductions.ts";
import { loadAdvanceVatPlan } from "./advance-vat-plan.ts";
import { invoiceTaxReader, invoiceVatDate, leistungstag } from "./invoice-tax.ts";
import { ruecknahmeVon } from "./fremdrechnung-ruecknahme.ts";
import { leistungsmonatHinweis } from "./leistungsmonat.ts";

/**
 * Hinweis, wenn der Meldetag in einen anderen Zeitraum fällt und dessen letzte Voranmeldung bereits vor dem
 * Festschreiben gesendet wurde oder von Hand überschriebene Werte enthält.
 */
export async function leistungsmonatHinweisFuer(invoice: typeof schema.invoices.$inferSelect, q: Db | Tx = db): Promise<string | null> {
  if (invoice.status !== "final" || invoice.kind !== "rechnung" || (await ruecknahmeVon(invoice.id, q))) return null;
  const tag = await meldetag(invoice, q);
  if (tag === invoice.issueDate) return null;
  if (invoice.igDeliveryReportDate && !(await invoiceTaxReader(q).invoicePostingAllowed(invoice))) return null;
  const gesendet = await q
    .select({
      year: schema.vatReturns.year,
      month: schema.vatReturns.month,
      sentAt: schema.vatReturns.sentAt,
      source: schema.vatReturns.source,
    })
    .from(schema.vatReturns)
    .where(eq(schema.vatReturns.status, "sent"))
    .orderBy(schema.vatReturns.sentAt);
  if (!gesendet.length) return null;
  return leistungsmonatHinweis(tag, gesendet, { net: await entgelt(invoice, q), tax: invoice.tax }, invoice.lockedAt, invoice.documentType);
}

/**
 * Kz 41 meldet den Schlussrest und die im Anzahlungsplan fälligen Anteile einschließlich Entgeltminderungen.
 * Kz 43 und 48 zählen die Schlussrechnung samt abgezogener Anzahlungen mit Kennzeichen (anzahlungsAbzuege,
 * umsatzsteuer/leistung-belege.ts), sonst der Nettobetrag
 */
async function entgelt(invoice: typeof schema.invoices.$inferSelect, q: Db | Tx): Promise<number> {
  if (invoice.igDeliveryReportDate && invoice.variant === "schluss") {
    const i = schema.invoices;
    const l = schema.invoiceLines;
    const anzahlungen = await q
      .selectDistinct({ id: i.id })
      .from(l)
      .innerJoin(i, eq(i.id, l.deductionOf))
      .where(and(eq(l.invoiceId, invoice.id), eq(i.advanceType, "anzahlung"), or(eq(i.advanceAccounting, "deferred"), eq(i.igAdvanceOnDelivery, true))));
    let netto = invoice.net;
    for (const anzahlung of anzahlungen) {
      const plan = await loadAdvanceVatPlan(anzahlung, q);
      for (const change of plan.changes) {
        if (change.date === invoice.igDeliveryReportDate && (!change.lieferbeleg || change.lieferbeleg.id === invoice.id)) {
          netto += change.shares.reduce((sum, share) => sum + share.base, 0);
        }
      }
    }
    return netto;
  }
  if (invoice.exemptRule !== "leistung") return invoice.net;
  return invoice.net - ((await anzahlungsAbzuege([invoice.id], q)).get(invoice.id) ?? 0);
}

/**
 * Tag, nach dem die Voranmeldung die Rechnung meldet. § 4 UStG und Ausfuhr mit Kennzeichen (#1312) auch bei Ist nach dem
 * Leistungstag, Anzahlungen gar nicht (der Tag ist dann das Rechnungsdatum, also kein Hinweis)
 * (umsatzsteuer/steuerfrei-nach-leistung.ts, Anleitung zur UStVA 2026 unter Kz 43 und 48)
 */
async function meldetag(invoice: typeof schema.invoices.$inferSelect, q: Db | Tx): Promise<string> {
  if (invoice.exemptRule !== "leistung" || (await invoiceTaxReader(q).companyMode(invoice)) !== "ist") return invoiceVatDate(invoice, q);
  return invoice.advanceType === "anzahlung" ? invoice.issueDate : leistungstag(invoice);
}
