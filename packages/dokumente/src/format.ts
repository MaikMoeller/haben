import { parseTextBlocks, parseTextFormatting, skontoFristen, type FormattedTextRun, type SkontoFrist, type TextBlock } from "@haben/core";
import { correctedTexts, TEXTS, type Texts } from "./i18n.ts";
import type { DirectDebit, InvoiceDocument, OrderReferences, Seller } from "./types.ts";

/** "2026-10-02" → "02.10.2026" */
export function formatDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return `${day}.${month}.${year}`;
}

/** IBAN in Vierergruppen: "DE89 3704 0044 0532 0130 00" */
export function formatIban(iban: string): string {
  return compactIban(iban)
    .replace(/(.{4})/g, "$1 ")
    .trim();
}

export function compactIban(iban: string): string {
  return iban.replace(/\s+/g, "").toUpperCase();
}

/** Gutschriftartige Belege (Storno, Korrektur) gehen als Typ 381 mit positiven Beträgen ins XML. */
export function isCreditNote(doc: Pick<InvoiceDocument, "kind">): boolean {
  return doc.kind !== "rechnung";
}

/** Leistungszeitraum oder -datum; ohne Angabe gilt das Rechnungsdatum. */
export function servicePeriod(doc: InvoiceDocument): { from: string; to: string } {
  const from = doc.serviceFrom ?? doc.serviceTo ?? doc.issueDate;
  const to = doc.serviceTo ?? from;
  return { from, to };
}

type PaymentFields = Pick<
  InvoiceDocument,
  "kind" | "totals" | "issueDate" | "dueDate" | "skonto" | "directDebit" | "paidPayment" | "paymentText" | "statusPaymentText" | "skontoTexts" | "corrects"
>;

export function paidInvoicePayment(doc: Pick<InvoiceDocument, "kind" | "totals" | "paidPayment">): InvoiceDocument["paidPayment"] {
  return doc.kind === "rechnung" && doc.totals.gross > 0 ? doc.paidPayment : undefined;
}

/** Lastschrift nur auf einer Rechnung mit Zahlbetrag; Storno und Erstattung laufen nicht über das Mandat */
export function collectedByDirectDebit(doc: Pick<InvoiceDocument, "kind" | "totals" | "directDebit">): doc is typeof doc & { directDebit: DirectDebit } {
  return doc.kind === "rechnung" && doc.totals.gross > 0 && doc.directDebit !== undefined;
}

/** Abtretung nur auf einer noch zu überweisenden Rechnung. */
export function activeFactoring(doc: InvoiceDocument): InvoiceDocument["factoring"] {
  return doc.kind === "rechnung" && doc.totals.gross > 0 && !paidInvoicePayment(doc) && !collectedByDirectDebit(doc) ? doc.factoring : undefined;
}

/** Konto für XML, GiroCode und IBAN-Prüfung. Bei Factoring gehört die BIC des Verkäufers nicht zum Konto. */
export function invoicePaymentAccount(doc: InvoiceDocument): { iban?: string; name: string; bic?: string } {
  const factoring = activeFactoring(doc);
  return factoring
    ? { iban: factoring.iban, name: factoring.accountHolder?.trim() || factoring.name }
    : { iban: doc.seller.iban, name: accountHolder(doc.seller), bic: doc.seller.bic };
}

/** Skontostufen mit Frist und Betrag; nur auf Rechnungen mit Zahlbetrag, nicht auf Storno und Korrektur */
export function invoiceSkonto(doc: PaymentFields): SkontoFrist[] {
  return doc.kind === "rechnung" && doc.skonto && !paidInvoicePayment(doc) ? skontoFristen(doc.skonto, doc.issueDate, doc.totals.gross) : [];
}

/** Zahlungssatz unter der Summe, mit Skonto je Stufe; das XML bleibt wie BT-20 und BT-120 deutsch (siehe i18n.ts) */
export function paymentSentence(doc: PaymentFields, t: Texts = TEXTS.de): string {
  // Auch ein positives Korrekturstorno bestätigt nur die Stornierung (https://github.com/Speicherstadt/haben/pull/821#issuecomment-6849630322).
  if (doc.kind === "storno") return doc.statusPaymentText ?? correctedTexts(t, doc.corrects).cancellation;
  // Eine Rechnungskorrektur belegt eine Minderung, noch keine Auszahlung (Verrechnung: #274).
  if (doc.totals.gross < 0 && doc.kind === "korrektur") return doc.statusPaymentText ?? correctedTexts(t, doc.corrects).correction;
  if (doc.totals.gross < 0) return doc.statusPaymentText ?? t.noPayment;
  if (doc.totals.gross === 0) return doc.statusPaymentText ?? t.noPayment;
  const paid = paidInvoicePayment(doc);
  if (paid) return doc.statusPaymentText ?? t.paidOn(t.date(paid.paidOn), paid.paidVia);
  if (collectedByDirectDebit(doc)) {
    if (doc.statusPaymentText) return doc.statusPaymentText;
    const d = doc.directDebit;
    return t.directDebit(t.money(doc.totals.gross), t.date(d.collectionDate), formatIban(d.debtorIban), d.mandateReference, d.creditorId);
  }
  const skonto = invoiceSkonto(doc).map(
    (s, index) => doc.skontoTexts?.[index] ?? t.skonto(t.percent(s.percent), t.date(s.until), t.money(s.amount), t.money(s.payable)),
  );
  return [doc.paymentText ?? (doc.dueDate ? t.payBy(t.date(doc.dueDate)) : ""), ...skonto].filter(Boolean).join(" ");
}

/** Die Zahlungsangaben der Abtretung stehen zusammen im PDF. */
export function pdfPaymentText(doc: InvoiceDocument, t: Texts): string {
  const factoring = activeFactoring(doc);
  if (!factoring) return paymentSentence(doc, t);
  const { name: holder } = invoicePaymentAccount(doc);
  return [
    paymentSentence({ ...doc, paymentText: undefined }, t),
    `${t.payee}: ${factoring.name}`,
    holder !== factoring.name ? `${t.accountHolder}: ${holder}` : "",
    `IBAN ${formatIban(factoring.iban)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function countryName(code: string, locale = "de"): string {
  return new Intl.DisplayNames([locale], { type: "region" }).of(code.toUpperCase()) ?? code;
}

/** Name für GiroCode und Zahlungskonto (BT-85): der Kontoinhaber, sonst der Firmenname */
export function accountHolder(seller: Pick<Seller, "name" | "kontoinhaber">): string {
  return seller.kontoinhaber?.trim() || seller.name;
}

/** Reihenfolge im Kopfblock: was der Kunde zum Zuordnen braucht, zuerst */
const REFERENCE_KEYS = [
  "buyerOrder",
  "contract",
  "project",
  "sellerOrder",
  "despatchAdvice",
  "receivingAdvice",
  "tender",
  "invoicedObject",
  "buyerAccounting",
] as const;

/**
 * Nur die gesetzten Referenzen, getrimmt und ohne Steuerzeichen; Leerzeichen allein zählen als keine. Steuerzeichen (etwa
 * aus einer kopierten Bestellnummer) kann keine Schrift im PDF/A setzen, und die meisten verbietet XML 1.0 (Production [2] Char).
 */
export function presentReferences(references: OrderReferences | undefined): OrderReferences {
  const present: OrderReferences = {};
  for (const key of [...REFERENCE_KEYS, "invoicedObjectScheme"] as const) {
    const value = references?.[key]?.replace(/\p{Cc}/gu, "").trim();
    if (value) present[key] = value;
  }
  return present;
}

/** Zeile im Infoblock; group „referenz“ bei weiteren Referenzen, die ein Layout gesondert setzen kann; ohne Gruppe setzt templateInputs „kerndaten“ (meta[].group im Feldvertrag) */
export interface MetaZeile {
  label: string;
  value: string;
  group?: "referenz";
}

/**
 * Zeilen für den Kopfblock im PDF: „Ihre Bestellung 4500012345“ usw. in der Reihenfolge von REFERENCE_KEYS. Die Bestellung
 * des Kunden zählt zu den Kerndaten (oft verlangt); alle anderen sind weitere Referenzen. Das Schema des Abrechnungsobjekts
 * (BT-18-1) steht nur in der E-Rechnung.
 */
export function referenceMeta(references: OrderReferences | undefined, t: Pick<Texts, "orderReferences">): MetaZeile[] {
  const present = presentReferences(references);
  return REFERENCE_KEYS.flatMap((key) =>
    present[key] ? [{ label: t.orderReferences[key], value: present[key], ...(key === "buyerOrder" ? {} : { group: "referenz" as const }) }] : [],
  );
}

/**
 * Ein Belegtext in den drei Formen des Feldvertrags, etwa `intro`, `introFormatted` und `introBlocks` (#1977): getrimmt,
 * in Abschnitten und in Absätzen und Listen; alle drei null ohne Text.
 */
export function belegText<K extends string>(name: K, text: string | null | undefined) {
  const trimmed = text?.trim() || null;
  return {
    [name]: trimmed,
    [`${name}Formatted`]: trimmed ? parseTextFormatting(trimmed) : null,
    [`${name}Blocks`]: trimmed ? parseTextBlocks(trimmed) : null,
  } as Record<K, string | null> & Record<`${K}Formatted`, FormattedTextRun[] | null> & Record<`${K}Blocks`, TextBlock[] | null>;
}
