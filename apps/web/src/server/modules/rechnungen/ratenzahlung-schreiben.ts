import type { Rate } from "@haben/core";
import { buildRatenzahlungPdf, ratenzahlungFilename } from "@haben/dokumente";
import { desc, eq } from "drizzle-orm";
import { db, schema, type Tx } from "../../db/index.ts";
import { generatedPdf, storeGeneratedPdf } from "../../erzeugtes-pdf.ts";
import { loadCompany, loadLetterhead, mitBriefpapier, mitEingebautemLayout } from "../stammdaten/index.ts";
import { profilDerRechnung } from "./dunning.ts";
import { withCurrentBuyer, withCurrentSeller } from "./invoice-document.ts";
import { InvoiceError } from "./invoice-error.ts";

/*
 * Das Schreiben zur Ratenzahlung (#4065): Es entsteht beim Vereinbaren, geht an den Kunden und bleibt deshalb wie eine Mahnung
 * im Dokumentenspeicher, auch wenn die Vereinbarung später aufgehoben ist.
 */

/** Setzt das Schreiben im Markenprofil der Rechnung mit den heutigen Angaben beider Seiten und legt es ab; liefert den SHA-256 */
export async function schreibenAblegen(tx: Tx, invoiceId: string, installments: Rate[], today: string): Promise<string> {
  const [invoice] = await tx.select().from(schema.invoices).where(eq(schema.invoices.id, invoiceId));
  if (!invoice?.seller || !invoice.buyer || !invoice.number) throw new InvoiceError("Rechnung nicht gefunden.");
  const letterhead = await mitEingebautemLayout("rechnung", await loadLetterhead(tx, await profilDerRechnung(invoiceId, tx)), undefined, tx);
  const { number, issueDate, variant, documentType, language } = invoice;
  const pdf = buildRatenzahlungPdf({
    ...letterhead,
    date: today,
    language,
    seller: withCurrentSeller(invoice.seller, await loadCompany(tx)),
    buyer: await withCurrentBuyer(tx, invoice.buyer, invoice.contactId),
    rechnung: { number, issueDate, variant, documentType },
    installments,
  });
  return storeGeneratedPdf(tx, await mitBriefpapier(pdf, letterhead));
}

/** Das gespeicherte Schreiben samt Dateiname; null, wenn es die Vereinbarung nicht gibt */
export async function loadRatenzahlungPdf(id: string): Promise<{ pdf: Buffer; filename: string } | null> {
  const { installmentPlans, invoices } = schema;
  const [row] = await db
    .select({ sha256: installmentPlans.pdfSha256, number: invoices.number, language: invoices.language, seller: invoices.seller })
    .from(installmentPlans)
    .innerJoin(invoices, eq(invoices.id, installmentPlans.invoiceId))
    .where(eq(installmentPlans.id, id));
  if (!row) return null;
  const { sha256, language, number, seller } = row;
  return { pdf: (await generatedPdf(null, sha256))!, filename: ratenzahlungFilename({ language, number: number!, seller: seller! }) };
}

/** Alle Vereinbarungen zu einer Rechnung, die neueste zuerst; höchstens die erste gilt noch */
export function ratenzahlungenZu(invoiceId: string) {
  const { id, agreedOn, calledOn, liftedOn, installments, createdAt } = schema.installmentPlans;
  return db
    .select({ id, agreedOn, calledOn, liftedOn, installments })
    .from(schema.installmentPlans)
    .where(eq(schema.installmentPlans.invoiceId, invoiceId))
    .orderBy(desc(createdAt));
}
