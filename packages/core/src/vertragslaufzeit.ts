import { addDays } from "./holidays.ts";
import { addMonthsAnchored, invoiceRecurrenceSchedule, type ServicePeriodMode } from "./recurring.ts";
import { recurrenceParts } from "./recurrence.ts";

/*
 * Laufzeit und Kündigung eines Vertrags an Dauerbeleg und wiederkehrender Rechnung (#4050): bis wann die Mindestlaufzeit geht, um
 * wie viele Monate er sich danach verlängert und wie lange vor dem Ende gekündigt sein muss. Haben rechnet nur mit dem, was
 * eingetragen ist, und prüft keine Klausel.
 */

/** Kündigungsfrist als Dauer nach ISO 8601 wie das Intervall der Vorlage: 1 bis 99 Wochen oder Monate, etwa P6W oder P3M */
export const KUENDIGUNGSFRIST_PATTERN = /^P[1-9][0-9]?[WM]$/;

/** Längste Verlängerung in Monaten: zehn Jahre */
export const VERLAENGERUNG_MAX_MONATE = 120;

export interface Vertragslaufzeit {
  /** Letzter Tag der Mindestlaufzeit */
  minTermEnd: string | null;
  /** So viele Monate läuft der Vertrag danach jeweils weiter; leer = ohne festes Ende */
  renewalMonths: number | null;
  /** Kündigungsfrist zum Ende der Laufzeit (`KUENDIGUNGSFRIST_PATTERN`) */
  noticePeriod: string | null;
}

export interface Kuendigungstermin {
  /** Letzter Tag, an dem die Kündigung zugehen kann */
  kuendigenBis: string;
  /** Letzter Tag der Laufzeit, zu der dann gekündigt ist */
  vertragsende: string;
}

const istMonatsletzter = (datum: string) => addDays(datum, 1).endsWith("-01");

/**
 * Tag `monate` später oder, mit Minus, früher: derselbe Tag im Monat, fehlt er dort, der Monatsletzte (§ 188 Abs. 2 und 3 BGB). Ein
 * Monatsletzter bleibt einer: Auf eine Laufzeit bis zum 28.02. folgt eine bis zum 29.02. des Schaltjahres, weil die neue am
 * 01.03. beginnt.
 */
const umMonate = (datum: string, monate: number) => addMonthsAnchored(datum, monate, istMonatsletzter(datum) ? 31 : Number(datum.slice(8, 10)));

/**
 * Letzter Tag, an dem eine Kündigung zu `vertragsende` noch zugehen kann. Der Tag des Zugangs zählt nicht mit (§ 187 Abs. 1 BGB):
 * Mit drei Monaten Frist zum 31.05. ist es der letzte Tag im Februar. Fällt er auf ein Wochenende oder einen Feiertag, verschiebt
 * er sich nicht: § 193 BGB gilt für Kündigungsfristen nicht (BGH, Urteil vom 17.02.2005, III ZR 172/04).
 */
export function letzterKuendigungstag(vertragsende: string, noticePeriod: string): string {
  const { weeks, months } = recurrenceParts(noticePeriod);
  return weeks === null ? umMonate(vertragsende, -months) : addDays(vertragsende, -7 * weeks);
}

/** Monate von einem Datum zum anderen, ohne auf die Tage zu sehen */
const monateZwischen = (von: string, bis: string) =>
  (Number(bis.slice(0, 4)) - Number(von.slice(0, 4))) * 12 + Number(bis.slice(5, 7)) - Number(von.slice(5, 7));

/**
 * Der nächste Termin, zu dem sich der Vertrag noch rechtzeitig kündigen lässt. Ist der Kündigungstag vorbei, hat sich der Vertrag
 * verlängert, und es gilt die Laufzeit danach. Ohne Angaben und nach der letzten Laufzeit null.
 */
export function naechsterKuendigungstermin({ minTermEnd, renewalMonths, noticePeriod }: Vertragslaufzeit, heute: string): Kuendigungstermin | null {
  if (minTermEnd === null || noticePeriod === null) return null;
  const termin = (nummer: number): Kuendigungstermin => {
    // Jede Laufzeit von der ersten aus gerechnet, sonst bliebe nach einem Februar der 28. stehen
    const vertragsende = umMonate(minTermEnd, nummer * (renewalMonths ?? 0));
    return { kuendigenBis: letzterKuendigungstag(vertragsende, noticePeriod), vertragsende };
  };
  if (renewalMonths === null) {
    const einziger = termin(0);
    return einziger.kuendigenBis >= heute ? einziger : null;
  }
  // Die Laufzeit, die im Monat davor endet, liegt sicher nicht zu weit vorn: Der Kündigungstag liegt vor ihrem Ende
  const start = Math.max(0, Math.floor((monateZwischen(minTermEnd, heute) - 1) / renewalMonths));
  // let: Suche ohne feste Grenze; sie endet nach höchstens zwei Laufzeiten und der Kündigungsfrist
  for (let nummer = start; ; nummer++) {
    const naechster = termin(nummer);
    if (naechster.kuendigenBis >= heute) return naechster;
  }
}

/** Termine und Leistungszeitraum einer wiederkehrenden Rechnung */
export interface Rechnungstakt {
  nextDate: string;
  recurrence: string;
  anchorDay: number;
  servicePeriod: ServicePeriodMode;
}

/** Dauerbeleg oder wiederkehrende Rechnung; nur die Rechnung hat einen Leistungszeitraum */
export type KuendbareVorlage = Vertragslaufzeit & { endDate: string | null; noticeDoneFor: string | null } & (Rechnungstakt | { servicePeriod?: undefined });

export interface LetzteRechnung {
  /** „Letzte Rechnung bis“ der gekündigten Vorlage */
  bis: string;
  /** Leistungszeitraum der Rechnung, die erst nach dem Vertragsende kommt; null, wenn keine mehr kommt */
  zeitraum: { from: string; to: string } | null;
}

/**
 * Bis wann eine zum Vertragsende gekündigte Vorlage noch abrechnet (#4643). Wer im Nachhinein abrechnet, schreibt die Rechnung über
 * den letzten Zeitraum erst nach dem Vertragsende; sonst bliebe er offen. Es zählen alle Termine danach, deren Zeitraum vor ihnen
 * endet und noch im Vertrag beginnt. Das können zwei sein: Am 15. abgerechnet, gehört der 10.07. erst zur Rechnung vom 15.08. Ein
 * früheres Ende der Vorlage wird dafür nicht verlängert.
 */
export function letzteRechnungNachKuendigung(
  { nextDate, recurrence, anchorDay, servicePeriod, endDate }: Rechnungstakt & { endDate: string | null },
  vertragsende: string,
): LetzteRechnung {
  // let: der bisher letzte Termin, der noch zählt
  let letzte: LetzteRechnung = { bis: vertragsende, zeitraum: null };
  // let: von Termin zu Termin, bis keiner mehr zählt; am Ende des Kalenders fehlt der Folgetermin
  let termin: string | null = nextDate;
  while (termin !== null) {
    const plan = invoiceRecurrenceSchedule(termin, recurrence, servicePeriod, anchorDay);
    if (termin > vertragsende) {
      const zeitraum = plan?.period ?? null;
      const imNachhinein = zeitraum !== null && zeitraum.to < termin && zeitraum.from <= vertragsende;
      if (!imNachhinein || (endDate !== null && endDate < termin)) return letzte;
      letzte = { bis: termin, zeitraum };
    }
    termin = plan?.nextDate ?? null;
  }
  return letzte;
}

/**
 * Der Termin einer Vorlage mit ihrem Enddatum: Endet sie ohnehin bis zum Vertragsende, ist nichts mehr zu kündigen, ebenso wenn sie
 * zum abgehakten Vertragsende gekündigt ist und nur noch ihre letzte Rechnung kommt (`letzteRechnungNachKuendigung`).
 * `erledigt`, wenn genau diese Laufzeit abgehakt ist; die nächste ist wieder offen.
 */
export function kuendigungstermin(vorlage: KuendbareVorlage, heute: string): (Kuendigungstermin & { erledigt: boolean }) | null {
  const termin = naechsterKuendigungstermin(vorlage, heute);
  if (termin === null || (vorlage.endDate !== null && vorlage.endDate <= termin.vertragsende)) return null;
  const { endDate, noticeDoneFor } = vorlage;
  const gekuendigt =
    vorlage.servicePeriod !== undefined && endDate !== null && noticeDoneFor !== null && letzteRechnungNachKuendigung(vorlage, noticeDoneFor).bis === endDate;
  if (gekuendigt) return null;
  return { ...termin, erledigt: vorlage.noticeDoneFor === termin.vertragsende };
}

/** Was je Feld fehlt oder nicht passt; null, wo alles stimmt. Alle drei leer ist in Ordnung */
export function laufzeitFehler({ minTermEnd, renewalMonths, noticePeriod }: Vertragslaufzeit): Record<keyof Vertragslaufzeit, string | null> {
  const etwasGesetzt = minTermEnd !== null || renewalMonths !== null || noticePeriod !== null;
  return {
    minTermEnd: etwasGesetzt && minTermEnd === null ? "Mindestlaufzeit fehlt. Ohne sie steht kein Vertragsende fest." : null,
    renewalMonths:
      renewalMonths !== null && !(Number.isInteger(renewalMonths) && renewalMonths >= 1 && renewalMonths <= VERLAENGERUNG_MAX_MONATE)
        ? `Verlängerung muss zwischen 1 und ${VERLAENGERUNG_MAX_MONATE} Monaten liegen.`
        : null,
    noticePeriod:
      noticePeriod === null
        ? etwasGesetzt
          ? "Kündigungsfrist fehlt."
          : null
        : KUENDIGUNGSFRIST_PATTERN.test(noticePeriod)
          ? null
          : "Kündigungsfrist muss zwischen 1 und 99 Wochen oder Monaten liegen.",
  };
}

export const LAUFZEIT_VOR_BEGINN = "Die Mindestlaufzeit endet vor dem Vertragsbeginn.";

/** Endet die Mindestlaufzeit vor dem Vertragsbeginn? Der Beginn steht am Dauerbeleg anfangs auf dem ersten Termin (#3274) */
export const laufzeitVorBeginn = ({ minTermEnd, startDate }: { minTermEnd?: string | null; startDate?: string | null }): boolean =>
  Boolean(minTermEnd && startDate && minTermEnd < startDate);

/** „3 Monate“, „1 Woche“ */
export function kuendigungsfristText(noticePeriod: string): string {
  const { weeks, months } = recurrenceParts(noticePeriod);
  if (weeks !== null) return weeks === 1 ? "1 Woche" : `${weeks} Wochen`;
  return months === 1 ? "1 Monat" : `${months} Monate`;
}
