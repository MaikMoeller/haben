import {
  acquisitionInMonths,
  additionsInMonths,
  addDays,
  depreciationInMonths,
  isKapitalgesellschaft,
  isZmJahr,
  monthsOfPeriod,
  type PostingLine,
  type PrivateUseMonth,
  periodLabel,
  periodRange,
  tripLogPrivateUse,
  tripLogPrivateUsePosting,
  type VatPeriod,
  type Zeitraum,
} from "@haben/core";
import { and, asc, eq } from "drizzle-orm";
import { formatDate } from "../../../lib/format.ts";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { type Asset, documentInputVat, kleinunternehmerInYear, listAssets, periodReported, validTripLogPosting } from "../buchhaltung/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { TripLogError } from "./error.ts";
import { assertOnlyVehicleOfAsset, assertTripLogMethod } from "./private-use-method.ts";
import type { PrivateUseInput } from "./private-use-schema.ts";
import { tripLog } from "./trips.ts";
import type { Vehicle } from "./vehicles.ts";

/*
 * Privatanteil eines betrieblichen Fahrzeugs nach dem Fahrtenbuch für einen Monat, ein Quartal oder das Jahr (#1092). Die
 * Kosten kommen von Hand, Kilometer und AfA aus Haben (trip-log-private-use.ts in @haben/core). Das Jahr rechnet mit den
 * Kilometern und Kosten des ganzen Jahres und bucht nur den Unterschied zu seinen schon gebuchten Zeiträumen.
 */

const { tripLogPostings: postings } = schema;

export type TripLogPosting = typeof postings.$inferSelect;

/** Gebuchte Zeiträume eines Jahres, ohne stornierte */
export const validPostings = (q: Db | Tx, vehicleId: string, year: number): Promise<TripLogPosting[]> =>
  q
    .select()
    .from(postings)
    .where(and(eq(postings.vehicleId, vehicleId), eq(postings.year, year), validTripLogPosting()))
    .orderBy(asc(postings.month));

const sumOf = (uses: readonly PrivateUseMonth[]): PrivateUseMonth => ({
  withdrawal: uses.reduce((s, u) => s + u.withdrawal, 0),
  vatBase: uses.reduce((s, u) => s + u.vatBase, 0),
  vat: uses.reduce((s, u) => s + u.vat, 0),
});

/** Ein Zeitraum lässt sich einmal buchen, nach seinem Ende und vor dem Jahr, zu dem er gehört; null, wenn er offen ist */
export function periodProblem(period: VatPeriod, booked: readonly VatPeriod[], today: string): string | null {
  const lastDay = lastDayOfPeriod(period);
  if (today < lastDay) return `${periodLabel(period)} lässt sich ab dem ${formatDate(lastDay)} buchen.`;
  if (booked.some(isZmJahr)) return `Das Jahr ${period.year} ist für dieses Fahrzeug schon gebucht. Storniere es, um noch etwas zu ändern.`;
  if (isZmJahr(period)) return null;
  const months = new Set(monthsOfPeriod(period).map((m) => m.month));
  const overlap = booked.find((b) => monthsOfPeriod(b).some((m) => months.has(m.month)));
  return overlap ? `${periodLabel(overlap)} ist für dieses Fahrzeug schon gebucht. Storniere die Buchung, um den Zeitraum neu zu buchen.` : null;
}

/** Bruchteile gibt es für Elektro- und Hybridautos, angeschafft 2019 bis 2030 (§ 6 Abs. 1 Nr. 4 Satz 3 Nr. 2 bis 5 EStG) */
const reducedCostsPossible = (acquisitionDate: string) => acquisitionDate >= "2019-01-01" && acquisitionDate < "2031-01-01";

/** Letzter Tag des Zeitraums: Tag der Buchung */
const lastDayOfPeriod = (period: VatPeriod): string => addDays(periodRange(period).end, -1);

/** Erster und letzter Tag, für die Auswertung der Kilometer */
export const daysOfPeriod = (period: VatPeriod): Zeitraum => ({ von: periodRange(period).start, bis: lastDayOfPeriod(period) });

/** Nachträgliche Kosten, deren Beleg Vorsteuer abzieht; nach dem Kauf selbst fragt das Formular */
async function additionsWithInputVat(q: Db | Tx, { additions }: Pick<Asset, "additions">) {
  const flags = await Promise.all(additions.map((a) => documentInputVat(a.documentId, a.documentAssetNumber, q)));
  return additions.filter((_, i) => flags[i]);
}

/** AfA und Anschaffungskosten der verknüpften Anlage im Zeitraum; ohne Anlage beides 0 */
async function assetCosts(q: Db | Tx, vehicle: Vehicle, input: PrivateUseInput, regular: readonly number[]) {
  if (!vehicle.assetId) return { depreciation: 0, acquisition: 0 };
  await assertOnlyVehicleOfAsset(q, vehicle.id, vehicle.assetId, input.year);
  const asset = (await listAssets(input.year, q)).find((a) => a.id === vehicle.assetId)!;
  if (asset.afaPlanFehler) throw new TripLogError(`Die AfA von „${asset.name}“ lässt sich nicht rechnen: ${asset.afaPlanFehler}`);
  if (input.costShare !== 10_000 && !reducedCostsPossible(asset.acquisitionDate)) {
    throw new TripLogError("Die Hälfte oder ein Viertel zählt nur bei Fahrzeugen, die 2019 bis 2030 angeschafft sind.");
  }
  const months = monthsOfPeriod(input).map((m) => m.month);
  const deductible = await additionsWithInputVat(q, asset);
  return {
    depreciation: depreciationInMonths(asset, input.year, asset.year?.depreciation ?? 0, months),
    acquisition: (input.inputVat ? acquisitionInMonths(asset, input.year, regular) : 0) + additionsInMonths(asset, deductible, input.year, regular),
  };
}

/** Rechnet den Privatanteil und was davon zu buchen ist; lehnt mit einer Meldung ab, was sich so nicht buchen lässt */
export async function privateUsePlan(q: Db | Tx, vehicle: Vehicle, input: PrivateUseInput, today: string) {
  const company = await loadCompany(q);
  if (isKapitalgesellschaft(company.rechtsform)) {
    throw new TripLogError("Den Privatanteil gibt es nur im Einzelunternehmen und in der GbR; in GmbH und UG ist die private Nutzung Arbeitslohn.");
  }
  if (vehicle.assignment !== "betrieblich") throw new TripLogError("Einen Privatanteil gibt es nur beim betrieblichen Fahrzeug.");
  const booked = await validPostings(q, vehicle.id, input.year);
  const problem = periodProblem(input, booked, today);
  if (problem) throw new TripLogError(problem);
  await assertTripLogMethod(q, vehicle, [input.year]);

  const isSmallBusiness = await kleinunternehmerInYear(input.year, q);
  const regular = monthsOfPeriod(input).flatMap(({ month }) => (isSmallBusiness(month) ? [] : [month]));
  if (regular.length === 0 && (input.costs.runningWithVat || input.costs.leasingWithVat)) {
    throw new TripLogError("Als Kleinunternehmer ziehst du keine Vorsteuer. Trag die Kosten brutto unter „ohne Vorsteuer“ ein.");
  }

  const lastDay = lastDayOfPeriod(input);
  const { summary } = await tripLog(vehicle.id, daysOfPeriod(input), q);
  if (summary.total === 0) throw new TripLogError(`Im Fahrtenbuch stehen für ${periodLabel(input)} keine Kilometer.`);
  const { business, total, unrecorded } = summary;

  const { depreciation, acquisition } = await assetCosts(q, vehicle, input, regular);
  const use = tripLogPrivateUse({ costs: input.costs, depreciation, acquisition, costShare: input.costShare, km: { business, total } });
  const alreadyBooked = sumOf(booked);
  const lines: PostingLine[] = tripLogPrivateUsePosting(use, isZmJahr(input) ? booked : [], company.kontenrahmen);
  if (lines.length === 0) {
    throw new TripLogError(
      booked.length > 0 && isZmJahr(input)
        ? `Das Jahr ${input.year} passt schon zu den gebuchten Zeiträumen.`
        : `Für ${periodLabel(input)} gibt es keinen Privatanteil zu buchen.`,
    );
  }
  return {
    date: lastDay,
    km: { business, total, unrecorded, commute: summary.km.betriebsstaette },
    coverage: summary.coverage,
    depreciation,
    acquisition,
    /** Privatanteil des ganzen Zeitraums */
    use,
    /** Beim Jahr: was für seine Zeiträume schon gebucht ist */
    booked: isZmJahr(input) && booked.length > 0 ? alreadyBooked : null,
    /** Was diese Buchung bucht */
    posting: isZmJahr(input) ? difference(use, alreadyBooked) : use,
    lines,
    /** Die Voranmeldung oder Jahreserklärung ist schon abgegeben und danach zu berichtigen */
    reported: await periodReported(q, lastDay),
  };
}

const difference = (a: PrivateUseMonth, b: PrivateUseMonth): PrivateUseMonth => ({
  withdrawal: a.withdrawal - b.withdrawal,
  vatBase: a.vatBase - b.vatBase,
  vat: a.vat - b.vat,
});
