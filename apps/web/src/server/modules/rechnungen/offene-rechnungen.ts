import { type Cents, offenInBelegwaehrung, summenJeWaehrung, waehrungZuerst } from "@haben/core";
import {
  buildOffeneRechnungenPdf,
  type InvoiceFileFacts,
  type OffeneRechnung,
  type OffeneRechnungenDocument,
  offeneRechnungenFilename,
  type Seller,
  type Zahlkonto,
} from "@haben/dokumente";
import { eq, inArray, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { db, schema } from "../../db/index.ts";
import { today as serverToday } from "../../today.ts";
import { loadCompany, loadLetterhead, mitBriefpapier, mitEingebautemLayout } from "../stammdaten/index.ts";
import { buyerFrom, draftSeller } from "./invoice-document.ts";
import { InvoiceError } from "./invoice-error.ts";
import { invoiceDocumentTotalsById } from "./invoice-taxes.ts";
import { listInvoicesOfContact } from "./invoices.ts";

/*
 * Übersicht offener Rechnungen eines Kunden (#4060): alles Festgeschriebene mit offenem Betrag aus der Rechnungsliste, also
 * auch Korrekturen und Erstattungen aus Stornos bezahlter Rechnungen, damit die Summe der Liste entspricht (wie
 * invoiceSummary). Eine Auskunft: Sie liest nur. Haben speichert das Blatt nicht, das E-Mail-Protokoll hält den Versand fest.
 */

export const NICHTS_OFFEN = "Für diesen Kunden ist keine Rechnung offen.";

/** Zeile der Übersicht samt dem, was Seite und Versand zur Rechnung brauchen */
export type OffeneRechnungZeile = OffeneRechnung & { id: string; datei: Omit<InvoiceFileFacts, "number"> | null };

export interface OffeneRechnungenUebersicht {
  heute: string;
  contact: typeof schema.contacts.$inferSelect;
  rechnungen: OffeneRechnungZeile[];
  summen: { waehrung: string; offen: Cents }[];
  /** Kennung dieses Stands: Ändert sich ein offener Betrag bis zum Senden, passte der Text der E-Mail nicht mehr zum Blatt */
  stand: string;
}

type Listenzeile = Awaited<ReturnType<typeof listInvoicesOfContact>>[number];

const mitOffenem = (zeilen: Listenzeile[]) => zeilen.filter((z) => z.status === "final" && z.open !== 0);
/** Ohne offene Rechnung gibt es nichts zu verschicken; Korrekturen und Erstattungen allein sind ein Guthaben des Kunden */
const schuldetEtwas = (zeilen: readonly { kind: string; open: Cents }[]) => zeilen.some((z) => z.kind === "rechnung" && z.open > 0);

/** Ob der Kunde offene Rechnungen hat, für den Knopf am Kontakt */
export async function hatOffeneRechnungen(contactId: string, today = serverToday()): Promise<boolean> {
  return schuldetEtwas(mitOffenem(await listInvoicesOfContact(today, contactId)));
}

/** Währung, Zahlungsart, Abtretung und Datei der Rechnungen; die Liste führt sie nicht */
async function belegangaben(ids: string[]) {
  if (ids.length === 0) return new Map<string, never>();
  const { invoices } = schema;
  const rows = await db
    .select({
      id: invoices.id,
      currency: invoices.currency,
      paymentMethod: invoices.paymentMethod,
      factoring: invoices.factoring,
      language: invoices.language,
      format: invoices.format,
      seller: invoices.seller,
      hatPdf: sql<boolean>`(${invoices.pdf} is not null or ${invoices.pdfSha256} is not null)`,
    })
    .from(invoices)
    .where(inArray(invoices.id, ids));
  return new Map(rows.map((row) => [row.id, row]));
}

/** Das Konto, wie es auf der Rechnung steht; ohne eigenen Eintrag lautet es auf den damaligen Firmennamen (wie withCurrentSeller) */
function kontoDerRechnung(seller: Seller | null): Zahlkonto | null {
  if (!seller?.iban) return null;
  const { iban, bic, bank, name } = seller;
  return { iban, kontoinhaber: seller.kontoinhaber?.trim() || name, ...(bic ? { bic } : {}), ...(bank ? { bank } : {}) };
}

/** Stand der offenen Rechnungen heute; null ohne den Kontakt, leere Liste ohne offene Beträge */
export async function offeneRechnungen(contactId: string, today = serverToday()): Promise<OffeneRechnungenUebersicht | null> {
  const [contact] = await db.select().from(schema.contacts).where(eq(schema.contacts.id, contactId));
  if (!contact) return null;
  const offen = mitOffenem(await listInvoicesOfContact(today, contactId));
  const ids = offen.map((z) => z.id);
  const [angaben, summen] = await Promise.all([belegangaben(ids), invoiceDocumentTotalsById(ids)]);
  const rechnungen = offen
    .map((zeile): OffeneRechnungZeile => {
      const { currency, paymentMethod, factoring, language, format, seller, hatPdf } = angaben.get(zeile.id)!;
      const gross = currency === "EUR" ? zeile.gross : summen.get(zeile.id)!.gross;
      const { id, kind, variant, documentType, issueDate, dueDate } = zeile;
      return {
        id,
        kind,
        variant,
        documentType,
        number: zeile.number ?? "",
        issueDate,
        dueDate,
        currency,
        gross,
        open: offenInBelegwaehrung({ brutto: gross, bruttoEuro: zeile.gross, offenEuro: zeile.open }),
        umgerechnet: currency !== "EUR" && zeile.open !== zeile.gross,
        ueberfaellig: zeile.listStatus === "ueberfaellig",
        zuRechnung: zeile.correctsNumber,
        paymentMethod,
        konto: kontoDerRechnung(seller),
        ...(factoring ? { factoring } : {}),
        datei: hatPdf ? { kind, variant, documentType, language, format, seller } : null,
      };
    })
    .sort((a, b) => waehrungZuerst(a.currency, b.currency) || a.issueDate.localeCompare(b.issueDate) || a.number.localeCompare(b.number, "de"));
  return {
    heute: today,
    contact,
    rechnungen,
    summen: summenJeWaehrung(rechnungen.map((r) => ({ waehrung: r.currency, offen: r.open }))),
    stand: createHash("sha256")
      .update(JSON.stringify([today, rechnungen.map((r) => [r.id, r.open])]))
      .digest("hex"),
  };
}

/** Wie offeneRechnungen, für Blatt und Versand: ohne offene Rechnung ein Fachfehler */
export async function offeneRechnungenZumSenden(contactId: string, today = serverToday()): Promise<OffeneRechnungenUebersicht | null> {
  const uebersicht = await offeneRechnungen(contactId, today);
  if (uebersicht && !schuldetEtwas(uebersicht.rechnungen)) throw new InvoiceError(NICHTS_OFFEN);
  return uebersicht;
}

/** Das Blatt mit den heutigen Angaben von Firma und Kunde im Markenprofil; das Zahlungskonto kommt aus den Rechnungen */
export async function uebersichtBlatt({ heute, contact, rechnungen, summen }: OffeneRechnungenUebersicht): Promise<{ pdf: Uint8Array; filename: string }> {
  const letterhead = await mitEingebautemLayout("rechnung", await loadLetterhead(db, contact.letterheadProfileId));
  const seller = await draftSeller(db, await loadCompany(), {
    bankverbindungId: contact.bankverbindungId,
    letterheadProfileId: contact.letterheadProfileId,
  });
  const doc: OffeneRechnungenDocument = { ...letterhead, date: heute, language: contact.language, seller, buyer: buyerFrom(contact), rechnungen, summen };
  return { pdf: await mitBriefpapier(buildOffeneRechnungenPdf(doc), letterhead), filename: offeneRechnungenFilename(doc) };
}

/** PDF der Übersicht zum Ansehen und Herunterladen; null ohne den Kontakt */
export async function offeneRechnungenPdf(contactId: string, today = serverToday()) {
  const uebersicht = await offeneRechnungenZumSenden(contactId, today);
  return uebersicht && uebersichtBlatt(uebersicht);
}
