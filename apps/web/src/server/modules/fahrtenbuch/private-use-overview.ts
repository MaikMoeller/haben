import { filingPeriodsOfYear, isKapitalgesellschaft, isZmJahr, monthsOfPeriod, type VatPeriod, ZM_JAHR } from "@haben/core";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { documentInputVat, kleinunternehmerInYear } from "../buchhaltung/index.ts";
import { listGbrPartners, loadCompany, loadFrequencies } from "../stammdaten/index.ts";
import { daysOfPeriod, periodProblem } from "./private-use.ts";
import { listPrivateUse } from "./private-use-lists.ts";
import { tripLogMethodProblem } from "./private-use-method.ts";
import { tripLogReader } from "./trips.ts";
import type { Vehicle } from "./vehicles.ts";

/* Was die Karte „Privatanteil“ und ihr Formular zu einem Fahrzeug und Jahr zeigen (#1092) */

/**
 * Ob beim Kauf Vorsteuer gezogen wurde: laut Beleg der Anlage, sonst wie beim letzten Mal, soweit es daran zu sehen ist. null
 * heißt nachfragen; mit nachträglichen Kosten sagt der gebuchte Betrag nichts mehr über den Kauf
 */
async function inputVatOfPurchase(assetId: string, booked: readonly { acquisition: number }[]): Promise<boolean | null> {
  const [asset] = await db
    .select({ documentId: schema.assets.documentId, number: schema.assets.documentAssetNumber })
    .from(schema.assets)
    .where(eq(schema.assets.id, assetId));
  if (asset?.documentId) return documentInputVat(asset.documentId, asset.number);
  const additions = await db.$count(schema.assetAdditions, eq(schema.assetAdditions.assetId, assetId));
  return additions === 0 && booked.some((p) => p.acquisition > 0) ? true : null;
}

/** null, wo es keinen Privatanteil gibt: privates Fahrzeug, GmbH und UG */
export async function privateUseOverview(vehicle: Pick<Vehicle, "id" | "assignment" | "assetId" | "leasedVehicleId">, year: number, today: string) {
  const { rechtsform } = await loadCompany();
  if (vehicle.assignment !== "betrieblich" || isKapitalgesellschaft(rechtsform)) return null;
  const [postings, log, frequencies, isSmallBusiness, problem, gbrPartners] = await Promise.all([
    listPrivateUse(vehicle.id, year),
    tripLogReader(vehicle.id),
    loadFrequencies(),
    kleinunternehmerInYear(year),
    tripLogMethodProblem(db, vehicle, [year]),
    rechtsform === "gbr" ? listGbrPartners() : null,
  ]);
  const kmIn = (period: VatPeriod) => log(daysOfPeriod(period)).summary;
  const booked = postings.filter((p) => !p.reversedOn);
  const yearBooked = booked.some(isZmJahr);
  const worthBooking = (period: VatPeriod) => kmIn(period).total > kmIn(period).business || (isZmJahr(period) && booked.length > 0);
  /** Als Kleinunternehmer gibt es keine Voranmeldung, auch wenn die Einstellung noch einen Zeitraum nennt */
  const isRegular = (period: VatPeriod) => monthsOfPeriod(period).some(({ month }) => !isSmallBusiness(month));
  const periods: VatPeriod[] = [...filingPeriodsOfYear(frequencies, year).filter(isRegular), { year, month: ZM_JAHR }];
  return {
    year,
    postings: postings.map((p) => {
      const { total, business } = kmIn(p);
      const valid = !p.reversedOn;
      /** Mit dem Jahr verrechnet: Erst dessen Storno gibt den Zeitraum wieder frei */
      const settledByYear = valid && yearBooked && !isZmJahr(p);
      return {
        ...p,
        settledByYear,
        /** Das Jahr hat nur den Unterschied zu anderen Zeiträumen gebucht */
        isSettlement: valid && isZmJahr(p) && booked.length > 1,
        /** Seit der Buchung kam eine Fahrt dazu oder ist eine storniert; mit dem Jahr zählt nur noch dessen Zeile */
        kmChanged: valid && !settledByYear && (total !== p.totalKm || business !== p.businessKm),
      };
    }),
    /** Was sich heute buchen lässt: Voranmeldungszeiträume und das Jahr mit privaten Kilometern, das Jahr auch zum Ausgleich */
    periods: periods.filter((period) => periodProblem(period, booked, today) === null && worthBooking(period)).map((period) => period.month),
    problem,
    /** Nicht das ganze Jahr Kleinunternehmer: Vorsteuer und Umsatzsteuer kommen vor */
    withVat: isRegular({ year, month: ZM_JAHR }),
    hasAsset: vehicle.assetId !== null,
    hasReference: vehicle.assetId !== null || vehicle.leasedVehicleId !== null,
    inputVat: vehicle.assetId ? await inputVatOfPurchase(vehicle.assetId, booked) : null,
    gbrPartners,
  };
}
export type PrivateUseOverview = NonNullable<Awaited<ReturnType<typeof privateUseOverview>>>;
export type PrivateUseListEntry = PrivateUseOverview["postings"][number];
