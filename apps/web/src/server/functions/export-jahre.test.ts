import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../test-db.ts";

// Die Serverfunktionen ohne Start-Laufzeit: Der Handler wird direkt aufgerufen
vi.mock("@tanstack/react-start", () => {
  const fn = () => {
    const kette = { middleware: () => kette, validator: () => kette, handler: (h: unknown) => h };
    return kette;
  };
  return { createServerFn: fn };
});
vi.mock("../middleware.ts", () => ({ authMiddleware: {}, readMiddleware: {} }));

describe.skipIf(!testDatabaseUrl)("Jahre zur Auswahl beim Jahresarchiv (Postgres, #3803)", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    vi.useFakeTimers({ now: new Date("2026-10-02T10:00:00Z"), toFake: ["Date"] });
    sql = await setupTestDb();
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, versteuerung, kontenrahmen, rechtsform)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'ist', 'SKR03', 'einzelunternehmen')`;
    await sql.begin(async (tx) => {
      // Nur die Zeilen selbst zählen: ohne Trigger, und alles im Änderungsprotokoll gehört zu 2026
      await tx`set local session_replication_role = replica`;
      await tx`update audit_log set at = '2026-10-01T10:00:00Z'`;
      await tx`insert into quotes (status, number, locked_at, issue_date, valid_until, net, tax, gross) values ('final', 'AN-1', now(), '2023-06-15', '2023-07-15', 100, 19, 119)`;
      await tx`insert into assets (name, kind, method, account, acquisition_date, cost, useful_life_months, opening_date, opening_book_value)
        values ('Rechner', 'sonstiges', 'linear', '0410', '2019-03-01', 90000, 12, '2019-03-01', 90000)`;
    });
  }, 60_000);
  afterAll(async () => {
    vi.useRealTimers();
    await sql?.end();
  });

  it("nennt unter Einstellungen › Export jedes Jahr mit Inhalt, DATEV bekommt keine Jahre ohne Buchung dazu", async () => {
    const { getExportArea } = await import("./export.ts");
    const { archivJahre, datevJahre } = await (getExportArea as unknown as () => Promise<Record<string, unknown>>)();
    expect(archivJahre).toEqual([2026, 2025, 2023, 2020, 2019]);
    expect(datevJahre).toEqual([2026, 2025]);
  });

  it("nennt dieselben Jahre auf der Startseite der Steuerberatung", async () => {
    const { getSteuerberatungStart } = await import("./zugang.ts");
    const start = getSteuerberatungStart as unknown as (o: unknown) => Promise<{ years: number[] }>;
    const { years } = await start({ context: { user: { id: "u1", role: "steuerberatung" } } });
    expect(years).toEqual([2026, 2025, 2023, 2020, 2019]);
  });

  it("lädt auch, wenn die einzige Anlage erst im nächsten Jahr beginnt", async () => {
    await sql.begin(async (tx) => {
      // Ohne Trigger: Sonst stünde im Änderungsprotokoll das Jahr, in dem der Test läuft
      await tx`set local session_replication_role = replica`;
      await tx`update assets set acquisition_date = '2027-01-15', opening_date = null, opening_book_value = null`;
    });
    const { getExportArea } = await import("./export.ts");
    const { archivJahre } = await (getExportArea as unknown as () => Promise<Record<string, unknown>>)();
    expect(archivJahre).toEqual([2027, 2026, 2025, 2023]);
  });
});
