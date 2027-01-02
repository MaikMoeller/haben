import { and, asc, eq, exists, isNull, or, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { validTripLogPosting } from "../buchhaltung/index.ts";
import { TripLogError } from "./error.ts";
import { assertTripLogMethod, lockReference } from "./private-use-method.ts";
import { type VehicleInput, vehicleInputSchema } from "./trip-schema.ts";
import { validTrip } from "./valid-trip.ts";

/* Fahrzeuge des Fahrtenbuchs (#1092), privat oder betrieblich */

const { vehicles, trips, assets, leasedVehicles, tripLogPostings } = schema;

export type Vehicle = typeof vehicles.$inferSelect;

/**
 * Holt das Fahrzeug und hält es bis zum Ende der Transaktion fest: Fahrten eines Fahrzeugs entstehen nacheinander, sonst
 * sähe keine von zwei gleichzeitigen die Kilometer der anderen.
 */
export async function lockVehicle(tx: Tx, id: string): Promise<Vehicle> {
  const [vehicle] = await tx.select().from(vehicles).where(eq(vehicles.id, id)).for("update");
  if (!vehicle) throw new TripLogError("Fahrzeug nicht gefunden.");
  return vehicle;
}

/**
 * Hält wie `lockVehicle` alle Fahrzeuge fest, für einen Import über mehrere; der Reihe nach, damit sich zwei nicht verklemmen.
 * Der Import rechnet nur mit den gelieferten: Eines, das erst danach entsteht, ist nicht gesperrt.
 */
export const lockVehicles = (tx: Tx): Promise<Vehicle[]> => tx.select().from(vehicles).orderBy(vehicles.id).for("update");

/** Alle Fahrzeuge nach Namen, archivierte am Ende, mit dem letzten gültigen Kilometerstand */
export async function listVehicles() {
  const last = db
    .selectDistinctOn([trips.vehicleId], { vehicleId: trips.vehicleId, km: trips.endKm, date: trips.endDate })
    .from(trips)
    .where(validTrip())
    .orderBy(trips.vehicleId, sql`${trips.endKm} desc`, sql`${trips.endDate} desc`)
    .as("last");
  const rows = await db
    .select({
      vehicle: vehicles,
      reference: sql<string | null>`coalesce(${assets.name}, ${leasedVehicles.name})`,
      hasTrips: exists(db.select({ one: sql`1` }).from(trips).where(eq(trips.vehicleId, vehicles.id))).mapWith(Boolean),
      lastKm: last.km,
      lastDate: last.date,
    })
    .from(vehicles)
    .leftJoin(assets, eq(assets.id, vehicles.assetId))
    .leftJoin(leasedVehicles, eq(leasedVehicles.id, vehicles.leasedVehicleId))
    .leftJoin(last, eq(last.vehicleId, vehicles.id))
    .orderBy(sql`${vehicles.archivedAt} is not null`, asc(vehicles.name), asc(vehicles.createdAt));
  return rows.map(({ vehicle: v, reference, hasTrips, lastKm, lastDate }) => ({
    id: v.id,
    name: v.name,
    licensePlate: v.licensePlate,
    assignment: v.assignment,
    assetId: v.assetId,
    leasedVehicleId: v.leasedVehicleId,
    archived: v.archivedAt !== null,
    /** Name der Anlage oder des Leasingfahrzeugs */
    reference,
    /** Auch stornierte: Ab der ersten Zeile steht die Zuordnung fest */
    hasTrips,
    last: lastKm === null || lastDate === null ? null : { km: lastKm, date: lastDate },
  }));
}
export type VehicleListEntry = Awaited<ReturnType<typeof listVehicles>>[number];

/** Fahrzeuge aus Anlagenverzeichnis und Leasing zur Auswahl; abgegangene nur, wenn das Fahrtenbuch schon auf sie verweist */
export async function vehicleReferences() {
  const linked = exists(db.select({ one: sql`1` }).from(vehicles).where(eq(vehicles.assetId, assets.id)));
  const [assetRows, leased] = await Promise.all([
    db
      .select({ id: assets.id, name: assets.name })
      .from(assets)
      .where(and(eq(assets.kind, "kfz"), or(isNull(assets.disposalDate), linked)))
      .orderBy(asc(assets.name)),
    db.select({ id: leasedVehicles.id, name: leasedVehicles.name }).from(leasedVehicles).orderBy(asc(leasedVehicles.name)),
  ]);
  return { assets: assetRows, leased };
}

/** Sperrt die Zeile, auf die das Fahrzeug verweist, gegen gleichzeitiges Löschen */
async function checkReference(tx: Tx, { assetId, leasedVehicleId }: VehicleInput): Promise<void> {
  const [asset] = assetId
    ? await tx
        .select({ id: assets.id })
        .from(assets)
        .where(and(eq(assets.id, assetId), eq(assets.kind, "kfz")))
        .for("key share")
    : [];
  if (assetId && !asset) throw new TripLogError("Anlage nicht gefunden.");
  const [leased] = leasedVehicleId
    ? await tx.select({ id: leasedVehicles.id }).from(leasedVehicles).where(eq(leasedVehicles.id, leasedVehicleId)).for("key share")
    : [];
  if (leasedVehicleId && !leased) throw new TripLogError("Leasingfahrzeug nicht gefunden.");
}

/**
 * Ist ein Privatanteil gebucht, lässt sich eine Anlage oder ein Leasingfahrzeug nur noch ergänzen, und nur ohne 1-%-Regel in
 * den gebuchten Jahren: Über die Verknüpfung merkt Haben, dass beides zusammen die Entnahme zweimal buchte.
 */
async function checkNewReference(tx: Tx, vehicle: Vehicle, values: VehicleInput): Promise<void> {
  if (vehicle.assetId === values.assetId && vehicle.leasedVehicleId === values.leasedVehicleId) return;
  const booked = await tx
    .selectDistinct({ year: tripLogPostings.year })
    .from(tripLogPostings)
    .where(and(eq(tripLogPostings.vehicleId, vehicle.id), validTripLogPosting()));
  if (booked.length === 0) return;
  if (vehicle.assetId || vehicle.leasedVehicleId) {
    throw new TripLogError("Für das Fahrzeug ist ein Privatanteil gebucht. Storniere ihn, bevor du Anlage oder Leasingfahrzeug änderst.");
  }
  await lockReference(tx, values);
  await assertTripLogMethod(
    tx,
    values,
    booked.map((b) => b.year),
  );
}

export async function createVehicle(actor: string, input: VehicleInput): Promise<Vehicle> {
  const values = vehicleInputSchema.parse(input);
  return withActor(actor, async (tx) => {
    await checkReference(tx, values);
    const [row] = await tx.insert(vehicles).values(values).returning();
    return row!;
  });
}

export async function updateVehicle(actor: string, id: string, input: VehicleInput): Promise<void> {
  const values = vehicleInputSchema.parse(input);
  await withActor(actor, async (tx) => {
    const vehicle = await lockVehicle(tx, id);
    if (vehicle.assignment !== values.assignment) {
      const [trip] = await tx.select({ id: trips.id }).from(trips).where(eq(trips.vehicleId, id)).limit(1);
      if (trip)
        throw new TripLogError("Ob das Fahrzeug privat oder betrieblich ist, steht ab dem ersten Eintrag fest. Leg nach einem Wechsel ein neues Fahrzeug an.");
    }
    await checkReference(tx, values);
    await checkNewReference(tx, vehicle, values);
    await tx
      .update(vehicles)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(vehicles.id, id));
  });
}

/** Archiviert ein Fahrzeug oder stellt es wieder her; seine Fahrten bleiben in Auswertung und Export */
export async function archiveVehicle(actor: string, id: string, archived: boolean): Promise<void> {
  await withActor(actor, async (tx) => {
    await lockVehicle(tx, id);
    const now = new Date();
    await tx
      .update(vehicles)
      .set({ archivedAt: archived ? now : null, updatedAt: now })
      .where(eq(vehicles.id, id));
  });
}
