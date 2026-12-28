import { and, eq, ne } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { validTripLogPosting, vehicleUseForYear } from "../buchhaltung/index.ts";
import { TripLogError } from "./error.ts";
import type { Vehicle } from "./vehicles.ts";

/*
 * Je Fahrzeug und Wirtschaftsjahr gilt eine Methode, 1-%-Regel oder Fahrtenbuch (BMF vom 18.11.2009, BStBl I S. 1326, Rn. 8).
 * Die 1-%-Regel rechnet Haben, solange an der Anlage die Privatnutzung steht oder das Leasingfahrzeug angelegt ist; beides
 * zusammen buchte die Entnahme zweimal. Die Gegenrichtung sperren updateAsset und updateLeasedVehicle.
 */

const { assets, leasedVehicles, tripLogPostings, vehicles } = schema;

type Reference = Pick<Vehicle, "assetId" | "leasedVehicleId">;

/** Hält Anlage oder Leasingfahrzeug bis zum Ende der Transaktion fest: Solange ändert niemand dort die Methode */
export async function lockReference(tx: Tx, { assetId, leasedVehicleId }: Reference): Promise<void> {
  if (assetId) await tx.select({ id: assets.id }).from(assets).where(eq(assets.id, assetId)).for("no key update");
  if (leasedVehicleId) await tx.select({ id: leasedVehicles.id }).from(leasedVehicles).where(eq(leasedVehicles.id, leasedVehicleId)).for("no key update");
}

async function assetProblem(q: Db | Tx, assetId: string): Promise<string | null> {
  const [asset] = await q.select({ name: assets.name, privateUse: assets.privateUse }).from(assets).where(eq(assets.id, assetId));
  return asset?.privateUse
    ? `Für „${asset.name}“ rechnet Haben die Privatnutzung nach der 1-%-Regel. Nimm sie an der Anlage heraus. Das geht nur, solange dort noch nichts gebucht ist.`
    : null;
}

async function leasedProblem(q: Db | Tx, leasedVehicleId: string, years: readonly number[]): Promise<string | null> {
  const [leased] = await q.select().from(leasedVehicles).where(eq(leasedVehicles.id, leasedVehicleId));
  const year = leased && years.find((y) => vehicleUseForYear(leased, y).withdrawal !== 0);
  return year
    ? `Für „${leased.name}“ rechnet Haben die Privatnutzung ${year} nach der 1-%-Regel. Lösch das Leasingfahrzeug unter Anlagen, solange dort nichts gebucht ist.`
    : null;
}

/** Warum die Methode nicht passt: Für das verknüpfte Fahrzeug gilt in einem der Jahre die 1-%-Regel; sonst null */
export async function tripLogMethodProblem(q: Db | Tx, { assetId, leasedVehicleId }: Reference, years: readonly number[]): Promise<string | null> {
  if (assetId) return assetProblem(q, assetId);
  return leasedVehicleId ? leasedProblem(q, leasedVehicleId, years) : null;
}

export async function assertTripLogMethod(q: Db | Tx, reference: Reference, years: readonly number[]): Promise<void> {
  const problem = await tripLogMethodProblem(q, reference, years);
  if (problem) throw new TripLogError(problem);
}

/** AfA und Anschaffungskosten einer Anlage zählen nur bei einem Fahrzeug des Fahrtenbuchs */
export async function assertOnlyVehicleOfAsset(q: Db | Tx, vehicleId: string, assetId: string, year: number): Promise<void> {
  const [other] = await q
    .select({ name: vehicles.name })
    .from(vehicles)
    .innerJoin(tripLogPostings, eq(tripLogPostings.vehicleId, vehicles.id))
    .where(and(eq(vehicles.assetId, assetId), ne(vehicles.id, vehicleId), eq(tripLogPostings.year, year), validTripLogPosting()))
    .limit(1);
  if (other) throw new TripLogError(`Mit derselben Anlage ist auch „${other.name}“ verknüpft, und dort ist ${year} schon gebucht.`);
}
