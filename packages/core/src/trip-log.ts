import { imZeitraum, type Zeitraum } from "./bwa-zeitraum.ts";
import { addDays } from "./holidays.ts";
import { daysBetween } from "./matching.ts";
import type { BasisPoints } from "./money.ts";
import { datumDeutsch } from "./period.ts";
import { isKapitalgesellschaft, type Rechtsform } from "./rechtsform.ts";

/*
 * Fahrtenbuch (#1092): Reihenfolge der Kilometerstände, Lücken und betrieblicher Anteil. Gerechnet wird in ganzen Kilometern.
 * Angaben je Fahrt: BMF vom 18.11.2009 (BStBl I S. 1326), Rn. 24 und 29, und R 8.1 Abs. 9 Nr. 2 LStR.
 */

/** „stand“ ist ein Kilometerstand ohne Fahrt, etwa zu Beginn und am Ende eines Zeitraums (BMF vom 18.11.2009, Rn. 4) */
export const TRIP_KINDS = ["betrieblich", "betriebsstaette", "privat", "stand"] as const;
export type TripKind = (typeof TRIP_KINDS)[number];

export const TRIP_KIND_LABEL: Record<TripKind, string> = {
  betrieblich: "Betriebliche Fahrt",
  betriebsstaette: "Weg zur Betriebsstätte",
  privat: "Privatfahrt",
  stand: "Kilometerstand",
};

/** Wem das Fahrzeug steuerlich gehört: Privat- oder Betriebsvermögen, auch gemietet oder geleast */
export const VEHICLE_ASSIGNMENTS = ["privat", "betrieblich"] as const;
export type VehicleAssignment = (typeof VEHICLE_ASSIGNMENTS)[number];

export const VEHICLE_ASSIGNMENT_LABEL: Record<VehicleAssignment, string> = { privat: "Privates Fahrzeug", betrieblich: "Betriebliches Fahrzeug" };

/** Tage als JJJJ-MM-TT; beim Kilometerstand sind Beginn und Ende gleich */
export interface TripSpan {
  startDate: string;
  endDate: string;
  startKm: number;
  endKm: number;
}

export interface TripConflict<T extends TripSpan> {
  /** „km“: Die Kilometer überschneiden sich; „date“: Der höhere Kilometerstand läge an einem früheren Tag */
  reason: "km" | "date";
  entry: T;
}

/** Eine Zeile des Fahrtenbuchs, für Seite, CSV und PDF; ein Storno steht an der Zeile, die es aufhebt */
export interface TripLogEntry extends TripSpan {
  id: string;
  kind: TripKind;
  destination: string;
  detour: string;
  purpose: string;
  partner: string;
  /** Tag der Erfassung; seitdem ist die Zeile fest (GoBD, BMF vom 28.11.2019, Rz. 85: Erfassungsdatum) */
  recordedOn: string;
  /** Tag des Stornos; null: gültig */
  reversedOn: string | null;
}

/** „10.080 km“, mit geschütztem Leerzeichen wie formatEuro */
export const formatKm = (km: number): string => `${km.toLocaleString("de-DE")}\u00a0km`;

const byKm = (a: TripSpan, b: TripSpan) =>
  a.startKm - b.startKm || a.endKm - b.endKm || a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate);

/** Einträge in der Reihenfolge ihrer Kilometerstände; ohne Überschneidung ist das auch die zeitliche */
export const sortTrips = <T extends TripSpan>(entries: readonly T[]): T[] => entries.toSorted(byKm);

function conflictWith(entry: TripSpan, added: TripSpan): TripConflict<TripSpan>["reason"] | null {
  if (added.startKm < entry.endKm && entry.startKm < added.endKm) return "km";
  const before = entry.endKm <= added.startKm;
  const after = entry.startKm >= added.endKm;
  // Zwei gleiche Kilometerstände: Das Fahrzeug stand, die Reihenfolge der Tage ist frei
  if (before && after) return null;
  if (before && entry.endDate > added.startDate) return "date";
  return after && entry.startDate < added.endDate ? "date" : null;
}

/** Je Stelle der bisher beste Eintrag */
function running<T>(entries: readonly T[], better: (a: T, b: T) => boolean): T[] {
  const best: T[] = [];
  for (const entry of entries) {
    const previous = best.at(-1);
    best.push(previous !== undefined && !better(entry, previous) ? previous : entry);
  }
  return best;
}

/** Erste Stelle der sortierten Einträge, an der `reached` gilt; davor gilt es nirgends, dahinter überall */
function firstIndex<T>(sorted: readonly T[], reached: (entry: T) => boolean): number {
  // let: die Grenzen der binären Suche rücken zusammen
  let [low, high] = [0, sorted.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (reached(sorted[middle]!)) high = middle;
    else low = middle + 1;
  }
  return low;
}

const kmOrder = (a: TripSpan, b: TripSpan) => a.startKm - b.startKm || a.endKm - b.endKm;

/**
 * Sucht für beliebig viele Fahrten einen Eintrag, zu dem sie nicht passen, und sortiert die Einträge dafür nur einmal. Die
 * Einträge dürfen sich auch untereinander widersprechen, und `added` darf selbst darunter sein, wie beim Abgleich der Zeilen
 * einer Datei. Vier Einträge genügen: Passt `added` zu dem davor mit dem höchsten Kilometerstand und zum nächsten danach,
 * überschneidet sich nichts; passt es dann auch zum spätesten davor und zum frühesten danach, stimmen alle Tage. Genannt
 * wird zuerst ein Eintrag mit denselben Kilometern, weil der Widerspruch dort am ehesten liegt.
 */
export function tripConflictFinder<T extends TripSpan>(entries: readonly T[]): (added: TripSpan) => TripConflict<T> | null {
  const sorted = sortTrips(entries);
  const highest = running(sorted, (a, b) => a.endKm > b.endKm);
  const latest = running(sorted, (a, b) => a.endDate > b.endDate);
  const earliest = running(sorted.toReversed(), (a, b) => a.startDate < b.startDate).reverse();
  return (added) => {
    const from = firstIndex(sorted, (entry) => kmOrder(entry, added) >= 0);
    const after = firstIndex(sorted, (entry) => kmOrder(entry, added) > 0);
    const next = sorted[from] === added ? from + 1 : from;
    const conflicts = [highest[from - 1], sorted[next], latest[from - 1], earliest[after]].flatMap((entry) => {
      const reason = entry && conflictWith(entry, added);
      return reason ? [{ reason, entry }] : [];
    });
    return conflicts.find(({ reason }) => reason === "km") ?? conflicts[0] ?? null;
  };
}

/** Ein Eintrag, zu dem `added` nicht passt. `entries` ohne Stornos und ohne Stornierte, sonst blockierten sie die Korrektur. */
export const tripConflict = <T extends TripSpan>(entries: readonly T[], added: TripSpan): TripConflict<T> | null => tripConflictFinder(entries)(added);

type KindedSpan = TripSpan & { kind: TripKind };

/**
 * Ob die Kilometer zwischen zwei Einträgen im Zeitraum gefahren sein können. Der Tag einer Fahrt zählt mit, davor und danach kann
 * das Fahrzeug noch gefahren sein. Ein Kilometerstand trennt dagegen: Der am 31.12. schließt das alte Jahr ab, der am 1.1.
 * beginnt das neue. Kommen beide Zeiträume infrage, zählt die Lücke in beiden ganz, zulasten des betrieblichen Anteils.
 */
function gapInPeriod(previous: KindedSpan, next: KindedSpan, period: Zeitraum): boolean {
  const from = previous.kind === "stand" ? addDays(previous.endDate, 1) : previous.endDate;
  const to = next.kind === "stand" ? addDays(next.startDate, -1) : next.startDate;
  // Bleibt so kein Tag übrig, etwa bei Kilometerständen an Silvester und Neujahr, zählen die Tage der Einträge selbst
  return from <= to ? from <= period.bis && to >= period.von : previous.endDate <= period.bis && next.startDate >= period.von;
}

/** Kilometer ohne Eintrag zwischen zwei Einträgen, vom Ende des einen bis zum Beginn des nächsten, soweit sie in den Zeitraum fallen können */
export function tripGaps(entries: readonly KindedSpan[], period: Zeitraum): TripSpan[] {
  const sorted = sortTrips(entries);
  return sorted.flatMap((next, i) => {
    const previous = sorted[i - 1];
    if (!previous || previous.endKm >= next.startKm || !gapInPeriod(previous, next, period)) return [];
    return [{ startKm: previous.endKm, endKm: next.startKm, startDate: previous.endDate, endDate: next.startDate }];
  });
}

export type TripLogLine<T extends TripSpan> = { type: "entry"; entry: T } | { type: "gap"; gap: TripSpan };

/** Einträge und Lücken in einer Folge nach Kilometerstand: Eine Lücke steht dort, wo die Kilometer fehlen */
export function tripLogLines<T extends TripSpan>(entries: readonly T[], gaps: readonly TripSpan[]): TripLogLine<T>[] {
  const lines = [
    ...entries.map((entry) => ({ span: entry as TripSpan, line: { type: "entry" as const, entry } })),
    ...gaps.map((gap) => ({ span: gap, line: { type: "gap" as const, gap } })),
  ];
  return lines.sort((a, b) => byKm(a.span, b.span)).map(({ line }) => line);
}

export interface TripLogSummary {
  km: Record<Exclude<TripKind, "stand">, number>;
  /** Kilometer der Lücken; sie zählen als nicht betrieblich */
  unrecorded: number;
  gaps: TripSpan[];
  /**
   * Wege zur Betriebsstätte zählen bei Gewinneinkünften betrieblich (BMF vom 18.11.2009, Rn. 1). Beim Dienstwagen einer GmbH oder
   * UG gehören sie mit den Privatfahrten zum Arbeitslohn (§ 8 Abs. 2 Satz 4 EStG, UStAE 15.23 Abs. 11 Nr. 2, Beispiel 2).
   */
  commuteIsBusiness: boolean;
  business: number;
  total: number;
  /** Abgerundet, damit 49,995 % nicht als 50 % dasteht; null ohne Kilometer */
  businessShare: BasisPoints | null;
  /** Zu mehr als 50 % betrieblich genutzt (§ 6 Abs. 1 Nr. 4 Satz 2 EStG), aus den Kilometern statt aus dem gerundeten Anteil */
  moreThanHalf: boolean;
  /** Erster und letzter aufgezeichneter Stand; davor und danach weiß Haben nichts über die Kilometer */
  first: { date: string; km: number } | null;
  last: { date: string; km: number } | null;
  /** Tag des ersten Eintrags überhaupt, wenn er nach dem Beginn liegt, und des letzten, wenn er vor dem Ende liegt; sonst null */
  coverage: { startsLate: string | null; endsEarly: string | null };
}

/** Einträge, die in den Zeitraum zählen: Eine Fahrt über das Ende hinaus zählt ganz in dem Zeitraum, in dem sie beginnt */
export const tripsInPeriod = <T extends TripSpan>(entries: readonly T[], period: Zeitraum): T[] =>
  sortTrips(entries).filter((entry) => imZeitraum(period, entry.startDate));

const distance = (span: TripSpan) => span.endKm - span.startKm;
const sumKm = (spans: readonly TripSpan[]) => spans.reduce((sum, span) => sum + distance(span), 0);

/** Auswertung für einen Zeitraum. `entries` sind alle gültigen Einträge des Fahrzeugs, auch außerhalb, wegen der Lücken am Rand. */
export function tripLogSummary(entries: readonly KindedSpan[], period: Zeitraum, rechtsform: Rechtsform): TripLogSummary {
  const counted = tripsInPeriod(entries, period);
  const kmOf = (kind: TripKind) => sumKm(counted.filter((entry) => entry.kind === kind));
  const km = { betrieblich: kmOf("betrieblich"), betriebsstaette: kmOf("betriebsstaette"), privat: kmOf("privat") };
  const gaps = tripGaps(entries, period);
  const sorted = sortTrips(entries);
  const [begin, end] = [sorted[0]?.startDate, sorted.at(-1)?.endDate];
  const unrecorded = sumKm(gaps);
  const commuteIsBusiness = !isKapitalgesellschaft(rechtsform);
  const business = km.betrieblich + (commuteIsBusiness ? km.betriebsstaette : 0);
  const total = km.betrieblich + km.betriebsstaette + km.privat + unrecorded;
  const first = counted[0];
  const last = counted.at(-1);
  return {
    km,
    unrecorded,
    gaps,
    commuteIsBusiness,
    business,
    total,
    businessShare: total === 0 ? null : Math.floor((business * 10_000) / total),
    moreThanHalf: business * 2 > total,
    first: first ? { date: first.startDate, km: first.startKm } : null,
    last: last ? { date: last.endDate, km: last.endKm } : null,
    coverage: { startsLate: begin && begin > period.von ? begin : null, endsEarly: end && end < period.bis ? end : null },
  };
}

/**
 * Ab wie vielen Tagen nach dem Ende einer Fahrt ihr Eintrag als spät gilt. Das Fahrtenbuch ist zeitnah zu führen (BMF vom
 * 18.11.2009, Rn. 24), eine Frist in Tagen nennt das Gesetz nicht; sieben Kalendertage gelten für Arbeitnehmer, wenn die Fahrt
 * selbst automatisch erfasst ist (BMF vom 03.03.2022, Rn. 29). Deshalb nur ein Hinweis, keine Sperre.
 */
export const LATE_AFTER_DAYS = 7;

export const isLateTrip = ({ endDate, recordedOn }: { endDate: string; recordedOn: string }): boolean =>
  recordedOn > endDate && daysBetween(endDate, recordedOn) > LATE_AFTER_DAYS;

/** Von welchem bis zu welchem Stand aufgezeichnet ist, für Seite und PDF; null ohne Einträge */
export const tripLogCovered = ({ first, last }: TripLogSummary): string | null =>
  first && last && `Aufgezeichnet vom ${datumDeutsch(first.date)} (${formatKm(first.km)}) bis ${datumDeutsch(last.date)} (${formatKm(last.km)}).`;

/** Fahrtenbuch eines Fahrzeugs für einen Zeitraum, für CSV und PDF */
export interface TripLogReport {
  firma: string;
  vehicle: { name: string; licensePlate: string; assignment: VehicleAssignment };
  zeitraum: Zeitraum;
  /** Tag, an dem der Bericht erstellt ist */
  stand: string;
  /** Auch stornierte Einträge */
  entries: readonly TripLogEntry[];
  summary: TripLogSummary;
}
