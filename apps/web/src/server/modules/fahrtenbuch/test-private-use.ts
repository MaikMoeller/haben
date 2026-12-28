import type postgres from "postgres";
import { afterAll, beforeAll } from "vitest";
import { leeren, setupTestDb } from "../../test-db.ts";
import type { PrivateUsePostingInput } from "./private-use-schema.ts";

/*
 * Aufbau der Tests zum Privatanteil (#1092). Der Kombi kostet 36.000 € netto und läuft sechs Jahre: 6.000 € AfA im Jahr, für die
 * Umsatzsteuer 7.200 € (ein Fünftel). Im ersten Quartal sind 2.000 von 10.000 km privat, im zweiten 2.000 von 4.000. Alle
 * Angaben sind erfunden.
 */

const loadModules = async () => ({
  log: await import("./index.ts"),
  books: await import("../buchhaltung/index.ts"),
  stammdaten: await import("../stammdaten/index.ts"),
  costCenters: await import("../kostenstellen/index.ts"),
  db: await import("../../db/index.ts"),
});

/**
 * Datenbank und Module, erst nach setupTestDb geladen: Die Module lesen die Datenbank beim Import. Auswertungen und Belege stehen
 * in der Schichtung über dem Fahrtenbuch, sie laden die Testdateien selbst.
 */
export const m = {} as Awaited<ReturnType<typeof loadModules>> & { sql: postgres.Sql };
export const actor = "test-user";
export const today = "2027-01-15";

/** Hooks für eine describe-Gruppe; leere Tabellen und die Firma legt `reset` je Test an */
export function privateUseTestbed() {
  beforeAll(async () => {
    m.sql = await setupTestDb();
    Object.assign(m, await loadModules());
  }, 30_000);

  afterAll(async () => {
    await m.sql?.end();
  });
}

export async function reset(versteuerung: "ist" | "soll" = "ist", kontenrahmen: "SKR03" | "SKR04" = "SKR04", rechtsform = "einzelunternehmen") {
  await leeren(m.sql)`truncate cost_centers, trip_log_postings, trips, vehicles, leased_vehicle_years, leased_vehicles, asset_additions,
    asset_depreciations, assets, journal_lines, journal_entries, document_splits, documents, vat_returns, year_closings, kleinunternehmer_changes, gbr_shares, gbr_partners, company,
    seals, audit_log, audit_chain cascade`;
  await m.sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland, rechtsform)
    values (1, 'Testfirma', ${versteuerung}, ${kontenrahmen}, 'BY', ${rechtsform})`;
}

export const kombiAsset = {
  name: "Kombi",
  kind: "kfz" as const,
  method: "linear" as const,
  acquisitionDate: "2026-01-10",
  cost: 3_600_000,
  usefulLifeMonths: 72,
  openingDate: "2026-01-10",
  openingBookValue: 3_600_000,
  disposalDate: null,
  note: "",
  privateUse: null,
};
export const onePercent = { listPrice: 4_500_000, drive: "verbrenner" as const, rate: 100 as const, vat: true };
export const lease = {
  name: "Leasingwagen",
  listPrice: 4_500_000,
  drive: "verbrenner" as const,
  rate: 100 as const,
  vat: true,
  leaseStart: "2026-07-01",
  openingDate: null,
  leaseEnd: null,
  note: "",
};

type Links = { assetId?: string | null; leasedVehicleId?: string | null };
/** Fahrzeug mit zwei Quartalen im Fahrtenbuch */
export async function vehicle(name = "Kombi", { assetId = null, leasedVehicleId = null }: Links = {}) {
  const values = { name, licensePlate: "XX-HB 123", assignment: "betrieblich" as const, assetId, leasedVehicleId };
  const { id } = await m.log.createVehicle(actor, values);
  const trip = (kind: "betrieblich" | "privat", startKm: number, endKm: number, day: string) =>
    m.log.createTrip(
      actor,
      {
        vehicleId: id,
        startDate: day,
        endDate: day,
        startKm,
        endKm,
        ...(kind === "privat" ? { kind } : { kind, destination: "Musterstadt", detour: "", purpose: "Workshop", partner: "Kunde A" }),
      },
      today,
    );
  await trip("betrieblich", 0, 8_000, "2026-02-10");
  await trip("privat", 8_000, 10_000, "2026-03-20");
  await trip("betrieblich", 10_000, 12_000, "2026-04-10");
  await trip("privat", 12_000, 14_000, "2026-06-20");
  return { id, values };
}

/** Storniert die Privatfahrt im März und trägt sie zur Hälfte als betriebliche ein: 1.000 statt 2.000 km privat */
export async function changeMarchTrip(vehicleId: string) {
  const [march] = await m.sql`select id from trips where vehicle_id = ${vehicleId} and start_km = 8000`;
  await m.log.reverseTrip(actor, march!.id as string);
  const day = { vehicleId, startDate: "2026-03-20", endDate: "2026-03-20" };
  const business = { kind: "betrieblich" as const, destination: "Musterstadt", detour: "", purpose: "Workshop", partner: "Kunde A" };
  await m.log.createTrip(actor, { ...day, ...business, startKm: 8_000, endKm: 9_000 }, today);
  await m.log.createTrip(actor, { ...day, kind: "privat", startKm: 9_000, endKm: 10_000 }, today);
}

export const noCosts = { runningWithVat: 0, runningWithoutVat: 0, leasingWithVat: 0, leasingWithoutVat: 0 };
/** Erstes Quartal mit 4.000 € Kosten mit und 1.000 € ohne Vorsteuer */
export const quarter = (vehicleId: string, more: Partial<PrivateUsePostingInput> = {}): PrivateUsePostingInput => ({
  vehicleId,
  year: 2026,
  month: 41,
  costs: { ...noCosts, runningWithVat: 400_000, runningWithoutVat: 100_000 },
  costShare: 10_000,
  inputVat: true,
  note: "Summen aus der Kontenliste",
  ...more,
});
export const book = (input: PrivateUsePostingInput) => m.log.bookPrivateUse(actor, input, today);

export const balances = async () =>
  Object.fromEntries(
    (
      await m.sql`select l.account, sum(l.debit - l.credit)::bigint as saldo from journal_lines l
        join journal_entries e on e.id = l.entry_id where e.source_type = 'fahrtenbuch' group by l.account having sum(l.debit - l.credit) <> 0`
    ).map((r) => [r.account as string, Number(r.saldo)]),
  );
