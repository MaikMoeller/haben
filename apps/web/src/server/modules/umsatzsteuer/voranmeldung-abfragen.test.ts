import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

// Mit einer Abfrage je Rechnung brauchte ein Monat bei 5.000 Rechnungen rund 700 Abfragen und mehrere Sekunden
describe.skipIf(!testDatabaseUrl)("Voranmeldung: gleich viele Abfragen bei mehr Rechnungen (Postgres)", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    // Die Kopien liegen vor ihrer Vorlage: Am Monatsanfang fielen alle in den Vormonat
    vi.useFakeTimers({ now: new Date("2026-11-29T10:00:00Z"), toFake: ["Date"] });
    sql = await setupTestDb({ freshDb: true });
    const { testdatenAnlegen } = await import("../../testdaten/anlegen.ts");
    await testdatenAnlegen();
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await sql?.end();
  });

  it("lädt die Rechnungen des Zeitraums gesammelt, bei Ist und bei Soll", async () => {
    const { db } = await import("../../db/index.ts");
    const { computeVatFigures } = await import("./index.ts");
    const { vervielfachen } = await import("../../testdaten/vervielfachen.ts");
    const [monate] = await sql<{ zahlung: string; rechnung: string }[]>`
      select (select max(booking_date) from bank_transactions where amount > 0)::text as zahlung, (select max(issue_date) from invoices
        where status = 'final' and id not in (select invoice_id from allocations where invoice_id is not null))::text as rechnung`;
    const auswahl = vi.spyOn(db, "select");
    const zaehlen = async (versteuerung: "ist" | "soll") => {
      // Mit Buchungen im Jahr gilt die Versteuerung von damals: Ohne deren Tag nimmt Haben die aus den Firmendaten
      await sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await tx`update journal_entries set created_at = '2000-01-01'`;
        await tx`update company set versteuerung = ${versteuerung}`;
      });
      const [year, month] = (versteuerung === "ist" ? monate!.zahlung : monate!.rechnung).split("-").map(Number) as [number, number];
      auswahl.mockClear();
      const { kz81 } = await computeVatFigures({ year, month }, db);
      return { kz81, abfragen: auswahl.mock.calls.length };
    };
    const wenige = { ist: await zaehlen("ist"), soll: await zaehlen("soll") };
    await vervielfachen(sql, 60);
    for (const versteuerung of ["ist", "soll"] as const) {
      const viele = await zaehlen(versteuerung);
      expect(viele.kz81, versteuerung).toBeGreaterThan(wenige[versteuerung].kz81);
      expect(viele.abfragen, versteuerung).toBeLessThanOrEqual(wenige[versteuerung].abfragen + 10);
    }
  }, 60_000);
});
