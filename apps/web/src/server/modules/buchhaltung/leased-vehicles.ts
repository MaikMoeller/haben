import { isKapitalgesellschaft, kalenderjahr, type CarPrivateUse } from "@haben/core";
import { asc, eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { kleinunternehmerInYear } from "./asset-kleinunternehmer.ts";
import { privateUseForYear } from "./assets.ts";
import type { LeasedVehicleInput } from "./leased-vehicle-schema.ts";
import { assertNoTripLogPosting } from "./trip-log-postings.ts";

/*
 * Gemietete und geleaste Fahrzeuge mit Privatnutzung (#3085): dieselbe Rechnung wie ein Firmenwagen im Anlagenverzeichnis
 * (privateUseMonth), aber ohne Anlage. Kz 81 und EÜR rechnen sie aus diesem Nebenbuch, bis das Jahr mit der AfA gebucht
 * ist (leased-vehicles-buchen.ts); gebucht wird mit der Herkunft „fahrzeug“, die überall wie die einer Anlage zählt.
 */

export type LeasedVehicle = typeof schema.leasedVehicles.$inferSelect;

export class LeasedVehicleUserError extends UserError {}

export function vehiclePrivateUse(vehicle: LeasedVehicle): CarPrivateUse {
  return { listPrice: vehicle.listPrice, drive: vehicle.drive, rate: vehicle.rate, vat: vehicle.vat };
}

/**
 * Privatnutzung eines Jahres: von „Leasing ab“ (oder „In Haben ab“) bis „Leasing bis“, angefangene Monate voll; in Monaten
 * als Kleinunternehmer ohne Umsatzsteuer (§ 19 UStG). Dieselbe Rechnung wie bei einer Anlage (privateUseForYear).
 */
export function vehicleUseForYear(vehicle: LeasedVehicle, year: number, kleinunternehmer: (month: number) => boolean = () => false) {
  const asset = {
    privateUse: vehiclePrivateUse(vehicle),
    acquisitionDate: vehicle.leaseStart,
    openingDate: vehicle.openingDate,
    disposalDate: vehicle.leaseEnd,
  };
  return privateUseForYear(asset, year, kleinunternehmer)!;
}

export type VehicleYearUse = ReturnType<typeof vehicleUseForYear>;

/** Gebuchte Jahre je Fahrzeug */
export async function vehicleBookedYears(q: Db | Tx = db): Promise<Map<string, number[]>> {
  const rows = await q.select({ vehicleId: schema.leasedVehicleYears.vehicleId, year: schema.leasedVehicleYears.year }).from(schema.leasedVehicleYears);
  const map = new Map<string, number[]>();
  for (const row of rows)
    map.set(
      row.vehicleId,
      [...(map.get(row.vehicleId) ?? []), row.year].sort((a, b) => a - b),
    );
  return map;
}

/** Fahrzeuge mit ihrer Privatnutzung im Jahr und ob sie noch zu buchen ist */
export async function listLeasedVehicles(year: number, q: Db | Tx = db) {
  const vehicles = await q.select().from(schema.leasedVehicles).orderBy(asc(schema.leasedVehicles.leaseStart), asc(schema.leasedVehicles.name));
  const booked = await vehicleBookedYears(q);
  const kleinunternehmer = await kleinunternehmerInYear(year, q);
  return vehicles.map((vehicle) => {
    const privateUseYear = vehicleUseForYear(vehicle, year, kleinunternehmer);
    const bookedYears = booked.get(vehicle.id) ?? [];
    return { ...vehicle, privateUseYear, bookedYears, pending: privateUseYear.withdrawal !== 0 && !bookedYears.includes(year) };
  });
}

/** Wie viele Fahrzeuge im Jahr noch zu buchen sind */
export async function pendingLeasedVehicles(year: number, q: Db | Tx = db): Promise<number> {
  return (await listLeasedVehicles(year, q)).filter((v) => v.pending).length;
}

/** Ein Fahrzeug mit seinen gebuchten Jahren (Entnahme und Umsatzsteuer, wie gebucht) */
export async function getLeasedVehicle(id: string, q: Db | Tx = db) {
  const [vehicle] = await q.select().from(schema.leasedVehicles).where(eq(schema.leasedVehicles.id, id));
  if (!vehicle) return null;
  const years = await q
    .select({ year: schema.leasedVehicleYears.year, privateUse: schema.leasedVehicleYears.privateUse, privateUseVat: schema.leasedVehicleYears.privateUseVat })
    .from(schema.leasedVehicleYears)
    .where(eq(schema.leasedVehicleYears.vehicleId, id))
    .orderBy(asc(schema.leasedVehicleYears.year));
  return { vehicle, years, bookedYears: years.map((y) => y.year), kleinunternehmer: (await loadCompany(q)).kleinunternehmer };
}

/** Was das Formular für ein neues Fahrzeug wissen muss: als Kleinunternehmer gilt die Umsatzsteuer erst ab der Regelbesteuerung */
export async function leasedVehicleDefaults(q: Db | Tx = db): Promise<{ kleinunternehmer: boolean }> {
  return { kleinunternehmer: (await loadCompany(q)).kleinunternehmer };
}

/**
 * Privatnutzung als Entnahme nur im Einzelunternehmen und in der GbR. Die Wahl der Umsatzsteuer wird auch als
 * Kleinunternehmer gespeichert (Entscheidung von Thomas in #3143): Vorsteuer aus den Raten gibt es erst ab der
 * Regelbesteuerung (§ 19 Abs. 1 mit § 15 Abs. 2 Satz 1 Nr. 1 UStG), dann gilt die Wahl nach UStAE 15.23 Abs. 7;
 * Monate als Kleinunternehmer rechnen ohne Umsatzsteuer (vehicleUseForYear).
 */
async function assertPrivateUseAllowed(tx: Tx): Promise<void> {
  const company = await loadCompany(tx);
  if (isKapitalgesellschaft(company.rechtsform)) {
    throw new LeasedVehicleUserError("Privatnutzung als Entnahme gibt es nur im Einzelunternehmen und in der GbR; in GmbH und UG ist sie Arbeitslohn.");
  }
}

export async function createLeasedVehicle(actor: string, input: LeasedVehicleInput): Promise<LeasedVehicle> {
  return withActor(actor, async (tx) => {
    await assertPrivateUseAllowed(tx);
    const [created] = await tx.insert(schema.leasedVehicles).values(input).returning();
    return created!;
  });
}

/**
 * Ändert ein Fahrzeug. Ist schon gebucht, gehen nur Bezeichnung, Notiz und das Ende, dieses nur in ein Jahr nach dem
 * letzten gebuchten (der Trigger haben_reject_booked_vehicle prüft dasselbe).
 */
export async function updateLeasedVehicle(actor: string, id: string, input: LeasedVehicleInput): Promise<LeasedVehicle> {
  return withActor(actor, async (tx) => {
    const [vehicle] = await tx.select().from(schema.leasedVehicles).where(eq(schema.leasedVehicles.id, id)).for("update");
    if (!vehicle) throw new LeasedVehicleUserError("Fahrzeug nicht gefunden.");
    const years = (await vehicleBookedYears(tx)).get(id) ?? [];
    const lastBooked = years.length ? Math.max(...years) : null;
    if (lastBooked === null) await assertPrivateUseAllowed(tx);
    const values = lastBooked === null ? input : bookedValues(vehicle, input, lastBooked);
    const onePercentIn = (year: number) => vehicleUseForYear({ ...vehicle, ...values }, year).withdrawal !== 0;
    await assertNoTripLogPosting(tx, { leasedVehicleId: id }, "die 1-%-Regel gilt", onePercentIn);
    const [updated] = await tx
      .update(schema.leasedVehicles)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(schema.leasedVehicles.id, id))
      .returning();
    return updated!;
  });
}

function bookedValues(vehicle: LeasedVehicle, input: LeasedVehicleInput, lastBooked: number) {
  const fixed = ["listPrice", "drive", "rate", "vat", "leaseStart", "openingDate"] as const;
  if (fixed.some((key) => input[key] !== vehicle[key])) {
    throw new LeasedVehicleUserError(
      "Für das Fahrzeug ist schon gebucht; Listenpreis, Antrieb, Satz, Umsatzsteuer, Beginn und „In Haben ab“ lassen sich nicht mehr ändern.",
    );
  }
  if (input.leaseEnd !== vehicle.leaseEnd) {
    // Kalenderjahr (#2880): Fahrzeuge gibt es nur im Einzelunternehmen und in der GbR; ein abweichendes Wirtschaftsjahr gibt es nur für GmbH und UG (#701)
    const changedYear = Math.min(...[input.leaseEnd, vehicle.leaseEnd].filter((d): d is string => d !== null).map(kalenderjahr));
    if (changedYear <= lastBooked) {
      throw new LeasedVehicleUserError(`Für ${lastBooked} ist die Privatnutzung schon gebucht; das Ende kann nur in einem späteren Jahr liegen.`);
    }
  }
  return { name: input.name, note: input.note, leaseEnd: input.leaseEnd };
}

/** Nur ein Fahrzeug ohne Buchung lässt sich löschen */
export async function deleteLeasedVehicle(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    const [vehicle] = await tx.select().from(schema.leasedVehicles).where(eq(schema.leasedVehicles.id, id)).for("update");
    if (!vehicle) throw new LeasedVehicleUserError("Fahrzeug nicht gefunden.");
    if (((await vehicleBookedYears(tx)).get(id) ?? []).length > 0) {
      throw new LeasedVehicleUserError("Für das Fahrzeug ist schon gebucht; es kann nicht mehr gelöscht werden.");
    }
    await assertNoTripLogPosting(tx, { leasedVehicleId: id }, "du das Fahrzeug löschst");
    await tx.delete(schema.leasedVehicles).where(eq(schema.leasedVehicles.id, id));
  });
}

/** Privatnutzung der Fahrzeuge für die Voranmeldung (Kz 81), je Fahrzeug; liest das Jahr einmal, danach je Monat */
export async function vehiclePrivateUseByMonth(year: number, q: Db | Tx = db) {
  const vehicles = await listLeasedVehicles(year, q);
  return (month: number) =>
    vehicles.flatMap((vehicle) => {
      const index = vehicle.privateUseYear.months.indexOf(month);
      const used = index >= 0 ? vehicle.privateUseYear.byMonth[index]! : null;
      return used && used.vatBase !== 0 ? [{ vehicleId: vehicle.id, name: vehicle.name, base: used.vatBase, tax: used.vat }] : [];
    });
}

/** Privatnutzung der Fahrzeuge in einem Monat (vehiclePrivateUseByMonth) */
export async function vehiclePrivateUseForMonth(year: number, month: number, q: Db | Tx = db) {
  return (await vehiclePrivateUseByMonth(year, q))(month);
}

/** Privatnutzung der Fahrzeuge im Jahr für die EÜR: Entnahme und Umsatzsteuer darauf */
export async function vehicleWithdrawalsForEuer(year: number, q: Db | Tx = db): Promise<{ privateKfz: number; ustEntnahmen: number }> {
  const vehicles = await listLeasedVehicles(year, q);
  return {
    privateKfz: vehicles.reduce((sum, v) => sum + v.privateUseYear.withdrawal, 0),
    ustEntnahmen: vehicles.reduce((sum, v) => sum + v.privateUseYear.vat, 0),
  };
}
