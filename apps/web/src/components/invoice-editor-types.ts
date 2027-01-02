import type {
  LetterheadDesign,
  PaymentPlanRow,
  PlanTemplate,
  FinalizedCircleRef,
  InvoiceDocumentType,
  Bundesland,
  KleinunternehmerStand,
  Kundenart,
  PriceMode,
  Section4Provision,
  SkontoStufe,
  TaxTreatment,
  OutgoingTaxDetails,
  TaxBreakdown,
  VatTerritory,
} from "@haben/core";
import type { ReactNode, RefObject } from "react";
import type { useAction } from "../lib/use-action.ts";
import type { EditorLine } from "../lib/editor-lines.ts";
import type { ProfilKostenstellen } from "../lib/marken-kostenstellen.ts";
import type { OwnAccountChoice } from "./EigenesKontoWahl.tsx";
import type { KostenstellenWahlwert } from "./KostenstelleWahl.tsx";
import type { KIND_TITLE } from "../lib/invoice.ts";
import type { KontaktReferenzQuelle } from "../lib/referenzen.ts";
import type { OwnTaxNumbers } from "./InvoiceEditorHinweise.tsx";
import type { DraftInput } from "../server/modules/rechnungen/index.ts";
import type { Lieferanschrift, MandateOption } from "../server/modules/stammdaten/index.ts";
import type { ArticleOption } from "./ArticleCombobox.tsx";
import type { BankverbindungOption } from "./BankverbindungField.tsx";
import type { ContactPersonOption } from "./ContactPersonField.tsx";
import type { Aufklappen } from "./firma/EinklappAbschnitt.tsx";
import type { TextBlockOption } from "./TextBlockField.tsx";

// Typen des Editors für Rechnung und Angebot (InvoiceEditor.tsx)

export interface ContactOption extends KontaktReferenzQuelle {
  id: string;
  name: string;
  ort: string;
  strasse: string;
  plz: string;
  land: string;
  vatTerritory?: VatTerritory | null;
  kundennummer: string | null;
  defaultFormat: DraftInput["format"] | null;
  leitwegId: string;
  language: "de" | "en";
  /** Kundenart (#781), im Angebot unter „Kunde“ */
  kundenart: Kundenart;
  /** Anrede für {anrede} ohne gewählten Ansprechpartner (#3847); fehlt oder leer = „Guten Tag“ */
  anrede?: string;
  /** Eigenes Zahlungsziel des Kunden (#2585); fehlt oder null = Vorgabe aus den Firmendaten */
  paymentTermDays?: number | null;
  /** Eigenes Skonto des Kunden; null = Vorgabe aus den Firmendaten */
  skonto: SkontoStufe[] | null;
  /** Nur Kunden stehen zur Auswahl; ein schon gewählter Kontakt bleibt sichtbar */
  isCustomer: boolean;
  /** Für den Hinweis auf eine Dublette beim Anlegen im Dialog */
  ustId: string;
  /** Gespeicherte Lieferanschriften (#913); die Vorgabe übernimmt der Entwurf beim Wählen des Kunden */
  lieferanschriften?: Lieferanschrift[];
  /** Bankverbindung für Belege an diesen Kunden (#1887); null = Standard */
  bankverbindungId?: string | null;
  /** Markenprofil für Belege an diesen Kunden (#245); null = Standardprofil */
  letterheadProfileId?: string | null;
  /** Umsatzsteuer für neue Entwürfe an diesen Kunden (#2512); null = wie in den Firmendaten */
  taxTreatment?: TaxTreatment | null;
  taxExemption?: Section4Provision | null;
  /** Zuletzt an einer Rechnung oder einem Angebot (ISO-Zeitpunkt), für „Zuletzt verwendet“; null = nie */
  lastUsed?: string | null;
}

/** Abschlagsrechnung, die eine Schlussrechnung abziehen kann */
export interface AbschlagOption {
  id: string;
  contactId: string | null;
  /** Angebot, zu dem der Abschlag gehört */
  quoteId: string | null;
  number: string;
  issueDate: string;
  gross: number;
  rates: { rate: number; base: number; tax: number }[];
  taxTreatment: TaxTreatment;
  /** Währung der Abschlagsrechnung; abziehen lässt sie sich nur in einer Schlussrechnung derselben Währung (#516) */
  currency: string;
  taxDetails: OutgoingTaxDetails | null;
  exemptionReason: string;
  priceMode: PriceMode;
  propertyRetention: boolean;
}

/** Festgeschriebenes Angebot, zu dem eine Abschlags- oder Schlussrechnung gehören kann */
export interface QuoteOption {
  id: string;
  contactId: string | null;
  number: string;
  issueDate: string;
}

/** Werte beim Öffnen; beim Angebot zusätzlich Gültigkeit und Zahlungsplan */
export type EditorInitial = Omit<DraftInput, "lines"> & {
  lines: EditorLine[];
  validUntil?: string;
  /** Laufende Positionen (#4218) */
  recurrence?: string | null;
  minTermMonths?: number | null;
  noticePeriod?: string | null;
  paymentPlan?: PaymentPlanRow[];
  paymentPlanInConfirmation?: boolean;
  /** Kunde des gespeicherten Entwurfs mit seinen Vorgaben (#688): Archiviert fehlt er in der Auswahl */
  gespeicherterKunde?: ({ id: string } & KontaktReferenzQuelle) | null;
};

/**
 * Stand des Entwurfs, den der Editor zeigt (draft-version.ts), und die laufende Änderung an den Anhängen: Speichern und
 * Festschreiben warten auf sie, sonst schickten sie den Stand von davor. Sie liefert, ob alles gelang; sonst fehlte dem
 * festgeschriebenen Beleg eine Datei, ohne dass es jemand merkt
 */
export type EntwurfsStand = { version: RefObject<string | null>; anhang: RefObject<Promise<boolean> | null> };

/**
 * Für „Lieferschein anhängen“ im Entwurf einer Rechnung: der gewählte Kunde, ob er schon gespeichert ist (der Server prüft
 * gegen den gespeicherten) und die Referenznummer „Lieferschein“ (BT-16)
 */
export type LieferscheinBezug = { contactId: string; kundeGespeichert: boolean; nummerVorschlagen: (nummer: string) => void };

/** Markenprofil für Auswahl, Gestaltung, Logo und Kostenstellen neuer Positionen im Editor (#245) */
export interface EditorMarkenprofil extends ProfilKostenstellen {
  id: string;
  name: string;
  isDefault: boolean;
  design: LetterheadDesign;
  /** SHA-256 des Logos; null = keins */
  logo: string | null;
  /** SHA-256 des Briefpapiers; null = keins */
  background: string | null;
  /** Zahlungskonto des Profils; null = das aus den Firmendaten */
  bankverbindungId: string | null;
}

/** Stammdaten aus editorContext, bei Rechnungen ergänzt um Nummernstand, Abschläge und Angebote. */
type EditorKontext = {
  contacts: ContactOption[];
  /** Gestaltung aus dem Profil und das Logo; die Firmendaten fürs Blatt liest der Server */
  company: { logo?: string | null; background?: string | null; design?: LetterheadDesign } & Partial<OwnTaxNumbers>;
  sellerIssues: string[];
  /** GmbH und UG: fehlende Pflichtangaben für Geschäftsbriefe (§ 35a GmbHG); nur ein Hinweis, keine Sperre */
  letterIssues: string[];
  /** Letzte vergebene Nummer je Kreis: Jahr (0 = durchlaufender Zähler), beim Kundenkreis Jahr:Kontakt (#1426) */
  numberCounters: Record<string, number>;
  /** Nummernformat aus den Einstellungen, z. B. "RE-{JJJJ}-{MM}-{NNN}" */
  numberFormat: string;
  /** Zähler läuft über den Jahreswechsel weiter (#328) */
  numberRunning: boolean;
  /** Rechnungszähler beginnt je Monat neu (#3632) */
  numberMonthly: boolean;
  /** Zähler kreist je Kunde (#1426): die Vorschau folgt dem Kreis des gewählten Kontakts */
  numberPerCustomer: boolean;
  /** Zuletzt festgeschriebene Rechnung je Kreis (#713), Schlüssel wie bei numberCounters */
  lastFinalized?: Record<string, FinalizedCircleRef>;
  datumsstand?: import("../lib/datumspruefung.ts").Datumsstand | null;
  /** Für die Fälligkeit: Feiertage im Bundesland */
  bundesland: Bundesland | null;
  kleinunternehmer: boolean;
  /** Verlauf der Kleinunternehmerregelung, damit eine Rechnung nach dem Wechsel § 19 für frühere Leistungen wählt (#2014) */
  kleinunternehmerStand?: KleinunternehmerStand;
  /** Artikelkatalog zum Einfügen von Positionen */
  articles: ArticleOption[];
  kostenstellen?: readonly KostenstellenWahlwert[];
  /** Eigene Konten der Firma für die Erlöskonten der Positionen (#1281) */
  erloeskonten?: readonly OwnAccountChoice[];
  /** Kopf- und Fußtexte zum Einfügen, mit Belegart und Markenprofil, für die sie Standard sind (#245, lib/standard-texte.ts) */
  textBlocks: (TextBlockOption & { standardFuer: string | null; letterheadProfileId: string | null })[];
  /** Eigene Einheiten (#748) neben den festen */
  units: readonly string[];
  /** Offene Abschlagsrechnungen für die Schlussrechnung */
  abschlaege?: AbschlagOption[];
  /** Festgeschriebene Angebote, für den Bezug von Abschlags- und Schlussrechnungen */
  quotes?: QuoteOption[];
  /** Tageskurs vom Finanzamt gestattet: dann mit Kursdatum */
  tageskurs: boolean;
  /** Skonto aus den Firmendaten, wenn der gewählte Kunde kein eigenes hat */
  companySkonto: SkontoStufe[];
  /** Zahlungsziel für Kunden ohne eigenes (#2585) */
  companyPaymentTermDays: number;
  /** Vorlagen für den Zahlungsplan im Angebot, aus den Einstellungen */
  planTemplates: PlanTemplate[];
  /** Gültige Lastschriftmandate aller Kunden (#445), für die Zahlungsart der Rechnung */
  mandates: MandateOption[];
  /** Ansprechpartner aller Kunden (#424), für die Auswahl unter „Kunde“ */
  contactPersons: ContactPersonOption[];
  /** Weitere Zahlungskonten (#1887); ohne keine Auswahl im Editor */
  bankverbindungen: BankverbindungOption[];
  /** Markenprofile (#245) mit Gestaltung und Logo; die Auswahl im Editor erst ab dem zweiten */
  markenprofile?: EditorMarkenprofil[];
  /** IBAN der Standard-Bankverbindung aus den Firmendaten, für die Auswahl */
  standardIban: string;
};

/** Nur ein bereits gespeicherter Entwurf hat eine Version, Prüfhinweise und gegebenenfalls Korrekturbezüge. */
type GespeicherterEntwurf = {
  id: string;
  /** Stand des geladenen Entwurfs (draft-version.ts); festgeschrieben wird nur er oder der zuletzt hier gespeicherte */
  version: string | null;
  issues: string[];
  /** Name des KI-Assistenten, der den Entwurf angelegt hat (#3885) */
  assistant?: string | null;
  /** Schlussrechnung: Eine abgezogene Abschlagsrechnung ist seit dem Speichern berichtigt, storniert oder anderswo abgezogen (#3861) */
  abzugVeraltet?: boolean;
  /** Der Beleg nennt den Sammelkontakt statt des Empfängers (#4486) */
  empfaengerFehlt?: boolean;
  corrects?: {
    number: string | null;
    issueDate: string;
    documentType?: InvoiceDocumentType | null;
    finalInvoiceGross?: number | null;
    buyer?: { kundennummer?: string } | null;
  } | null;
  /** Die frühere Rechnung, deren Leistung dieser Ersatz mit demselben Bezug abrechnet. */
  replaces?: { id: string; number: string | null; documentType: InvoiceDocumentType | null; leistungstag?: string } | null;
  /** Entwurf einer Korrektur: Gesamtstand je Satz von Rechnung und festgeschriebenen Korrekturen (#2079) */
  correctionBasis?: TaxBreakdown[] | null;
  /** Entwurf zur Auftragsbestätigung: je Position bestätigt und auf den übrigen Rechnungen und Entwürfen berechnet (#3845) */
  confirmationFrame?: { position: number; unit: string; confirmed: number; others: number; cancelled?: boolean }[];
  /** Lieferscheine, die die Positionen abrechnen (#3546) */
  deliveryNoteRefs?: { id: string; number: string; deliveryDate: string }[];
};

export type InvoiceEditorProps = {
  kontext: EditorKontext;
  entwurf?: GespeicherterEntwurf;
  /** Vom Aufrufer, wenn er den Editor nach dem Speichern per `key` neu aufsetzt: sonst ginge die Meldung dabei verloren */
  action?: ReturnType<typeof useAction>;
  kind: keyof typeof KIND_TITLE;
  /** Beim Angebot zusätzlich Gültigkeit und Zahlungsplan; Zahlungsziel und Format spielen dort keine Rolle */
  initial: EditorInitial;
  /** Gespeicherter Kurs mit Herkunft, z. B. „1 EUR = 1,0812 USD (USt-Umrechnungskurs 09/2026)“ */
  rateInfo?: string | null;
  /**
   * Abschnitt für zusätzliche Anhänge (#272), eingeklappt: Der Editor hält den Zustand und gibt ihn mit; nur bei einem
   * gespeicherten Entwurf. `stand`: Stand, den der Editor zeigt; Anhänge führen ihn mit (draft-version.ts). `lieferschein`:
   * Kunde und Lieferscheinnummer aus dem Formular, auch ungespeichert; nur bei Rechnungen, nicht beim Angebot
   */
  attachments?: (aufklappen: Aufklappen, stand: EntwurfsStand, lieferschein: LieferscheinBezug | null) => ReactNode;
  /** Nur ältere Korrekturentwürfe einer Schlussrechnung behalten ihre übernommenen Abzüge */
  keptDeductions?: { description: string; quantity: number; unit: string; unitPrice: number; taxRate: 1900 | 700 | 0; deductionOf: string }[];
};
