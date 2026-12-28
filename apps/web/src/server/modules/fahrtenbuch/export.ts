import { kalenderjahrZeitraum, tripLogCsv, type TripLogReport, type Zeitraum, zeitraumImDateinamen } from "@haben/core";
import { buildTripLogPdf, companyFilename, namePart } from "@haben/dokumente";
import { and, asc, between, eq, exists, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { tripLog } from "./trips.ts";
import type { Vehicle } from "./vehicles.ts";

/* Fahrtenbuch je Fahrzeug als CSV und PDF (#1092), für den Download und das Jahresarchiv */

const { vehicles, trips } = schema;

async function loadReport(vehicle: Vehicle, zeitraum: Zeitraum, today: string): Promise<TripLogReport> {
  const [{ name }, log] = await Promise.all([loadCompany(), tripLog(vehicle.id, zeitraum)]);
  const { licensePlate, assignment } = vehicle;
  return { firma: name.trim(), vehicle: { name: vehicle.name, licensePlate, assignment }, zeitraum, stand: today, ...log };
}

export type TripLogFile = { format: "csv"; csv: string; filename: string } | { format: "pdf"; pdf: Uint8Array; filename: string };

/** Download von der Seite Fahrtenbuch, das Kennzeichen im Namen der Datei; null: Fahrzeug nicht gefunden */
export async function tripLogFile(vehicleId: string, zeitraum: Zeitraum, format: "csv" | "pdf", today: string): Promise<TripLogFile | null> {
  const [vehicle] = await db.select().from(vehicles).where(eq(vehicles.id, vehicleId));
  if (!vehicle) return null;
  const report = await loadReport(vehicle, zeitraum, today);
  const filename = companyFilename(`Fahrtenbuch-${namePart(vehicle.licensePlate)}-${zeitraumImDateinamen(zeitraum)}`, report.firma, format);
  return format === "csv" ? { format, csv: tripLogCsv(report), filename } : { format, pdf: buildTripLogPdf(report), filename };
}

/** Fahrtenbücher eines Kalenderjahrs für das Jahresarchiv: je Fahrzeug mit Einträgen CSV und PDF aus demselben Stand */
export async function* tripLogsOfYear(year: number, today: string): AsyncGenerator<{ vehicle: Vehicle; csv: string; pdf: () => Uint8Array }> {
  const zeitraum = kalenderjahrZeitraum(year);
  const inYear = db
    .select({ one: sql`1` })
    .from(trips)
    .where(and(eq(trips.vehicleId, vehicles.id), between(trips.startDate, zeitraum.von, zeitraum.bis)));
  const rows = await db.select().from(vehicles).where(exists(inYear)).orderBy(asc(vehicles.name), asc(vehicles.createdAt));
  for (const vehicle of rows) {
    const report = await loadReport(vehicle, zeitraum, today);
    yield { vehicle, csv: tripLogCsv(report), pdf: () => buildTripLogPdf(report) };
  }
}
