import {
  belegartWorte,
  fixedRate,
  type InvoiceDocumentType,
  type KontaktSteuer,
  kontaktSteuerFelder,
  mitFestemSatz,
  type OutgoingTaxDetails,
  type TaxTreatment,
  zahlungsVorgabe,
} from "@haben/core";
import type { DeliveryAddress } from "@haben/dokumente";
import { type KontaktReferenzen, type KontaktReferenzQuelle, kontaktReferenzen } from "./referenzen.ts";
import type { DraftInput } from "../server/modules/rechnungen/index.ts";

/** Zahlungsziel aus einem Formularfeld, einschließlich sofortiger Fälligkeit bei ausdrücklich eingetragener Null. */
export function gueltigesZahlungsziel(eingabe: string): boolean {
  const tage = Number(eingabe);
  return eingabe.trim() !== "" && Number.isInteger(tage) && tage >= 0 && tage <= 120;
}

export const ZAHLUNGSZIEL_FEHLER = "Zahlungsziel muss eine ganze Zahl von 0 bis 120 sein.";

export type InvoiceFormat = DraftInput["format"];

export const FORMAT_LABEL: Record<InvoiceFormat, string> = {
  zugferd: "ZUGFeRD · EN 16931 (PDF mit XML)",
  "xrechnung-cii": "XRechnung 3.0 (CII)",
  "xrechnung-ubl": "XRechnung 3.0 (UBL)",
};
export const FORMATS = Object.keys(FORMAT_LABEL) as InvoiceFormat[];
/** Einträge der Auswahl „E-Rechnungsformat“: kurzer Name, darunter wofür (#355) */
export const FORMAT_OPTIONEN: { value: InvoiceFormat; label: string; closedLabel: string; description: string }[] = [
  {
    value: "zugferd",
    label: "ZUGFeRD (EN 16931)",
    closedLabel: FORMAT_LABEL.zugferd,
    description: "PDF mit eingebettetem XML, lesbar für Menschen und Programme.",
  },
  { value: "xrechnung-cii", label: "XRechnung 3.0 (CII)", closedLabel: FORMAT_LABEL["xrechnung-cii"], description: "Nur XML, etwa für Behörden; Syntax CII." },
  { value: "xrechnung-ubl", label: "XRechnung 3.0 (UBL)", closedLabel: FORMAT_LABEL["xrechnung-ubl"], description: "Nur XML, etwa für Behörden; Syntax UBL." },
];

export const KIND_TITLE = { rechnung: "Rechnung", storno: "Stornorechnung", korrektur: "Rechnungskorrektur", angebot: "Angebot" } as const;
export const VARIANT_TITLE = { abschlag: "Abschlagsrechnung", schluss: "Schlussrechnung" } as const;

/** Überschrift einer Rechnung: Abschlags- und Schlussrechnung und die erhaltene Gutschrift (#3744) heißen so, sonst nach Art */
export function invoiceTitle(kind: keyof typeof KIND_TITLE, variant?: keyof typeof VARIANT_TITLE | null, documentType?: InvoiceDocumentType | null): string {
  if (kind !== "rechnung") return KIND_TITLE[kind];
  return variant ? VARIANT_TITLE[variant] : belegartWorte(documentType).wort;
}

/** Ansprechpartner eines Kunden, wie der Entwurf sie zur Auswahl hat (ContactPersonOption) */
interface DraftPerson {
  id: string;
  contactId: string;
  isDefault: boolean;
  deactivated: boolean;
}

/**
 * Welcher Ansprechpartner im neuen Entwurf von Rechnung und Angebot und beim Wählen des Kunden in einer Vorlage gleich ausgewählt ist: der Standard des Kunden (#3880),
 * ohne ihn der einzige aktive (#1335), sonst leer. Mit „Keiner“ lässt er sich abwählen.
 */
export function vorgewaehlterAnsprechpartner(persons: readonly DraftPerson[], contactId: string): string {
  const aktive = persons.filter((p) => p.contactId === contactId && !p.deactivated);
  const person = aktive.find((p) => p.isDefault) ?? (aktive.length === 1 ? aktive[0] : undefined);
  return person?.id ?? "";
}

interface DraftContact<S, L> extends KontaktReferenzQuelle {
  id: string;
  isCustomer: boolean;
  defaultFormat: InvoiceFormat | null;
  leitwegId: string | null;
  language: L;
  /** Eigenes Zahlungsziel (#2585); fehlt oder null = das aus den Firmendaten */
  paymentTermDays?: number | null;
  skonto: S[] | null;
  bankverbindungId?: string | null;
  /** Markenprofil des Kunden (#245); null = Standardprofil */
  letterheadProfileId?: string | null;
  lieferanschriften?: readonly (DeliveryAddress & { vorgabe: boolean })[];
  /** Umsatzsteuer-Vorgabe (#2512); fehlt = keine */
  taxTreatment?: KontaktSteuer["taxTreatment"];
  taxExemption?: KontaktSteuer["taxExemption"];
}

/**
 * Auch 0 % kann eine bewusste Wahl sein (§ 12 Abs. 3 UStG). Nur beim Übergang zu einem festen Satz merken wir den
 * bisherigen. Von Hand geht es zurück zu diesem Satz, ohne bekannten Satz und beim automatischen Kundenwechsel
 * zum Regelsatz (§ 12 Abs. 1 UStG, #2512, #4588).
 */
export function saetzeNachWechsel<P extends { taxRate: number; regularTaxRate?: number | undefined }>(
  lines: readonly P[],
  bisher: TaxTreatment,
  neu: TaxTreatment,
  ausloeser: "vonHand" | "kunde",
): P[] {
  const fest = fixedRate(neu);
  if (fest === fixedRate(bisher)) return [...lines];
  if (fest !== null) return lines.map((line) => ({ ...line, regularTaxRate: line.taxRate, taxRate: fest }));
  return lines.map((line) => ({ ...line, taxRate: ausloeser === "vonHand" ? (line.regularTaxRate ?? 1900) : 1900, regularTaxRate: undefined }));
}

/**
 * Kundenwechsel in einem neuen Entwurf, dessen Behandlung noch niemand selbst gewählt hat (#2512): die Vorgabe des neuen
 * Kunden, ohne passende die aus den Firmendaten (§ 19 bzw. regulär). Ein fester Satz gilt für alle Positionen; kommt der
 * Entwurf aus einem festen Satz (etwa 0 % bei § 13b) in eine Behandlung mit Wahl je Position, beginnt er wieder beim Regelsatz.
 */
export function steuerBeiKundenwechsel<P extends { taxRate: number }>(
  contact: Partial<KontaktSteuer> | null | undefined,
  kleinunternehmer: boolean,
  bisher: TaxTreatment,
  lines: readonly P[],
): { taxTreatment: TaxTreatment; taxDetails: OutgoingTaxDetails | null; exemptionReason: string; lines: P[] } {
  const steuer = kontaktSteuerFelder(contact, kleinunternehmer) ?? {
    taxTreatment: kleinunternehmer ? ("kleinunternehmer" as const) : ("regulaer" as const),
    taxDetails: null,
    exemptionReason: "",
  };
  return { ...steuer, lines: saetzeNachWechsel(lines, bisher, steuer.taxTreatment, "kunde") };
}

/** Höchstzahl gespeicherter Lieferanschriften je Kontakt (#913): eine Grenze gegen versehentliche Massen, keine fachliche */
export const MAX_LIEFERANSCHRIFTEN = 50;

/** Die gespeicherte Lieferanschrift, die Vorgabe des Kunden ist (#913), als Kopie für den Beleg; sonst null */
export function lieferVorgabe(saved: DraftContact<unknown, unknown>["lieferanschriften"]): DeliveryAddress | null {
  const vorgabe = saved?.find((s) => s.vorgabe);
  if (!vorgabe) return null;
  const { vorgabe: _vorgabe, ...address } = vorgabe;
  return address;
}

/**
 * Neuer Entwurf für einen Kunden (Kontaktseite, #1557; Schlussrechnung) mit seinen Vorgaben wie beim Wählen im Editor
 * (chooseContact in use-invoice-editor-figures.ts): Format (mit Leitweg-ID XRechnung), Sprache, Zahlungsziel und Skonto
 * (zahlungsVorgabe, #2585), der Ansprechpartner (vorgewaehlterAnsprechpartner), das bevorzugte Zahlungskonto (#1887), das Markenprofil (#245), die Lieferanschrift aus der Vorgabe (#913), Bestellung und Vertrag (#688), die Umsatzsteuer (kontaktSteuerFelder, #2512). null, wenn der Kontakt fehlt (archiviert, unbekannt) oder kein Kunde ist.
 */
export function customerDraft<S extends { days: number }, L, D extends { format: InvoiceFormat; paymentTermDays: number }>(
  draft: D,
  contacts: readonly DraftContact<S, L>[],
  contactId: string | null | undefined,
  companySkonto: readonly S[],
  persons: readonly DraftPerson[] = [],
  /** Weitere Zahlungskonten (#1887): das bevorzugte des Kunden, solange es das Konto gibt */
  bankverbindungen: readonly { id: string }[] = [],
  /** Kleinunternehmerregelung der Firma: Eine Vorgabe, die nicht dazu passt, gilt nicht (#2512) */
  kleinunternehmer = false,
):
  | (Omit<D, "contactId" | "language" | "format" | "skonto"> & {
      contactId: string;
      language: L;
      format: InvoiceFormat;
      skonto: S[];
      contactPersonId: string;
      bankverbindungId: string | null;
      letterheadProfileId: string | null;
      deliveryAddress: DeliveryAddress | null;
    } & KontaktReferenzen &
      Partial<NonNullable<ReturnType<typeof kontaktSteuerFelder>>>)
  | null {
  const contact = contacts.find((c) => c.id === contactId && c.isCustomer);
  if (!contact) return null;
  return {
    ...draft,
    contactId: contact.id,
    language: contact.language,
    format: contact.defaultFormat ?? (contact.leitwegId ? ("xrechnung-cii" as const) : draft.format),
    // Der leere Entwurf trägt das Zahlungsziel aus den Firmendaten
    ...zahlungsVorgabe({ paymentTermDays: draft.paymentTermDays, skonto: companySkonto }, contact),
    contactPersonId: vorgewaehlterAnsprechpartner(persons, contact.id),
    bankverbindungId: bankverbindungen.some((b) => b.id === contact.bankverbindungId) ? contact.bankverbindungId! : null,
    // Das Profil gibt es immer: Mit ihm gelöscht, steht am Kontakt null (#245)
    letterheadProfileId: contact.letterheadProfileId ?? null,
    deliveryAddress: lieferVorgabe(contact.lieferanschriften),
    ...kontaktReferenzen(contact),
    ...steuerNachKunde(draft, contact, kleinunternehmer),
  };
}

/** Die Steuerfelder des Kunden für customerDraft, dazu die Positionen mit festem Satz; ohne Vorgabe nichts */
function steuerNachKunde<D>(draft: D, contact: Partial<KontaktSteuer>, kleinunternehmer: boolean) {
  const steuer = kontaktSteuerFelder(contact, kleinunternehmer);
  if (!steuer) return {};
  const lines = (draft as { lines?: readonly { taxRate: number }[] }).lines;
  return { ...steuer, ...(lines ? { lines: mitFestemSatz(lines, steuer.taxTreatment) } : {}) };
}

/** Ob Seite und Vorschaufenster einer festgeschriebenen Rechnung die Karte „Zahlungen“ zeigen: etwas gezahlt oder noch offen */
export function zeigtZahlungskarte(kind: string, zahlungen: number, offen: number): boolean {
  return zahlungen > 0 || (offen > 0 && kind !== "storno");
}
