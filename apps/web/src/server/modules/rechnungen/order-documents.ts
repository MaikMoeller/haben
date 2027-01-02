import { UserError } from "../../errors.ts";
import {
  buildConfirmationPdf,
  type Buyer,
  companyFilename,
  type DeliveryAddress,
  type DeliveryNoteDocument,
  type Letterhead,
  type OrderReferences,
  type Seller,
} from "@haben/dokumente";
import type { UnitLabel } from "@haben/core";
import { asc, eq } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { type Company, loadCompany, loadLetterhead, standardTexte, withCustomLayout } from "../stammdaten/index.ts";
import { orderLines } from "./quote-calculation.ts";
import { withCurrentBuyer, withCurrentSeller } from "./invoice-document.ts";
import { quoteChoices } from "./quote-choices.ts";
import { documentDeliveryAddress } from "./delivery-address.ts";
import { documentReferences, type ReferenceColumns } from "./order-references.ts";
import type { SelectedQuantity } from "./confirmation-selection.ts";
import { quoteDocumentFor } from "./quote-document.ts";
import { today } from "../../today.ts";
import { belegSaetze } from "./beleg-markenprofil.ts";
import { abrufbestaetigungMitPlatzhaltern, mitVorlage } from "./beleg-platzhalter.ts";

/**
 * Die Auftragsbestätigung zum angenommenen Angebot entsteht auf Abruf. Lieferscheine gibt es als eigenen Beleg
 * (delivery-notes.ts), hier steht nur ihr Inhalt. Beide buchen nichts; Positionen und Datum folgen aus dem gespeicherten Beleg, Einleitung und Hinweis aus
 * dem Angebot, ohne eigenen Text dort aus dem aktuellen Standard-Textbaustein (#1494).
 */

export class OrderDocumentError extends UserError {}

/** Mit tx, wie beim Festschreiben einer Auftragsbestätigung (#1572), gesperrt bis zum Ende der Transaktion */
export async function acceptedQuote(id: string, tx?: Tx) {
  const q = tx ?? db;
  const query = q.select().from(schema.quotes).where(eq(schema.quotes.id, id));
  // Die Auswahl der Kundschaft ändert sich zusammen mit der Entscheidung; beim Festschreiben beides gemeinsam lesen
  const [quote] = await (tx ? query.for("share") : query);
  if (quote?.status !== "final" || !quote.number || !quote.seller || !quote.buyer) {
    throw new OrderDocumentError("Nur festgeschriebene Angebote haben Auftragsbestätigung und Lieferschein.");
  }
  if (quote.decision !== "angenommen" || !quote.decidedAt) throw new OrderDocumentError("Das Angebot ist nicht als angenommen markiert.");
  const lines = await q.select().from(schema.quoteLines).where(eq(schema.quoteLines.quoteId, id)).orderBy(asc(schema.quoteLines.position));
  const choices = await quoteChoices(id, q);
  return { quote: { ...quote, number: quote.number, seller: quote.seller, buyer: quote.buyer, decidedAt: quote.decidedAt }, lines, choices };
}

type AcceptedQuote = Awaited<ReturnType<typeof acceptedQuote>>;

/** Absender der Auftragsbestätigung; Nummern, die beim Festschreiben des Angebots noch fehlten (#3831), kommen aus den Firmendaten von heute */
function confirmationSeller(seller: Seller, company: Company): Seller {
  const { steuernummer, ustId } = company;
  return { ...(steuernummer ? { steuernummer } : {}), ...(ustId ? { ustId } : {}), ...withCurrentSeller(seller, company) };
}

/**
 * Inhalt der Auftragsbestätigung zum angenommenen Angebot, auf Abruf wie festgeschrieben (#1572): nur die Positionen nach
 * der Auswahl des Kunden, auf Wunsch mit dem Zahlungsplan, Anschriften aus den aktuellen Stammdaten. Kopf- und Fußtext
 * kommen aus dem Standard der Auftragsbestätigung (#4387), ohne ihn aus dem Angebot
 */
export async function confirmationQuoteDocument(q: Db | Tx, { quote, lines, choices }: AcceptedQuote, company: Company, selection?: SelectedQuantity[]) {
  const standard = await standardTexte("auftragsbestaetigung", quote.seller.profil?.id, q);
  const texte = mitVorlage(quote);
  const mitStandard = { intro: standard.kopf || texte.intro, note: standard.fuss || texte.note };
  const buyer = await withCurrentBuyer(q, quote.buyer, quote.contactId);
  return quoteDocumentFor({ ...quote, ...mitStandard }, lines, confirmationSeller(quote.seller, company), buyer, quote.number, {
    choices,
    withPlan: quote.paymentPlanInConfirmation,
    selection,
  });
}

/** Inhalt der Auftragsbestätigung auf Abruf zum angenommenen Angebot, datiert auf die Annahme */
export async function abrufbestaetigung(quoteId: string) {
  const accepted = await acceptedQuote(quoteId);
  const { quote } = accepted;
  if (orderLines(quote, accepted.lines, accepted.choices).length === 0)
    throw new OrderDocumentError("Keine einmalige Position gewählt; es gibt nichts zu bestätigen.");
  const company = await loadCompany();
  // Platzhalter mit den Werten der Bestätigung (gewählte Positionen), nicht mit denen des Angebots (#1334); unter der Summe
  // steht der eigene Satz der Bestätigung, nicht der Schlusssatz des Angebots (#1211)
  const datum = today(quote.decidedAt);
  const inhalt = await confirmationQuoteDocument(db, accepted, company);
  const doc = abrufbestaetigungMitPlatzhaltern(inhalt, await belegSaetze(db, company, quote), datum);
  // Wie beim Festschreiben (order-confirmations.ts): Das Angebot geht ohne die Nummern, die Bestätigung nicht (#3831)
  if (!doc.seller.steuernummer && !doc.seller.ustId) throw new OrderDocumentError("Firmendaten: Steuernummer oder USt-IdNr. fehlt.");
  const filename = companyFilename(`${quote.language === "en" ? "Order-confirmation" : "Auftragsbestaetigung"}-${quote.number}`, doc.seller.name, "pdf");
  return { quote, doc, datum, filename };
}

export async function abrufbestaetigungPdf({ quote, doc, datum }: Awaited<ReturnType<typeof abrufbestaetigung>>) {
  return withCustomLayout("auftragsbestaetigung", await loadLetterhead(db, quote.seller.profil?.id), (letterhead) =>
    buildConfirmationPdf({ ...doc, ...letterhead }, datum),
  );
}

export async function confirmationPdf(quoteId: string) {
  const bestaetigung = await abrufbestaetigung(quoteId);
  return { pdf: await abrufbestaetigungPdf(bestaetigung), filename: bestaetigung.filename };
}

export interface DeliverySource {
  number: string;
  issueDate: string;
  date: string;
  deliveryDate: string;
  /** Leistungszeitraum des Belegs (#1865) */
  serviceFrom: string | null;
  serviceTo: string | null;
  seller: Seller;
  buyer: Buyer;
  contactId: string | null;
  language: "de" | "en";
  /** Gegliederte Nummern (#2259) wie im Beleg, aus dem der Lieferschein kommt */
  groupedNumbering: boolean;
  /** heading und subtotalAfter: Gliederung wie auf Rechnung und Angebot (#2084); die Zwischensumme schließt eine Gruppe (#2259) */
  lines: {
    description: string;
    detail: string;
    itemNumber: string;
    quantity: number;
    unit: string;
    heading: string;
    textAfter: string | null;
    subtotalAfter: boolean;
  }[];
  /** Referenzen des Belegs; die Lieferscheinnummer nennt der Lieferschein nicht noch einmal */
  references: OrderReferences;
  /** Abweichende Lieferanschrift des Belegs (#913); null = die des Kunden */
  deliveryAddress: DeliveryAddress | null;
}

/** Referenzen für den Lieferschein: alle des Belegs, seine Lieferscheinnummer nennt er nicht noch einmal */
export function orderReferencesOf(row: ReferenceColumns): OrderReferences {
  const { despatchAdvice: _despatchAdvice, ...references } = documentReferences(row).references ?? {};
  return references;
}

/**
 * Inhalt des Lieferscheins ohne Briefpapier: Absender und Kunde mit heutigem Namen und heutiger Anschrift, die übrigen
 * Angaben wie auf dem Beleg, aus dem er kommt. `kind` null: freier Lieferschein ohne vorausgehenden Beleg (#390), ohne Bezug
 */
export async function deliveryNoteContent(
  q: Db | Tx,
  kind: "auftragsbestaetigung" | "rechnung" | null,
  base: Omit<DeliverySource, "number" | "issueDate"> & Partial<Pick<DeliverySource, "number" | "issueDate">>,
  { intro, note }: { intro: string; note: string },
) {
  const seller = withCurrentSeller(base.seller, await loadCompany(q));
  const buyer = await withCurrentBuyer(q, base.buyer, base.contactId);
  return {
    ...(kind && base.number && base.issueDate ? { reference: { kind, number: base.number, issueDate: base.issueDate } } : {}),
    deliveryDate: base.deliveryDate,
    // Der Zeitraum endet im Dokument mit deliveryDate; ein eigenes Lieferdatum steht deshalb allein
    ...(base.serviceFrom && base.deliveryDate === base.serviceTo ? { serviceFrom: base.serviceFrom } : {}),
    date: base.date,
    seller,
    buyer,
    language: base.language,
    ...(base.groupedNumbering ? { groupedNumbering: true } : {}),
    references: base.references,
    ...documentDeliveryAddress(base),
    ...(intro ? { intro } : {}),
    ...(note ? { note } : {}),
    lines: base.lines.map((l, i) => ({
      position: i + 1,
      description: l.description,
      ...(l.detail ? { detail: l.detail } : {}),
      ...(l.itemNumber ? { itemNumber: l.itemNumber } : {}),
      heading: l.heading,
      ...(l.textAfter ? { textAfter: l.textAfter } : {}),
      // Ohne Preise steht keine Zwischensumme da, sie schließt aber die Gruppe der gegliederten Nummern
      subtotalAfter: l.subtotalAfter,
      quantity: l.quantity,
      unit: l.unit as UnitLabel,
    })),
  } satisfies Omit<DeliveryNoteDocument, keyof Letterhead>;
}
