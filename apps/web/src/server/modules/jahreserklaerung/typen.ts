import type { Cents } from "@haben/core";
import type { AveuerAnlage, EuerFigures } from "@haben/elster";
import type { ZehnTageKennzeichen } from "../auswertungen/index.ts";
import type { CompanyField } from "../stammdaten/index.ts";

// Typen, die mehrere Dateien der Jahreserklärung teilen; sie stehen hier, damit keine davon annual.ts importieren muss

export type AnnualForm = "ust" | "euer";
/** Im Verlauf stehen auch Körperschaft- und Gewerbesteuer und die bis #2739 aus Haben gesendeten oder vermerkten Einkommensteuererklärungen */
export type VerlaufForm = AnnualForm | "est" | "kst" | "gewst";

export interface Issue {
  /** fehler: nicht sendbar; hinweis: sendbar, aber prüfen */
  tone: "fehler" | "hinweis";
  text: string;
  link?: "/einstellungen" | "/anlagen" | "/umsatzsteuer" | "/bank" | "/pauschalen";
  /** Bereich der Einstellungen für den Link; am Handy zeigt /einstellungen ohne Bereich nur die Liste */
  bereich?: "firma" | "persoenlich" | "konten";
  /** Feld der Firmendaten, in das der Link springt */
  feld?: CompanyField;
  /** Betrieb, den der Link in den Einstellungen öffnet (Bereich „konten“) */
  betrieb?: string;
  /** Die eine Aktion, die den Fehler behebt; die Seite zeigt sie als Knopf statt des Links, wenn sie gerade geht (#2884) */
  aktion?: "afa-buchen";
  /** Sperrt nur, weil das Jahr noch läuft: nichts zu klären, die Seite sagt es einmal für alle Erklärungen */
  laufend?: true;
  /** Zeitraum der Umsatzsteuer für den Link („2025-Q4“); ohne Angabe leitet /umsatzsteuer auf den laufenden Zeitraum um */
  zeitraum?: string;
  /** Jahr für den Link zu den Anlagen; ohne Angabe öffnet /anlagen das laufende */
  jahr?: number;
}

export interface IssueOptions {
  /** Für das Jahr liegt ein Vermerk „außerhalb von Haben abgegeben“ vor; Meldungen aus Habens eigenen (leeren) Daten treten zurück (#869) */
  vermerkt?: boolean;
}

export interface EuerYear {
  /** Jahr der Erklärung; die Zeilen der Anlage EÜR in den Meldungen richten sich danach (euerUstZeilen) */
  year: number;
  figures: EuerFigures;
  einnahmen: Cents;
  ausgaben: Cents;
  gewinn: Cents;
  anlagen: AveuerAnlage[];
  /** Anlagen, deren AfA bzw. Privatnutzung für das Jahr noch nicht gebucht ist */
  pendingAssets: number;
  /** Anlagen mit nicht berechenbarem Plan, je Name und Grund; ohne solche weggelassen */
  afaPlanFehler?: string[];
  /** Gemietete und geleaste Fahrzeuge, deren Privatnutzung für das Jahr noch nicht gebucht ist (#3085) */
  pendingVehicles: number;
  offeneIabPruefungen: number;
  offeneIabReste: number;
  /** Lohnzahlungen um den Jahreswechsel (§ 11 Abs. 2 Satz 2 EStG), siehe lohnZahlungenUmJahreswechsel */
  lohnUmJahreswechsel: number;
  /** Umsatzsteuer früherer Jahre um den Jahreswechsel, siehe umsatzsteuerVorjahreUmJahreswechsel */
  ustUmJahreswechsel: number;
  /** Vorauszahlungen für das Vorjahr, die hier zählen, weil es gesperrt war (vorauszahlungVorjahrHinweis) */
  vorauszahlungHinweis: string | null;
  /** Angenommene Zahlungspartner bei Steuerkonten aus übernommenen Journalen. */
  importHinweise: string[];
  /** Welche Vorauszahlungen um den Jahreswechsel diese EÜR verschiebt; wird mit der Übermittlung gespeichert (ZEHN_TAGE_REGEL) */
  zehnTage: ZehnTageKennzeichen;
  /** Hinweise zur Umgliederung zwischen gezahlter und erstatteter Umsatzsteuer (#933) */
  ustUmgliederung: string[];
  /**
   * Tagespauschale, die im Jahr mit dem Arbeitszimmer zusammenfällt (Nr. 6c Satz 3, „soweit“), mit den Monaten, die
   * den Ausschluss tragen. Steht getrennt von `figures`, weil die Anzeige beide Beträge zeigen muss und nur Summe und
   * Übermittlung gekürzt werden.
   */
  tagespauschaleAusschluss: { betrag: Cents; monate: number[] };
  /**
   * Betrag der gebuchten Jahrespauschale des Jahres. Mit ihr trägt `figures.arbeitszimmer` nur die Pauschale; die Belege
   * stehen in `figures.arbeitszimmerNichtAbziehbar` (#2944).
   */
  jahrespauschale: Cents;
}

export interface AnnualSubmitOptions {
  kind: "validate" | "test" | "send";
  pin?: string;
  berichtigung?: boolean;
  herstellerId?: string;
  /** Betrieb der Anlage EÜR (id), bei eingeschalteten Betrieben Pflicht; ohne Betriebe nicht erlaubt (#484) */
  betriebId?: string;
  today: string;
}
