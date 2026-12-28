import type { MetaZeile } from "./format.ts";
import { texts } from "./i18n.ts";
import { kontoText } from "./offene-rechnungen.ts";
import { pdfData, renderQuotePdfData } from "./pdf.ts";
import type { Address, InvoiceDocument } from "./types.ts";

/**
 * Blatt der Gutschrift (§ 14 Abs. 2 Satz 5 UStG, #1208): Aussteller ist der Leistungsempfänger, also stehen sein Briefkopf
 * und Fuß darauf und der Leistende (seller) im Anschriftfeld. Steuernummer und USt-IdNr. sind die des Leistenden
 * (§ 14 Abs. 4 Satz 1 Nr. 2 UStG), der Titel „Gutschrift“ ist Pflicht (Nr. 10).
 */
export function selfBillingPdfData(doc: InvoiceDocument) {
  const { seller: supplier, selfBilledBy: issuer } = doc;
  if (!issuer) throw new Error("Gutschrift ohne Aussteller");
  const t = texts(doc.language, doc.currency);
  const { name, strasse, plz, ort, land, adresszusatz } = supplier;
  // Ohne die eigene Bankverbindung: Gezahlt wird an den Leistenden, im Fuß sähe sie wie das Zahlungsziel aus
  const { iban: _iban, bic: _bic, bank: _bank, kontoinhaber: _kontoinhaber, ...sender } = issuer;
  const data = pdfData({ ...doc, seller: sender, buyer: { name, strasse, plz, ort, land, adresszusatz } satisfies Address & { name: string } });
  const { title } = t.documentTypes.gutschrift;
  const meta: MetaZeile[] = [
    { label: t.selfBilling.number, value: doc.number },
    // Datum und Leistungszeitraum wie auf der Rechnung; davor steht dort nur die Rechnungsnummer
    ...data.meta.slice(1).map((row) => (row.label === t.invoiceDate ? { ...row, label: t.date_ } : row)),
    ...(supplier.steuernummer ? [{ label: t.selfBilling.taxNumber, value: supplier.steuernummer }] : []),
    ...(supplier.ustId ? [{ label: t.buyerVatId, value: supplier.ustId }] : []),
  ];
  return {
    ...data,
    title,
    docTitle: `${title} ${doc.number}`,
    meta,
    payment: t.selfBilling.payment(t.date(doc.dueDate), kontoText(supplier, doc.language ?? "de")),
  };
}

export function renderSelfBillingPdf(doc: InvoiceDocument): Uint8Array {
  return renderQuotePdfData(selfBillingPdfData(doc), doc.issueDate, doc);
}
