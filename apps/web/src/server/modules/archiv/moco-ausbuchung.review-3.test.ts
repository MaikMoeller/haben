import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

// TDD-Review #2389, Runden 3 und 4. Die Funktion rechnet ohne Datenbank; moco-abgleich.ts lädt aber db, deshalb wie die Postgres-Tests
let sql: postgres.Sql;
let mocoWriteOffUnclear: typeof import("./moco-abgleich.ts").mocoWriteOffUnclear;

const AUSGEBUCHT = [{ type: "irrecoverableReceivable", date: "2025-05-10", amount: 119_000 }];

// RE-4: 1.190 € vom 10.05.2025, ausgebucht (map.ts: Rest als irrecoverableReceivable zum Rechnungsdatum)
const writtenOff = (updatedAt: unknown, items: { type: string; date: string | null; amount: number }[] = AUSGEBUCHT, date = "2025-05-10") => ({
  source: "moco",
  status: "ausgebucht",
  date,
  gross: 119_000,
  raw: updatedAt === undefined ? {} : { updated_at: updatedAt },
  payment: { status: "balanced", openAmount: 0, paidDate: null, items: items.map((i) => ({ ...i, account: null })) },
});

describe.skipIf(!testDatabaseUrl)("mocoWriteOffUnclear: Grenzfälle der Entscheidung in #2389 (Postgres)", () => {
  beforeAll(async () => {
    sql = await setupTestDb();
    ({ mocoWriteOffUnclear } = await import("./moco-abgleich.ts"));
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("Teilzahlung vor und nach dem Stichtag: offen am Stichtag ist der Rest samt späterer Zahlung", () => {
    const v = writtenOff("2026-03-01T09:00:00Z", [
      { type: "payment", date: "2025-06-01", amount: 100_000 },
      { type: "payment", date: "2026-02-01", amount: 5_000 },
      { type: "irrecoverableReceivable", date: "2025-05-10", amount: 14_000 },
    ]);
    expect(mocoWriteOffUnclear(v as never, "2025-12-31")).toMatchObject({ open: 19_000, paidAfter: 5_000 });
  });

  // Tag von updated_at gegen den Stichtag. MOCO liefert updated_at in UTC („2018-10-17T09:33:46Z“, API-Doku), der Tag zählt in Deutschland
  it.each([
    ["genau am Stichtag: Ausbuchung wie archiviert", "2025-12-31T10:00:00Z", "2025-12-31", false],
    ["Winterzeit: 23:30 UTC am 31.12. ist 00:30 am 01.01., nach dem Stichtag", "2025-12-31T23:30:00Z", "2025-12-31", true],
    ["Winterzeit: 22:59 UTC am 31.12. ist noch der 31.12.", "2025-12-31T22:59:59Z", "2025-12-31", false],
    ["Sommerzeit: 22:00 UTC am 30.06. ist 00:00 am 01.07., nach dem Stichtag", "2025-06-30T22:00:00Z", "2025-06-30", true],
    ["Sommerzeit: 21:59 UTC am 30.06. ist noch der 30.06.", "2025-06-30T21:59:59Z", "2025-06-30", false],
    ["reines Datum am Stichtag bleibt der Stichtag", "2025-12-31", "2025-12-31", false],
    ["reines Datum nach dem Stichtag ist unklar", "2026-01-01", "2025-12-31", true],
    ["Zeitangabe mit Versatz wird richtig gelesen", "2026-01-01T00:30:00+01:00", "2025-12-31", true],
    ["ungültiger Wert: keine Meldung, wie ohne updated_at", "kaputt", "2025-12-31", false],
    ["Zahl: keine Meldung, wie ohne updated_at", 1_767_225_600_000, "2025-12-31", false],
  ] as const)("updated_at %s", (_name, updatedAt, stichtag, unklar) => {
    const ergebnis = mocoWriteOffUnclear(writtenOff(updatedAt) as never, stichtag);
    if (unklar) expect(ergebnis).toMatchObject({ open: 119_000 });
    else expect(ergebnis).toBeNull();
  });

  it("Rechnung nach dem Stichtag: Regel greift nicht", () => {
    const v = writtenOff("2026-03-01T09:00:00Z", [{ type: "irrecoverableReceivable", date: "2026-01-10", amount: 119_000 }], "2026-01-10");
    expect(mocoWriteOffUnclear(v as never, "2025-12-31")).toBeNull();
  });

  it("ohne Rest (vor dem Stichtag voll bezahlt, trotzdem „ignored“): nichts ausgebucht, also nichts unklar", () => {
    const v = writtenOff("2026-03-01T09:00:00Z", [{ type: "payment", date: "2025-06-01", amount: 119_000 }]);
    expect(mocoWriteOffUnclear(v as never, "2025-12-31")).toBeNull();
  });
});
