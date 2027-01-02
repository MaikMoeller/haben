import { type TripKind, type TripSpan, tripConflictFinder } from "@haben/core";
import { type ColumnMapping, type CsvTable, type PlannedRow, planRows, type RowCandidate, TRIP_FIELDS, tripCandidates, type TripRow } from "@haben/import";
import { and, inArray } from "drizzle-orm";
import { groupBy } from "../../../lib/group-by.ts";
import { type Db, schema, type Tx } from "../../db/index.ts";
import { conflictText, entryText, spanProblem, storedConflictText, toValues, type TripValues } from "./trip-rules.ts";
import { tripInputSchema } from "./trip-schema.ts";
import { validTrip } from "./valid-trip.ts";
import type { Vehicle } from "./vehicles.ts";

/*
 * CSV-Import von Fahrten (#4635, docs/csv-import-fahrten.md) mit denselben Regeln wie das Eintragen von Hand. Eine Fahrt, die
 * schon im Fahrtenbuch steht, ist eine Dublette; alles, was ihm widerspricht, ein Fehler. Vorhandene Einträge bleiben, wie
 * sie sind.
 */

const { trips, vehicles } = schema;

type StoredTrip = TripSpan & { kind: TripKind; vehicleId: string };
type Planned = PlannedRow<TripValues>;
type NewRow = Extract<Planned, { status: "neu" }>;

export interface TripImportPlan {
  rows: Planned[];
  /** Sperrt den ganzen Import */
  problem: string | null;
  /** Auswahl des Fahrzeugs für die ganze Datei; null, wenn die Datei Kennzeichen nennt */
  vehicle: { options: { id: string; label: string }[]; selected: string | null } | null;
}

/** „XX-HB 123“, „xx hb 123“ und „XXHB123“ sind dasselbe Kennzeichen */
const plateKey = (plate: string): string => plate.toUpperCase().replace(/[\s\p{Pd}]/gu, "");

/** Fahrzeuge je Kennzeichen, aktive zuerst. Nach einem Wechsel zwischen privat und betrieblich gibt es eines zweimal. */
const vehiclesByPlate = (all: readonly Vehicle[]): Map<string, Vehicle[]> =>
  groupBy(
    all.toSorted((a, b) => Number(a.archivedAt !== null) - Number(b.archivedAt !== null)),
    (vehicle) => plateKey(vehicle.licensePlate),
  );

/** Fahrzeuge mit dem Kennzeichen einer Zeile, vorn das für die Fahrt, oder warum keines feststeht */
function vehiclesForPlate(byPlate: Map<string, Vehicle[]>, plate: string): Vehicle[] | string {
  if (!plate) return "Kennzeichen fehlt";
  const found = byPlate.get(plateKey(plate));
  if (!found) return `Kennzeichen: Ein Fahrzeug mit „${plate}“ gibt es nicht; leg es zuerst im Fahrtenbuch an`;
  if (found.filter((vehicle) => !vehicle.archivedAt).length < 2) return found;
  return `Kennzeichen: „${plate}“ haben mehrere Fahrzeuge; übernimm die Spalte nicht und wähle das Fahrzeug für die ganze Datei`;
}

const LABELS: Record<string, string> = { ...Object.fromEntries(TRIP_FIELDS.map(({ key, label }) => [key, label])), date: "Beginn", km: "Kilometerstand" };

const tripKey = (vehicleId: string, { startDate, endDate, startKm, endKm }: TripSpan, kind?: TripKind) =>
  [vehicleId, startDate, endDate, startKm, endKm, kind].join(" ");

/** Merkmale einer Fahrt bei jedem Fahrzeug mit ihrem Kennzeichen; die Meldung nennt das Fahrzeug, bei dem sie steht */
const keysFor = (found: readonly Vehicle[], trip: TripSpan & { kind: TripKind }) =>
  found.map((vehicle) => ({
    label: "Fahrzeug",
    value: vehicle.archivedAt ? `${vehicle.name}, archiviert` : vehicle.name,
    identity: tripKey(vehicle.id, trip, trip.kind),
  }));

/** Prüft eine Zeile wie das Formular, ohne Blick auf andere Einträge */
function validated(row: RowCandidate<TripRow>, found: Vehicle[] | string, today: string): RowCandidate<TripValues> {
  const failed = (...errors: string[]) => ({ ...row, value: null, errors: [...row.errors, ...errors] });
  if (!row.value) return failed();
  if (typeof found === "string") return failed(found);
  const vehicleId = found[0]!.id;
  const { kind, startDate, startKm } = row.value;
  const input = tripInputSchema.safeParse(kind === "stand" ? { kind, vehicleId, date: startDate, km: startKm } : { ...row.value, vehicleId });
  if (!input.success) return failed(...input.error.issues.map((issue) => `${LABELS[String(issue.path[0])]}: ${issue.message}`));
  const value = toValues(input.data);
  const problem = spanProblem(value, today);
  return problem ? failed(problem) : { ...row, value, keys: keysFor(found, value) };
}

const failedRow = ({ line, title }: Planned, message: string): Planned => ({ line, title, status: "fehler", value: null, message });
const isNew = (row: Planned): row is NewRow => row.status === "neu";

/** Ersetzt neue Zeilen, zu denen `problemOf` etwas findet, durch einen Fehler */
const rejecting = (rows: readonly Planned[], problemOf: (row: NewRow) => string | null): Planned[] =>
  rows.map((row) => {
    const problem = isNew(row) ? problemOf(row) : null;
    return problem ? failedRow(row, problem) : row;
  });

/** Widersprüche zum Bestand: dieselbe Fahrt mit anderer Art, ein archiviertes Fahrzeug, Kilometer oder Tage, die nicht passen */
function againstStored(stored: readonly StoredTrip[], all: readonly Vehicle[], byPlate: Map<string, Vehicle[]>): (row: NewRow) => string | null {
  const vehicleById = new Map(all.map((vehicle) => [vehicle.id, vehicle]));
  const sameTrip = new Map(stored.map((entry) => [tripKey(entry.vehicleId, entry), entry]));
  const finders = new Map([...groupBy(stored, (entry) => entry.vehicleId)].map(([id, entries]) => [id, tripConflictFinder(entries)]));
  return ({ value }) => {
    const vehicle = vehicleById.get(value.vehicleId)!;
    for (const other of byPlate.get(plateKey(vehicle.licensePlate))!) {
      const entry = sameTrip.get(tripKey(other.id, value));
      if (entry) return `Die Fahrt steht schon als ${entryText(entry)} bei „${other.name}“. Stimmt die Art dort nicht, storniere den Eintrag zuerst.`;
    }
    if (vehicle.archivedAt) return `„${vehicle.name}“ ist archiviert. Stell das Fahrzeug wieder her, um etwas einzutragen.`;
    const conflict = finders.get(vehicle.id)?.(value);
    return conflict ? storedConflictText(conflict) : null;
  };
}

/** Widersprüche zwischen Zeilen der Datei: Welche stimmt, weiß Haben nicht, deshalb übernimmt es keine von beiden */
function amongRows(rows: readonly Planned[]): (row: NewRow) => string | null {
  const fresh = rows.filter(isNew);
  const lineOf = new Map<TripSpan, number>(fresh.map(({ value, line }) => [value, line]));
  const byVehicle = groupBy(fresh, ({ value }) => value.vehicleId);
  const finders = new Map([...byVehicle].map(([id, own]) => [id, tripConflictFinder<TripSpan>(own.map(({ value }) => value))]));
  return ({ value }) => {
    const conflict = finders.get(value.vehicleId)!(value);
    return conflict && conflictText(conflict.reason, `Zeile ${lineOf.get(conflict.entry)}`, "Berichtige eine der beiden Zeilen.");
  };
}

const storedTrips = (q: Db | Tx, vehicleIds: string[]): Promise<StoredTrip[]> =>
  q
    .select({
      vehicleId: trips.vehicleId,
      kind: trips.kind,
      startDate: trips.startDate,
      endDate: trips.endDate,
      startKm: trips.startKm,
      endKm: trips.endKm,
    })
    .from(trips)
    .where(and(inArray(trips.vehicleId, vehicleIds), validTrip()));

/** Das Fahrzeug für die ganze Datei; ohne Wahl nur, wenn es bloß eines gibt */
function vehicleChoice(all: readonly Vehicle[], vehicleId: string | null) {
  const active = all.filter((vehicle) => !vehicle.archivedAt);
  const chosen = vehicleId ? active.find((vehicle) => vehicle.id === vehicleId) : active.length === 1 ? active[0] : undefined;
  const options = active.map(({ id, name, licensePlate }) => ({ id, label: `${name} (${licensePlate})` }));
  return { chosen, choice: { options, selected: chosen?.id ?? null } };
}

/** `vehicleId` gilt nur, wenn keine Spalte als Kennzeichen zugeordnet ist; `locked` sind beim Übernehmen die Fahrzeuge aus `lockVehicles` */
export async function planTripImport(
  q: Db | Tx,
  table: CsvTable,
  mapping: ColumnMapping,
  { vehicleId, today, locked }: { vehicleId: string | null; today: string; locked?: readonly Vehicle[] | undefined },
): Promise<TripImportPlan> {
  const all = (locked ?? (await q.select().from(vehicles))).toSorted((a, b) => a.name.localeCompare(b.name, "de") || +a.createdAt - +b.createdAt);
  const byPlate = vehiclesByPlate(all);
  const withPlates = (mapping.licensePlate ?? null) !== null;
  const { chosen, choice } = vehicleChoice(all, vehicleId);
  if (!withPlates && !chosen) {
    const problem = choice.options.length > 0 ? "Wähle unter „Spalten zuordnen“ das Fahrzeug für die Fahrten." : "Leg zuerst im Fahrtenbuch ein Fahrzeug an.";
    return { rows: [], problem, vehicle: choice };
  }
  const sameAsChosen = chosen && [chosen, ...byPlate.get(plateKey(chosen.licensePlate))!.filter((vehicle) => vehicle !== chosen)];
  const candidates = tripCandidates(table, mapping).map((row) =>
    validated(row, withPlates || !sameAsChosen ? vehiclesForPlate(byPlate, row.value?.licensePlate ?? "") : sameAsChosen, today),
  );
  const stored = await storedTrips(
    q,
    all.map(({ id }) => id),
  );
  const stock = stored.flatMap((entry) => ({ label: "Fahrzeug", value: "", identity: tripKey(entry.vehicleId, entry, entry.kind) }));
  const fitting = rejecting(planRows(candidates, stock), againstStored(stored, all, byPlate));
  return { rows: rejecting(fitting, amongRows(fitting)), problem: null, vehicle: withPlates ? null : choice };
}

/** Eine Zeile hat bis zu 11 Werte, Postgres nimmt höchstens 65.535 je Anweisung */
const ROWS_PER_INSERT = 1_000;

/** Legt geprüfte Zeilen aus `planTripImport` an; die Fahrzeuge sind seit dem Plan gesperrt (`lockVehicles`) */
export async function insertImportedTrips(tx: Tx, values: readonly TripValues[]): Promise<number> {
  const batches = Array.from({ length: Math.ceil(values.length / ROWS_PER_INSERT) }, (_, i) => values.slice(i * ROWS_PER_INSERT, (i + 1) * ROWS_PER_INSERT));
  for (const batch of batches) await tx.insert(trips).values(batch);
  return values.length;
}
