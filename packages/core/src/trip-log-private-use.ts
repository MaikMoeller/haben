import type { BasisPoints, Cents } from "./money.ts";
import { taxOf } from "./money.ts";
import { monthIndex, monthOfDate } from "./period.ts";
import type { Kontenrahmen, PostingLine } from "./posting.ts";
import { type PrivateUseMonth, privateUseMonths, privateUsePosting } from "./private-use.ts";

/*
 * Privatanteil eines betrieblichen Fahrzeugs nach dem Fahrtenbuch (#1092). Entnahme (§ 6 Abs. 1 Nr. 4 Satz 3 EStG) und
 * Bemessung der Umsatzsteuer (§ 10 Abs. 4 Satz 1 Nr. 2 UStG, UStAE 15.23 Abs. 5 Satz 4 Nr. 1 Buchst. b) teilen sich die
 * Kilometer, aber nicht die Kosten:
 *
 * - Für die Entnahme zählen alle Kosten und die AfA, bei Elektro- und Hybridautos AfA und Leasingraten nur zur Hälfte oder zu
 *   einem Viertel (Satz 3 Halbsatz 2), Sonderabschreibungen nicht (BMF vom 18.11.2009, BStBl I S. 1326, Rn. 32).
 * - Für die Umsatzsteuer zählen nur Kosten mit Vorsteuerabzug, diese ungekürzt, und statt der AfA die Anschaffungskosten,
 *   gleichmäßig über den Berichtigungszeitraum nach § 15a UStG.
 */

/** Zu welchem Teil AfA und Leasingraten in der Entnahme zählen (§ 6 Abs. 1 Nr. 4 Satz 3 Nr. 2 bis 5 EStG) */
export const CAR_COST_SHARES = [10_000, 5_000, 2_500] as const;
export type CarCostShare = BasisPoints & (typeof CAR_COST_SHARES)[number];

/** Kosten des Fahrzeugs im Zeitraum: mit Vorsteuerabzug netto, sonst der ganze Betrag */
export interface TripLogCosts {
  runningWithVat: Cents;
  runningWithoutVat: Cents;
  leasingWithVat: Cents;
  leasingWithoutVat: Cents;
}

export interface TripLogPrivateUseInput {
  costs: TripLogCosts;
  /** AfA im Zeitraum, ohne Sonderabschreibung (depreciationInMonths) */
  depreciation: Cents;
  /** Anteil der Anschaffungskosten für die Umsatzsteuer (acquisitionInMonths); 0 ohne Vorsteuerabzug beim Kauf */
  acquisition: Cents;
  costShare: CarCostShare;
  /** Betriebliche und alle Kilometer aus der Auswertung (tripLogSummary); Lücken zählen als nicht betrieblich */
  km: { business: number; total: number };
}

/** Entnahme, Bemessungsgrundlage und Umsatzsteuer eines Zeitraums */
export function tripLogPrivateUse({ costs, depreciation, acquisition, costShare, km }: TripLogPrivateUseInput): PrivateUseMonth {
  const privatePart = (amount: Cents) => (km.total === 0 ? 0 : Math.round((amount * (km.total - km.business)) / km.total));
  const reduced = Math.round(((depreciation + costs.leasingWithVat + costs.leasingWithoutVat) * costShare) / 10_000);
  const vatBase = privatePart(costs.runningWithVat + costs.leasingWithVat + acquisition);
  return { withdrawal: privatePart(costs.runningWithVat + costs.runningWithoutVat + reduced), vatBase, vat: taxOf(vatBase, 1900) };
}

/** Was von der Anlage zählt: Anschaffung, „In Haben ab“ und Abgang, Nutzungsdauer in Monaten (null beim GWG und Sammelposten) */
export interface TripLogAsset {
  acquisitionDate: string;
  openingDate: string | null;
  disposalDate: string | null;
  usefulLifeMonths: number | null;
  cost: Cents;
}

/** Der Teil für den Monat `index` (ab 0) von `count`; alle zusammen ergeben genau `amount` */
const monthlyPart = (amount: Cents, count: number, index: number): Cents => Math.round((amount * (index + 1)) / count) - Math.round((amount * index) / count);

const sum = (amounts: readonly Cents[]): Cents => amounts.reduce((s, a) => s + a, 0);

/** AfA eines Jahres, gleichmäßig auf die Monate verteilt, in denen die Anlage im Jahr abgeschrieben wird; davon die aus `months` */
export function depreciationInMonths(asset: TripLogAsset, year: number, depreciation: Cents, months: readonly number[]): Cents {
  const inUse = privateUseMonths(asset, year);
  const end = asset.usefulLifeMonths === null ? Infinity : monthIndex(monthOfDate(asset.acquisitionDate)) + asset.usefulLifeMonths;
  const withinLife = inUse.filter((month) => monthIndex({ year, month }) < end);
  // Einen Rest nach der Nutzungsdauer gibt es nur bei einer Übernahme an ihrem Ende; er gehört zum ganzen Jahr
  const depreciated = withinLife.length > 0 ? withinLife : inUse;
  return sum(depreciated.map((month, i) => (months.includes(month) ? monthlyPart(depreciation, depreciated.length, i) : 0)));
}

/** Berichtigungszeitraum beweglicher Wirtschaftsgüter: fünf Jahre (§ 15a Abs. 1 Satz 1 UStG) */
const ADJUSTMENT_MONTHS = 60;
/** Darunter zählen die Anschaffungskosten sofort (§ 10 Abs. 4 Satz 1 Nr. 2 Satz 3 UStG) */
const SPREAD_FROM: Cents = 50_000;

/**
 * Anteil der Anschaffungskosten in `months`: gleichmäßig über fünf Jahre, bei kürzerer Nutzungsdauer über diese (§ 15a Abs. 1
 * und Abs. 5 Satz 2 UStG). Der Zeitraum beginnt mit einem vollen Monat (§ 45 UStDV, UStAE 15a.3 Abs. 1 Satz 6 und Abs. 6):
 * Endet er vor dem 16., zählt der letzte Monat nicht, dafür der erste ganz. Das ist bei einer Anschaffung bis zum 16. so.
 */
export function acquisitionInMonths(asset: TripLogAsset, year: number, months: readonly number[]): Cents {
  const { acquisitionDate, cost, usefulLifeMonths } = asset;
  if (cost < SPREAD_FROM) return spreadInMonths(asset, cost, { start: monthIndex(monthOfDate(acquisitionDate)), length: 1 }, year, months);
  const length = Math.min(ADJUSTMENT_MONTHS, usefulLifeMonths ?? ADJUSTMENT_MONTHS);
  return spreadInMonths(asset, cost, { start: adjustmentStart(acquisitionDate), length }, year, months);
}

/**
 * Anteil nachträglicher Anschaffungskosten in `months`: Jede läuft ab ihrem Tag über eigene fünf Jahre, auch wenn die
 * Nutzungsdauer des Fahrzeugs kürzer ist (§ 15a Abs. 6 UStG, UStAE 15a.8 Abs. 1 mit Beispiel)
 */
export function additionsInMonths(asset: TripLogAsset, additions: readonly { date: string; amount: Cents }[], year: number, months: readonly number[]): Cents {
  return sum(additions.map(({ date, amount }) => spreadInMonths(asset, amount, { start: adjustmentStart(date), length: ADJUSTMENT_MONTHS }, year, months)));
}

const adjustmentStart = (date: string) => monthIndex(monthOfDate(date)) + (Number(date.slice(8, 10)) <= 16 ? 0 : 1);

/** `amount` gleichmäßig über `length` Monate ab dem Monat `start`; davon die aus `months` */
function spreadInMonths(
  asset: TripLogAsset,
  amount: Cents,
  { start, length }: { start: number; length: number },
  year: number,
  months: readonly number[],
): Cents {
  return sum(
    privateUseMonths(asset, year).map((month) => {
      const index = monthIndex({ year, month }) - start;
      return months.includes(month) && index >= 0 && index < length ? monthlyPart(amount, length, index) : 0;
    }),
  );
}

/**
 * Buchung wie bei der 1-%-Regel (privateUsePosting). `booked` ist, was für das Jahr schon gebucht ist: Der Jahresausgleich
 * bucht je Konto nur den Unterschied, bei zu viel Gebuchtem auf der anderen Seite. Den Steuerschlüssel behält eine Zeile nur,
 * wenn ihn alle verrechneten tragen; sonst passte er nicht zu ihrem Betrag.
 */
export function tripLogPrivateUsePosting(total: PrivateUseMonth, booked: readonly PrivateUseMonth[], kontenrahmen: Kontenrahmen): PostingLine[] {
  const all = [
    ...privateUsePosting(total, kontenrahmen).map((line) => ({ ...line, amount: line.debit - line.credit })),
    ...booked.flatMap((use) => privateUsePosting(use, kontenrahmen).map((line) => ({ ...line, amount: line.credit - line.debit }))),
  ];
  return [...new Set(all.map((line) => line.account))].flatMap((account) => {
    const lines = all.filter((line) => line.account === account);
    const amount = sum(lines.map((line) => line.amount));
    const taxCode = lines.every((line) => line.taxCode === lines[0]!.taxCode) ? lines[0]!.taxCode : null;
    return amount === 0 ? [] : [{ account, debit: Math.max(amount, 0), credit: Math.max(-amount, 0), taxCode }];
  });
}
