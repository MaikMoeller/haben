import { belegartWorte, type InvoiceDocumentType } from "./belegart.ts";
import { addDays } from "./holidays.ts";
import type { InvoicePaymentMethod } from "./invoice.ts";
import type { MatchTransaction, OpenItem } from "./matching.ts";
import { words } from "./matching-text.ts";
import { datumDeutsch } from "./period.ts";
import { compactIban } from "./sepa-text.ts";

/*
 * Vorbereitete Zahlungserinnerungen (#4064): wann eine Rechnung dran ist und was dagegen spricht. Eine falsche Erinnerung lässt
 * sich nicht zurückholen, eine zu späte schadet kaum. Im Zweifel hält Haben sie deshalb an und nennt den Grund.
 */

/** Tage nach der Fälligkeit, solange in den Einstellungen nichts anderes steht */
export const ERINNERUNG_TAGE_VORGABE = 7;

/** So alt darf der letzte Abruf des Kontos sein: über ein Wochenende hinweg, aber nicht länger */
const ABRUF_HOECHSTENS_TAGE = 3;

/** Ob seit der Fälligkeit genug Tage vergangen sind */
export const erinnerungFaellig = (dueDate: string, tage: number, today: string): boolean => addDays(dueDate, tage) <= today;

export interface ErinnerungFakten {
  documentType: InvoiceDocumentType | null;
  currency: string;
  paymentMethod: InvoicePaymentMethod;
  /** Forderung an einen Factor abgetreten */
  abgetreten: boolean;
  /** „Nicht mahnen bis …“ (#4051), null ohne geltende Ausnahme */
  gesperrtBis: string | null;
  /** Adresse, an die Haben die Rechnung zuletzt erfolgreich geschickt hat */
  empfaenger: string | null;
  /** Bis zu diesem Tag kennt Haben seit der Rechnung alle Umsätze des Kontos darauf; null, wenn schon der Anfang fehlt */
  umsaetzeBis: string | null;
  /** Im Bankabgleich wartet ein Eingang, der zur Rechnung passen kann */
  eingangWartet: boolean;
}

const UMLAUTE: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ø: "oe" };
/** Buchstaben ohne abtrennbaren Akzent; NFD zerlegt sie nicht */
const BUCHSTABEN: Record<string, string> = { ß: "ss", ł: "l", ø: "o", ı: "i", đ: "d" };
const ersetze = (text: string, tabelle: Record<string, string>) => text.replace(/[^a-z]/g, (zeichen) => tabelle[zeichen] ?? zeichen);

/** Rechtsformen, die `words` nicht auslässt: Eine GbR ist nicht jede andere */
const RECHTSFORM = /(?<![a-z0-9])(?:gbr|partg|mbb|haftungsbeschra(?:e)?nkt|e\.?\s?(?:kfm|kfr|[kvg]))(?![a-z0-9])/g;

/** Wörter eines Namens, wie Banken sie schreiben: „Möbel“ auch als „MOEBEL“ oder „MOBEL“, „René“ als „RENE“, „Małek“ als „MALEK“ */
function bankWoerter(name: string, mindestens?: number): Set<string> {
  const klein = name.normalize("NFC").toLowerCase();
  const schreibweisen = [ersetze(klein, UMLAUTE), klein].map((text) => ersetze(text, BUCHSTABEN).normalize("NFD").replace(/\p{M}/gu, ""));
  return new Set(schreibweisen.flatMap((text) => [...words(text.replace(RECHTSFORM, " "), mindestens)]));
}

/**
 * Kommt der Eingang vom Kunden, nach seiner IBAN oder einem Wort seines Namens? Betrag und Verwendungszweck zählen hier nicht:
 * Zwei Rechnungen in einer Summe oder ein Teilbetrag ohne Nummer sind für den Bankabgleich kein Vorschlag, aber bezahlt.
 */
export function vomKundenGezahlt(
  eingang: Pick<MatchTransaction, "counterpartyName" | "counterpartyIban">,
  kunde: Pick<OpenItem, "partyName" | "partyIbans">,
): boolean {
  if (eingang.counterpartyIban && kunde.partyIbans.map(compactIban).includes(compactIban(eingang.counterpartyIban))) return true;
  // „XY AG“ hat kein Wort ab drei Buchstaben: Dann zählen auch die kürzeren
  const mindestens = bankWoerter(kunde.partyName).size > 0 ? undefined : 1;
  const zahler = bankWoerter(eingang.counterpartyName, mindestens);
  return [...bankWoerter(kunde.partyName, mindestens)].some((wort) => zahler.has(wort));
}

/** Warum die Zahlungserinnerung nicht hinausgeht; null, wenn nichts dagegen spricht */
export function erinnerungHindernis(f: ErinnerungFakten, today: string): string | null {
  const { wort } = belegartWorte(f.documentType);
  if (f.abgetreten) return "Die Forderung ist abgetreten.";
  if (f.currency !== "EUR") return `Die ${wort} lautet auf ${f.currency}. Haben mahnt nur in Euro.`;
  if (f.paymentMethod === "lastschrift") return "Der Betrag wird per Lastschrift eingezogen.";
  if (f.paymentMethod === "bereits_bezahlt") return `Die ${wort} ist als bereits bezahlt ausgestellt.`;
  if (f.gesperrtBis) return `Nicht mahnen bis ${datumDeutsch(f.gesperrtBis)}.`;
  if (!f.empfaenger) return `Haben hat die ${wort} nicht per E-Mail gesendet. Mahne sie von Hand.`;
  if (!f.umsaetzeBis)
    return `Das Konto auf der ${wort} ist nicht im Bankabgleich, oder seine Umsätze ab dem Rechnungsdatum fehlen. Importiere sie oder mahne von Hand.`;
  if (addDays(f.umsaetzeBis, ABRUF_HOECHSTENS_TAGE) < today) {
    return `Vom Konto auf der ${wort} sind die Umsätze nur bis ${datumDeutsch(f.umsaetzeBis)} vollständig. Ruf es ab oder importiere den fehlenden Auszug.`;
  }
  if (f.eingangWartet) return "Im Bankabgleich wartet ein Zahlungseingang, der passen kann. Ordne ihn zuerst zu, einen vorgemerkten, sobald er gebucht ist.";
  return null;
}
