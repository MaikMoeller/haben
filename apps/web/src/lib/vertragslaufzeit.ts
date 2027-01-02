import { laufzeitFehler, kuendigungsfristText, type LetzteRechnung, naechsterKuendigungstermin, type Vertragslaufzeit } from "@haben/core";
import { formatDate } from "./format.ts";

/* Laufzeit und Kündigung (#4050) in den Formularen von Dauerbeleg und wiederkehrender Rechnung */

export const LEERE_LAUFZEIT: Vertragslaufzeit = { minTermEnd: null, renewalMonths: null, noticePeriod: null };

/** Bearbeitbarer Stand: Zahlen als Text, die Kündigungsfrist geteilt in Anzahl und Einheit */
export interface LaufzeitState {
  minTermEnd: string;
  renewalMonths: string;
  noticeCount: string;
  noticeUnit: "W" | "M";
}

export const laufzeitState = ({ minTermEnd, renewalMonths, noticePeriod }: Vertragslaufzeit): LaufzeitState => ({
  minTermEnd: minTermEnd ?? "",
  renewalMonths: renewalMonths === null ? "" : String(renewalMonths),
  noticeCount: noticePeriod?.slice(1, -1) ?? "",
  noticeUnit: noticePeriod?.endsWith("W") ? "W" : "M",
});

/** Die drei Angaben eines gespeicherten Datensatzes, ohne den Rest der Vorlage */
export const laufzeitAus = ({ minTermEnd, renewalMonths, noticePeriod }: Vertragslaufzeit): Vertragslaufzeit => ({ minTermEnd, renewalMonths, noticePeriod });

/** Ganze Zahl aus dem Feld; alles andere wird NaN und scheitert an der Prüfung */
const ganzeZahl = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : Number.NaN);

export const laufzeitWerte = (v: LaufzeitState): Vertragslaufzeit => ({
  minTermEnd: v.minTermEnd || null,
  renewalMonths: v.renewalMonths.trim() === "" ? null : ganzeZahl(v.renewalMonths),
  noticePeriod: v.noticeCount.trim() === "" ? null : `P${ganzeZahl(v.noticeCount)}${v.noticeUnit}`,
});

/** Fehler je Feld, dieselbe Prüfung wie auf dem Server */
export const laufzeitErrors = (v: LaufzeitState) => laufzeitFehler(laufzeitWerte(v));

const vollstaendig = (v: LaufzeitState) => v.minTermEnd !== "" && Object.values(laufzeitErrors(v)).every((fehler) => fehler === null);

/** Ton des Kündigungstags an Vorlage und Vertrag wie auf der Seite Fristen (`FristStatus`): ab 7 Tagen vorher dringend */
export function kuendigungTon(tage: number, erledigt: boolean) {
  if (erledigt) return { tone: "ok" } as const;
  return tage <= 7 ? ({ tone: "warn", emphasis: "urgent" } as const) : ({ tone: "neutral" } as const);
}

/** Hinter dem Titel des Abschnitts: „bis 30.04.2027, Frist 3 Monate“ */
export function laufzeitKurz(v: LaufzeitState): string | undefined {
  if (!vollstaendig(v)) return undefined;
  return `bis ${formatDate(v.minTermEnd)}, Frist ${kuendigungsfristText(laufzeitWerte(v).noticePeriod!)}`;
}

/** Unter den Feldern: was Haben aus den Angaben rechnet; null, solange etwas fehlt */
export function laufzeitErgebnis(v: LaufzeitState, heute: string): string | null {
  if (!vollstaendig(v)) return null;
  const termin = naechsterKuendigungstermin(laufzeitWerte(v), heute);
  return termin
    ? `Letzter Kündigungstag ${formatDate(termin.kuendigenBis)}, Vertragsende ${formatDate(termin.vertragsende)}.`
    : "Der letzte Kündigungstag ist vorbei. Trag die Verlängerung ein, dann rechnet Haben den nächsten aus.";
}

/**
 * Was die letzte Rechnung einer gekündigten Vorlage abrechnet (#4643); null, wenn nach dem Vertragsende keine mehr kommt. Passt ihr
 * Zeitraum nicht zum Vertragsende, sagt der Hinweis, was zu prüfen ist; zu früh endet er nur, wenn die Vorlage schon ein Ende hat.
 */
export function letzteRechnungHinweis({ bis, zeitraum }: LetzteRechnung, vertragsende: string): string | null {
  if (zeitraum === null) return null;
  const rechnung = `Die letzte Rechnung am ${formatDate(bis)} gilt für ${formatDate(zeitraum.from)} bis ${formatDate(zeitraum.to)}`;
  if (zeitraum.to === vertragsende) return `${rechnung}.`;
  const pruefen =
    zeitraum.to > vertragsende ? "Prüfe auf dieser Rechnung Zeitraum und Betrag." : "Die Tage danach bis zum Vertragsende rechnet die Vorlage nicht mehr ab.";
  return `${rechnung}, der Vertrag endet am ${formatDate(vertragsende)}. ${pruefen}`;
}
