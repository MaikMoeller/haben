import { type IncomingInvoice, isPrintable } from "@haben/dokumente";
import { z } from "zod";
import { referenceColumns, referenceFieldsSchema, type ReferenceColumns } from "./order-references.ts";

/*
 * Bestellnummer (BT-13), Auftragsnummer (BT-14) und Verwendungszweck (BT-83) einer Rechnung aus einem Fremdsystem (#2554).
 * Sie kommen aus der E-Rechnung oder den Angaben der REST-API und dienen dem Bankabgleich: Zahlungsdienstleister nennen die
 * Bestellnummer, Kunden überweisen mit dem Verwendungszweck der Rechnung. Gebucht wird mit ihnen nichts.
 * EN 16931 gibt keiner der drei eine Höchstlänge. 100 Zeichen wie bei Rechnungsentwürfen (order-references.ts); der
 * Verwendungszweck darf so lang sein wie der unstrukturierte einer SEPA-Überweisung (EPC SCT Rulebook, AT-05: 140 Zeichen).
 */

const nummer = z.string().trim().max(100, "Höchstens 100 Zeichen");
const zweck = z.string().trim().max(140, "Höchstens 140 Zeichen");

/** Felder für das Formular zum Übernehmen; leer = keine */
export const fremdReferenzFelder = {
  /** Bestellnummer des Kunden (BT-13) */
  buyerOrderReference: nummer.default(""),
  /** Auftragsnummer im Fremdsystem (BT-14) */
  sellerOrderReference: nummer.default(""),
  /** Verwendungszweck der Rechnung (BT-83) */
  paymentReference: zweck.default(""),
};

/** Dieselben Felder in den Angaben der REST-API, alle optional */
export const fremdReferenzAngaben = {
  buyerOrderReference: nummer.optional().describe("Bestellnummer des Kunden, in der E-Rechnung BT-13"),
  sellerOrderReference: nummer.optional().describe("Auftragsnummer im Fremdsystem, in der E-Rechnung BT-14"),
  paymentReference: zweck.optional().describe("Verwendungszweck, mit dem der Kunde überweist, in der E-Rechnung BT-83; der Bankabgleich sucht ihn im Umsatz"),
};

export interface FremdReferenzen {
  buyerOrderReference: string;
  sellerOrderReference: string;
  paymentReference: string;
}

export const KEINE_REFERENZEN: FremdReferenzen = { buyerOrderReference: "", sellerOrderReference: "", paymentReference: "" };

const NAMEN: Record<keyof FremdReferenzen, string> = {
  buyerOrderReference: "Bestellnummer",
  sellerOrderReference: "Auftragsnummer",
  paymentReference: "Verwendungszweck",
};

/** Was die E-Rechnung nennt; fehlt ein Feld, ist es leer */
export function referenzenDerDatei(invoice: Pick<IncomingInvoice, keyof FremdReferenzen>): FremdReferenzen {
  return {
    buyerOrderReference: invoice.buyerOrderReference?.trim() ?? "",
    sellerOrderReference: invoice.sellerOrderReference?.trim() ?? "",
    paymentReference: invoice.paymentReference?.trim() ?? "",
  };
}

const WEITERE = [
  "projectReference",
  "contractReference",
  "receivingAdviceReference",
  "despatchAdviceReference",
  "tenderReference",
  "invoicedObjectIdentifier",
  "invoicedObjectScheme",
  "buyerAccountingReference",
] as const;

/**
 * Die Referenzen BT-11 bis BT-19 der E-Rechnung (#688), Bestellung und Auftrag leer: Die setzt der Aufrufer. Die übrigen stehen nicht im Formular; was die eigenen Felder nicht
 * annähmen (zu lang, unbekanntes Schema), bleibt deshalb nur in der Datei, statt die Übernahme aufzuhalten. Ebenso eine
 * Nummer mit einem Zeichen, das der Beleg nicht setzen kann: Storno und Korrektur trügen sie weiter und ließen sich nie
 * festschreiben.
 */
export function weitereReferenzenDerDatei(invoice: Pick<IncomingInvoice, (typeof WEITERE)[number]>): ReferenceColumns {
  const annehmbar = (feld: (typeof WEITERE)[number]) => {
    const { data = "" } = referenceFieldsSchema[feld].safeParse(invoice[feld]);
    return isPrintable(data) ? data : "";
  };
  return referenceColumns(Object.fromEntries(WEITERE.map((feld) => [feld, annehmbar(feld)])));
}

/**
 * Referenzen der Datei mit den Angaben der REST-API: Was die E-Rechnung nennt, gilt, und eine abweichende Angabe steht als
 * Hinweis da; was sie nicht nennt, kommt aus den Angaben.
 */
export function referenzenMitAngaben(
  datei: FremdReferenzen,
  angaben: Partial<Record<keyof FremdReferenzen, string | undefined>>,
): { referenzen: FremdReferenzen; hinweise: string[] } {
  const referenzen = { ...datei };
  const hinweise: string[] = [];
  for (const feld of Object.keys(NAMEN) as (keyof FremdReferenzen)[]) {
    const angabe = angaben[feld];
    if (angabe === undefined || angabe === "") continue;
    if (!datei[feld]) referenzen[feld] = angabe;
    else if (angabe !== datei[feld])
      hinweise.push(`Die REST-API nennt ${NAMEN[feld]} „${angabe}“, die E-Rechnung „${datei[feld]}“; vorgeschlagen ist der Wert aus der E-Rechnung.`);
  }
  return { referenzen, hinweise };
}
