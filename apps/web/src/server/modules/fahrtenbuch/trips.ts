import { germanDay, sortTrips, tripConflict, type TripLogEntry, tripLogSummary, tripsInPeriod, type TripSpan, type Zeitraum } from "@haben/core";
import { and, eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { TripLogError } from "./error.ts";
import { spanProblem, storedConflictText, toValues } from "./trip-rules.ts";
import { type TripInput, tripInputSchema } from "./trip-schema.ts";
import { validTrip } from "./valid-trip.ts";
import { lockVehicle } from "./vehicles.ts";

/*
 * Fahrten und Kilometerstände (#1092). Eine Zeile ist mit dem Speichern fest: Sie wird nicht geändert, sondern storniert und
 * neu eingetragen, beide bleiben sichtbar (BFH vom 16.11.2005, VI R 64/04: Änderungen ausgeschlossen oder offengelegt).
 */

const { trips } = schema;

async function checkConflict(tx: Tx, vehicleId: string, added: TripSpan): Promise<void> {
  const entries = await tx
    .select()
    .from(trips)
    .where(and(eq(trips.vehicleId, vehicleId), validTrip()));
  const conflict = tripConflict(entries, added);
  if (conflict) throw new TripLogError(storedConflictText(conflict));
}

export async function createTrip(actor: string, input: TripInput, today: string): Promise<{ id: string }> {
  const values = toValues(tripInputSchema.parse(input));
  const problem = spanProblem(values, today);
  if (problem) throw new TripLogError(problem);
  return withActor(actor, async (tx) => {
    const vehicle = await lockVehicle(tx, values.vehicleId);
    if (vehicle.archivedAt) throw new TripLogError("Das Fahrzeug ist archiviert. Stell es wieder her, um etwas einzutragen.");
    await checkConflict(tx, vehicle.id, values);
    const [row] = await tx.insert(trips).values(values).returning({ id: trips.id });
    return row!;
  });
}

/** Hebt eine Fahrt oder einen Kilometerstand mit einer Gegenzeile auf */
export async function reverseTrip(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    const [found] = await tx.select({ vehicleId: trips.vehicleId, reversesId: trips.reversesId }).from(trips).where(eq(trips.id, id));
    if (!found || found.reversesId) throw new TripLogError("Eintrag nicht gefunden.");
    await lockVehicle(tx, found.vehicleId);
    const [original] = await tx
      .select()
      .from(trips)
      .where(and(eq(trips.id, id), validTrip()));
    if (!original) throw new TripLogError("Der Eintrag ist bereits storniert.");
    const { id: reversesId, createdAt: _createdAt, ...copied } = original;
    await tx.insert(trips).values({ ...copied, reversesId });
  });
}

/** Alle Einträge eines Fahrzeugs nach Kilometerstand, das Storno an der Zeile, die es aufhebt */
async function loadEntries(vehicleId: string, q: Db | Tx): Promise<TripLogEntry[]> {
  const rows = await q.select().from(trips).where(eq(trips.vehicleId, vehicleId));
  const reversedOn = new Map(rows.flatMap((r) => (r.reversesId ? [[r.reversesId, germanDay(r.createdAt)] as const] : [])));
  const entries = rows
    .filter((r) => !r.reversesId)
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      startDate: r.startDate,
      endDate: r.endDate,
      startKm: r.startKm,
      endKm: r.endKm,
      destination: r.destination,
      detour: r.detour,
      purpose: r.purpose,
      partner: r.partner,
      recordedOn: germanDay(r.createdAt),
      reversedOn: reversedOn.get(r.id) ?? null,
    }));
  return sortTrips(entries);
}

/** Liest das Fahrtenbuch eines Fahrzeugs einmal, für beliebig viele Zeiträume: die Einträge daraus, auch stornierte, und die Auswertung */
export async function tripLogReader(vehicleId: string, q: Db | Tx = db) {
  const [entries, { rechtsform }] = await Promise.all([loadEntries(vehicleId, q), loadCompany(q)]);
  const valid = entries.filter((entry) => entry.reversedOn === null);
  return (period: Zeitraum) => ({ entries: tripsInPeriod(entries, period), summary: tripLogSummary(valid, period, rechtsform) });
}

export async function tripLog(vehicleId: string, period: Zeitraum, q: Db | Tx = db) {
  return (await tripLogReader(vehicleId, q))(period);
}
