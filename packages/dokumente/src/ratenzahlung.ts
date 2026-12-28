import type { Cents, InvoiceDocumentType, Rate } from "@haben/core";
import { authorData, recipientLines, senderLine } from "./anschrift.ts";
import { companyFilename } from "./dateiname.ts";
import { accountHolder, formatIban } from "./format.ts";
import { invoiceKindTitle, texts, type Language } from "./i18n.ts";
import { footerData, renderBlattPdf, showsCustomerNumber, templateLabels } from "./pdf.ts";
import type { Buyer, InvoiceVariant, Letterhead, Seller } from "./types.ts";

/*
 * Vereinbarung über Ratenzahlung zu einer Rechnung (#4065) im Briefbogen: die Raten mit Termin und Betrag, ihre Summe und das
 * Konto. Der Brief hält nur fest, was in Haben vereinbart ist: ohne Umsatzsteuer und eigene Belegnummer, damit ihn niemand
 * für eine Rechnung hält, und ohne Zinsen oder eine Klausel, nach der bei Verzug alles fällig wird.
 */

export interface RatenzahlungDocument extends Letterhead {
  /** Tag der Vereinbarung (ISO) */
  date: string;
  language: Language;
  seller: Seller;
  buyer: Buyer;
  rechnung: { number: string; issueDate: string; variant?: InvoiceVariant | null; documentType?: InvoiceDocumentType | null };
  installments: readonly Rate[];
}

const LABELS = {
  de: {
    title: "Vereinbarung über Ratenzahlung",
    file: "Ratenzahlung",
    reference: (beleg: string) => `zu ${beleg}`,
    salutation: "Guten Tag,",
    intro: (beleg: string, datum: string, summe: string) =>
      `zu ${beleg} vom ${datum} sind noch ${summe} offen. Wir haben vereinbart, dass Sie diesen Betrag in Raten zahlen:`,
    columns: ["Rate", "Fällig am", "Betrag"],
    row: (nr: number, von: number) => `Rate ${nr} von ${von}`,
    total: "Summe der Raten",
    pay: (konto: string, number: string) =>
      `Bitte überweisen Sie jede Rate bis zu ihrem Termin auf das Konto ${konto} und geben Sie die Rechnungsnummer ${number} an.`,
    unchanged: (beleg: string) => `${beleg} bleibt unverändert. Dieses Schreiben ist selbst keine Rechnung.`,
    greeting: "Mit freundlichen Grüßen",
  },
  en: {
    title: "Instalment agreement",
    file: "Instalment-agreement",
    reference: (beleg: string) => `for ${beleg}`,
    salutation: "Dear Sir or Madam,",
    intro: (beleg: string, datum: string, summe: string) =>
      `${summe} of ${beleg} dated ${datum} is still outstanding. We have agreed that you will pay this amount in instalments:`,
    columns: ["Instalment", "Due on", "Amount"],
    row: (nr: number, von: number) => `Instalment ${nr} of ${von}`,
    total: "Total of all instalments",
    pay: (konto: string, number: string) => `Please transfer each instalment by its due date to ${konto}, quoting invoice number ${number}.`,
    unchanged: (beleg: string) => `${beleg} remains unchanged. This letter is not an invoice.`,
    greeting: "Kind regards",
  },
} as const;

/** Das Konto im Zahlungssatz; null ohne IBAN */
function konto(seller: Seller, language: Language): string | null {
  if (!seller.iban) return null;
  const inhaber = accountHolder(seller);
  const zusatz = [seller.bic ? `BIC ${seller.bic}` : "", inhaber !== seller.name ? `${texts(language).accountHolder}: ${inhaber}` : ""].filter(Boolean);
  return `IBAN ${formatIban(seller.iban)}${zusatz.length > 0 ? ` (${zusatz.join(", ")})` : ""}`;
}

/** Druckfertige Texte für templates/ratenzahlung.typ */
export function ratenzahlungPdfData(doc: RatenzahlungDocument) {
  const { language, seller, buyer, rechnung, installments } = doc;
  const l = LABELS[language];
  const t = texts(language);
  const geld = (cents: Cents) => t.money(cents);
  const summe = geld(installments.reduce((s, r) => s + r.amount, 0));
  const beleg = `${invoiceKindTitle(t, { ...rechnung, kind: "rechnung" })} ${rechnung.number}`;
  const account = konto(seller, language);
  return {
    docTitle: `${l.title} – ${beleg}`,
    ...authorData(seller),
    lang: language,
    title: l.title,
    reference: l.reference(beleg),
    senderLine: senderLine(seller),
    recipient: recipientLines(buyer, seller.land, t),
    meta: [
      { label: t.date_, value: t.date(doc.date) },
      ...(showsCustomerNumber(doc) ? [{ label: t.customerNumber, value: buyer.kundennummer! }] : []),
      { label: t.invoiceNumber, value: rechnung.number },
    ],
    labels: templateLabels(t),
    columns: [...l.columns],
    salutation: buyer.anrede?.trim() ? `${buyer.anrede.trim().replace(/,$/, "")},` : l.salutation,
    intro: l.intro(beleg, t.date(rechnung.issueDate), summe),
    rows: installments.map((r, i) => ({ label: l.row(i + 1, installments.length), due: t.date(r.dueDate), amount: geld(r.amount) })),
    total: { label: l.total, value: summe },
    notes: [...(account ? [l.pay(account, rechnung.number)] : []), l.unchanged(beleg)],
    greeting: `${l.greeting}\n${seller.name}`,
    ...footerData(seller, t, doc),
  };
}

/** Vereinbarung als PDF/A-3b */
export function buildRatenzahlungPdf(doc: RatenzahlungDocument): Uint8Array {
  return renderBlattPdf("ratenzahlung.typ", ratenzahlungPdfData(doc), doc.date, "Vereinbarung über Ratenzahlung", doc);
}

/** Dateiname in der Sprache der Rechnung, etwa „Ratenzahlung-2026-004-Muster-GmbH.pdf“ */
export function ratenzahlungFilename({ language, number, seller }: { language: Language; number: string; seller: Pick<Seller, "name"> }): string {
  return companyFilename(`${LABELS[language].file}-${number}`, seller.name, "pdf");
}
