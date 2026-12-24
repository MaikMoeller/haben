import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/** Im Build liegen auftrag.ts und das Gateway in zwei Kopien; beide müssen denselben laufenden Auftrag sehen */
describe.skipIf(!testDatabaseUrl)("Auftrag über zwei Kopien des Moduls (Postgres)", () => {
  let sql: postgres.Sql;
  let erste: typeof import("./auftrag.ts");
  let zweite: typeof import("./auftrag.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    erste = await import("./auftrag.ts");
    vi.resetModules();
    zweite = await import("./auftrag.ts");
    expect(zweite.starteAuftrag).not.toBe(erste.starteAuftrag);
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const starten = (schluessel: string, arbeit: () => Promise<unknown>) => erste.starteAuftrag({ schluessel, vorgang: "send", actor: "test-user", arbeit });

  async function ende({ auftrag }: { auftrag: string }) {
    await expect.poll(async () => (await erste.auftragStand(auftrag)).status).not.toBe("laeuft");
    return erste.auftragStand(auftrag);
  }

  it("eine zweite Kopie findet den laufenden Auftrag", async () => {
    let gefunden: string | undefined;
    const gestartet = await starten("kopie", async () => {
      gefunden = zweite.laufenderAuftrag();
    });
    await ende(gestartet);
    expect(gefunden).toBe(gestartet.auftrag);
  });

  it("meldet die zweite Kopie einen unklaren Ausgang, endet der Auftrag nicht als Fehler (#3825)", async () => {
    const gestartet = await starten("unklar", async () => {
      const result = { ok: false, code: -1, message: "Keine Antwort.", transferTicket: null };
      throw new zweite.UnklarError({ message: "Ausgang offen.", result, ciphertext: Buffer.from([1]) });
    });
    expect(await ende(gestartet)).toEqual({ status: "unklar", meldung: "Ausgang offen." });
  });

  it("die zweite Kopie lässt einen Auftrag stehen, der in der ersten noch läuft, auch ohne Sperrverbindung (#3825)", async () => {
    let fertig = () => {};
    const arbeit = new Promise<void>((resolve) => {
      fertig = resolve;
    });
    const gestartet = await starten("laeuft", () => arbeit);
    const sperren = sql`select pid from pg_locks where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())`;
    // Neustart der Datenbank: Die Verbindung, die den Auftrag sperrt, endet
    await sql`select pg_terminate_backend(pid) from (${sperren}) gehalten`;
    await expect.poll(async () => (await sql`select count(*)::int as n from (${sperren}) gehalten`)[0]!.n).toBe(0);
    try {
      expect(await zweite.verwaisteAbschliessen()).toBe(0);
      expect(await erste.auftragStand(gestartet.auftrag)).toEqual({ status: "laeuft" });
    } finally {
      fertig();
    }
    expect(await ende(gestartet)).toMatchObject({ status: "fertig" });
  });

  it("die zweite Kopie holt den Abschluss nach, den die erste nicht speichern konnte (#3825)", async () => {
    await sql`create function test_nicht_speichern() returns trigger language plpgsql as $$ begin raise exception 'Datenbank weg'; end $$`;
    await sql`create trigger test_nicht_speichern before update on elster_jobs for each row when (new.status <> 'running') execute function test_nicht_speichern()`;
    const gestartet = await starten("nachholen", async () => ({ ticket: "tt-1" }));
    await expect.poll(() => vi.mocked(console.error).mock.calls.length).toBeGreaterThan(0);
    await sql`drop trigger test_nicht_speichern on elster_jobs`;
    expect(await zweite.verwaisteAbschliessen()).toBe(1);
    expect(await erste.auftragStand(gestartet.auftrag)).toEqual({ status: "fertig", ergebnis: { ticket: "tt-1" } });
  });
});
