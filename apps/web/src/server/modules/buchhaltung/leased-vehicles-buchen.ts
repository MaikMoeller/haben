import { kalenderjahr, privateUsePosting } from "@haben/core";
import { asc } from "drizzle-orm";
import { schema, type Tx } from "../../db/index.ts";
import { type LeasedVehicle, vehicleBookedYears, vehicleUseForYear, type VehicleYearUse } from "./leased-vehicles.ts";
import { type openBooks, post } from "./ledger.ts";

/*
 * Buchen der Privatnutzung gemieteter und geleaster Fahrzeuge (#3085), im selben Lauf wie die AfA (bookDepreciation in
 * assets-buchen.ts): je Monat eine Entnahme zum Monatsende wie bei einem Firmenwagen, dann die versiegelte Zeile des Jahres.
 */

type Books = Awaited<ReturnType<typeof openBooks>>;

/** Was im Jahr zu buchen ist, und Fahrzeuge mit ungebuchten früheren Jahren (für die Meldung) */
export async function vehiclesTodo(tx: Tx, year: number, kleinunternehmer: (month: number) => boolean) {
  const vehicles = await tx.select().from(schema.leasedVehicles).orderBy(asc(schema.leasedVehicles.leaseStart)).for("update");
  const booked = await vehicleBookedYears(tx);
  const missing: string[] = [];
  const todo: { vehicle: LeasedVehicle; use: VehicleYearUse }[] = [];
  for (const vehicle of vehicles) {
    const done = booked.get(vehicle.id) ?? [];
    // Kalenderjahr (#2880): Fahrzeuge gibt es nur im Einzelunternehmen und in der GbR; ein abweichendes Wirtschaftsjahr gibt es nur für GmbH und UG (#701)
    const start = kalenderjahr(vehicle.leaseStart);
    const earlier = Array.from({ length: Math.max(0, year - start) }, (_, i) => start + i).filter(
      (y) => vehicleUseForYear(vehicle, y).withdrawal !== 0 && !done.includes(y),
    );
    if (earlier.length > 0) missing.push(`${vehicle.name} (${earlier.join(", ")})`);
    const use = vehicleUseForYear(vehicle, year, kleinunternehmer);
    if (use.withdrawal !== 0 && !done.includes(year)) todo.push({ vehicle, use });
  }
  return { missing, todo };
}

/** Ein Fahrzeug im Jahr: je Monat Privatentnahmen an Kfz-Nutzung und Umsatzsteuer, dann die Zeile in leased_vehicle_years */
export async function bookVehicleYear(tx: Tx, books: Books, vehicle: LeasedVehicle, use: VehicleYearUse, year: number): Promise<void> {
  // Nacheinander, damit die Monate in ihrer Reihenfolge ins Journal kommen
  const entryIds: string[] = [];
  for (const [index, month] of use.months.entries()) {
    const entryId = await post(tx, books, {
      date: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
      description: `Privatnutzung ${String(month).padStart(2, "0")}/${year} · ${vehicle.name}`,
      sourceType: "fahrzeug",
      sourceId: vehicle.id,
      lines: privateUsePosting(use.byMonth[index]!, books.kontenrahmen),
    });
    entryIds.push(entryId);
  }
  await tx.insert(schema.leasedVehicleYears).values({ vehicleId: vehicle.id, year, privateUse: use.withdrawal, privateUseVat: use.vat, entryId: entryIds[0]! });
}
