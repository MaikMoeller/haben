import { mentionsOwnName } from "./company-match.ts";
import { signal } from "./signal.ts";
import { normalizeText } from "./terms.ts";
import { HEADER_TO, steuernummerInTextRule, ustIdInTextRule } from "./text-rules.ts";
import type { OwnCompany, OwnInvoiceSignal, OwnInvoiceVerdict, TextLine } from "./types.ts";
import { verdictOf } from "./verdict.ts";

/*
 * Erhält der Leistende eine Gutschrift, hat der Kunde sie ausgestellt (Gutschriftverfahren, § 14 Abs. 2 Satz 5 UStG).
 * Für den Leistenden ist sie seine Ausgangsrechnung: Erlös und Umsatzsteuer. Diese Erkennung unterscheidet sie von der
 * eigenen Rechnung und von einer Gutschrift des Lieferanten an uns (Aufwandsminderung).
 *
 * Das Wort „Gutschrift“ ist Pflichtangabe (§ 14 Abs. 4 Satz 1 Nr. 10 UStG); die Erkennung liest es im Titel der ersten
 * Seite. Eine E-Rechnung trägt stattdessen den Typcode 389 (Self-billed invoice). Beides ist das Tor: Ohne das Wort und
 * ohne 389 gibt es kein Ergebnis, sonst würde jede eigene Rechnung mit der eigenen Steuernummer zur Gutschrift. Der
 * Aussteller ist der Kunde, deshalb zählt sein Name nicht als fremder Rechnungssteller; die eigene Kennung zählt nur als
 * Beleg des Leistenden.
 */

/** UNTDID 1001: 389 Self-billed invoice – Gutschrift im Gutschriftverfahren */
export const SELF_BILLED_INVOICE = "389";
/** Bis hier reicht der Titel einer Seite (Anteil der Seitenhöhe) */
const TITLE_TO = 0.4;

const GUTSCHRIFT = /gutschrift/;
const STORNO = /storno|rechnungskorrektur/;

export interface CreditNoteInput {
  /** Textebene des PDFs; fehlt bei Fotos und gescannten PDFs ohne Text */
  lines?: TextLine[];
  /** UNTDID 1001 aus der E-Rechnung; 389 ist die Gutschrift im Gutschriftverfahren */
  typeCode?: string | null;
  /** Storno oder Rechnungskorrektur (381/384): Der Weg ist ein anderer */
  isCreditNote?: boolean;
  /** Bezug auf eine vorausgehende Rechnung (BT-25) */
  correctsInvoice?: boolean;
  /** Bruttobetrag laut Beleg; eine Gutschrift an uns trägt ihn positiv */
  gross?: number | null;
  /** Der Aussteller (Lieferant laut Auslesung) ist ein Kontakt */
  issuerIsContact?: boolean;
}

/** Steht „Gutschrift“ in der Überschrift der ersten Seite? „Provisionsgutschrift“ zählt mit, „Storno“ schließt aus */
function gutschriftImTitel(lines: TextLine[] | undefined): boolean {
  return (lines ?? []).some((line) => {
    if (line.page !== 1 || line.top >= TITLE_TO) return false;
    const text = normalizeText(line.text);
    return GUTSCHRIFT.test(text) && !STORNO.test(text);
  });
}

/** Steht „Storno“ oder „Rechnungskorrektur“ in der Überschrift der ersten Seite? */
function stornoImTitel(lines: TextLine[] | undefined): boolean {
  return (lines ?? []).some((line) => line.page === 1 && line.top < TITLE_TO && STORNO.test(normalizeText(line.text)));
}

/** Trägt der Beleg das Wort „Gutschrift“ im Titel oder den Typ 389? Erst dann lohnt die Suche nach dem Aussteller */
export function creditNotePossible(input: Pick<CreditNoteInput, "lines" | "typeCode">): boolean {
  return input.typeCode === SELF_BILLED_INVOICE || gutschriftImTitel(input.lines);
}

export function detectCreditNote(input: CreditNoteInput, company: OwnCompany): OwnInvoiceVerdict {
  const signals: OwnInvoiceSignal[] = [];
  const typ = input.typeCode === SELF_BILLED_INVOICE;
  const titel = gutschriftImTitel(input.lines);
  if (typ) signals.push(signal("gutschrift-typ", "own", 0.95, "Die E-Rechnung ist als Gutschrift im Gutschriftverfahren (Typ 389) gekennzeichnet."));
  if (titel) signals.push(signal("gutschrift-im-titel", "own", 0.75, "Der Titel nennt „Gutschrift“."));
  // Das Wort ist Pflichtangabe, 389 die maschinenlesbare Fassung: Ohne beides keine Gutschrift, auch nicht „vermutlich“
  if (!typ && !titel) return { level: "keine", confidence: 0, signals };

  // Unsere eigene Gutschrift an einen Kunden trägt unseren Briefkopf oder unsere Absenderzeile; dann ist sie keine
  // erhaltene. Eine erhaltene nennt uns nur als Leistenden, etwa im Anschriftfeld oder im Informationsblock.
  const eigenerBriefkopf = (input.lines ?? []).some(
    (line) =>
      line.page === 1 &&
      mentionsOwnName(company, line.text) &&
      (line.top < HEADER_TO || (line.top < 0.32 && company.plz.length >= 4 && line.text.includes(company.plz))),
  );
  if (eigenerBriefkopf) return { level: "keine", confidence: 0, signals };

  if (input.lines) {
    // Eine Kennung, ausdrücklich als Angabe des Empfängers beschriftet, spricht dagegen; der Rückfall „steht im Rumpf“
    // (0,3) ist bei einer Gutschrift normal und zählt hier nicht
    for (const found of [...ustIdInTextRule({ lines: input.lines }, company), ...steuernummerInTextRule({ lines: input.lines }, company)]) {
      if (found.direction === "own" || found.confidence >= 0.7) signals.push(found);
    }
  }
  if (input.issuerIsContact) signals.push(signal("aussteller-ist-kontakt", "own", 0.4, "Der Aussteller steht als Kontakt in Haben."));
  if (input.isCreditNote)
    signals.push(signal("storno", "foreign", 0.95, "Die E-Rechnung ist ein Storno oder eine Rechnungskorrektur (Typ 381/384), keine Gutschrift an dich."));
  if (input.correctsInvoice && !typ)
    signals.push(signal("bezug-auf-rechnung", "foreign", 0.9, "Der Beleg nennt eine vorausgehende Rechnung; das ist ein Storno oder eine Korrektur."));
  if (stornoImTitel(input.lines)) signals.push(signal("storno-im-titel", "foreign", 0.9, "Der Titel nennt „Storno“ oder „Rechnungskorrektur“."));
  if ((input.gross ?? 0) < 0) signals.push(signal("negativer-betrag", "foreign", 0.8, "Der Betrag steht negativ; eine Gutschrift an dich trägt ihn positiv."));
  // Eine Gutschrift des Lieferanten an uns trägt dessen Steuernummer, nicht unsere (§ 14 Abs. 4 Satz 1 Nr. 2 UStG). Ohne
  // eigene Kennung als Leistender bleibt es beim Titel allein: Das reicht nicht, um eine Aufwandsminderung als Erlös anzubieten
  const eigeneKennung = signals.some((s) => s.direction === "own" && (s.rule === "steuernummer-im-text" || s.rule === "ust-id-im-text"));
  if (!typ && !eigeneKennung) return { level: "keine", confidence: 0, signals };
  return verdictOf(signals);
}

/** Hinweis am Beleg für eine erhaltene Gutschrift; null, wenn nichts erkannt wurde */
export function creditNoteHint(verdict: OwnInvoiceVerdict): string | null {
  if (verdict.level === "keine") return null;
  const reasons = verdict.signals.filter((s) => s.direction === "own").map((s) => s.reason);
  const head =
    verdict.level === "sicher"
      ? "Das ist eine Gutschrift deines Kunden an dich, keine Ausgabe."
      : "Das ist vermutlich eine Gutschrift deines Kunden an dich, keine Ausgabe.";
  return `${head} ${reasons.join(" ")} Übernimm sie als Ausgangsrechnung, damit der Erlös gebucht wird.`;
}
