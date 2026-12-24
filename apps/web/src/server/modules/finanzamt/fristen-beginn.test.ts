import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Das Beispiel aus #3662: Buchungen ab 01/2023 übernommen, eigene Voranmeldungen ab 11/2026, eigene Erklärungen ab 2025 */
describe.skipIf(!testDatabaseUrl)("Fristen ab der ersten eigenen Abgabe (#3662, Postgres)", () => {
  let fristen: typeof import("./fristen.ts");
  let umsatzsteuer: typeof import("../umsatzsteuer/index.ts");
  let sql: postgres.Sql;
  const HEUTE = "2026-12-21";

  beforeAll(async () => {
    sql = await setupTestDb();
    fristen = await import("./fristen.ts");
    umsatzsteuer = await import("../umsatzsteuer/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate journal_lines, journal_entries, vat_returns, annual_submissions, vat_frequencies, vat_extensions, company cascade`;
    await sql`insert into company (id, name, bundesland) values (1, 'Testfirma', 'BW')`;
    await sql.begin(async (tx) => {
      const [e] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values ('2023-01-15', 'Übernommen', 'import', gen_random_uuid(), 'SKR03') returning id`;
      await tx`insert into journal_lines (entry_id, account, debit, credit) values (${e!.id}, '1400', 100, 0), (${e!.id}, '8400', 0, 100)`;
      await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
    });
  });

  const beginn = (voranmeldung: string | null, erklaerung: number | null) =>
    sql`update company set erste_voranmeldung = ${voranmeldung}, erste_jahreserklaerung = ${erklaerung}`;
  const gesendet = (year: number, month: number) =>
    sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (${year}, ${month}, 'sent', 0, 0, 0, 0, now())`;
  const ueberfaellig = async (heute = HEUTE) => (await fristen.listFristen(heute)).filter((f) => f.status === "offen" && f.datum < heute).map((f) => f.id);

  it("ohne Angaben sind alle 52 übernommenen Zeiträume überfällig", async () => {
    await gesendet(2026, 11);
    const ids = await ueberfaellig();
    expect(ids).toHaveLength(52);
    expect(ids.filter((id) => id.startsWith("ustva-"))).toHaveLength(46);
  });

  it("mit 11/2026 und 2025 bleiben genau die zwei Erklärungen für 2025, auch für die Übersicht", async () => {
    await gesendet(2026, 11);
    await beginn("2026-11", 2025);
    expect((await ueberfaellig()).sort()).toEqual(["euer-2025", "ust-2025"]);
    expect((await fristen.ueberfaelligeFristen(HEUTE, { year: 2026, month: 11 })).map((f) => f.id).sort()).toEqual(["euer-2025", "ust-2025"]);
    expect(await umsatzsteuer.aeltesterOffenerZeitraum(HEUTE)).toBeNull();
  });

  it("jede Angabe wirkt für sich", async () => {
    await gesendet(2026, 11);
    await beginn("2026-11", null);
    expect((await ueberfaellig()).filter((id) => !id.startsWith("ustva-"))).toHaveLength(6);
    await beginn(null, 2025);
    expect((await ueberfaellig()).filter((id) => id.startsWith("ustva-"))).toHaveLength(46);
  });

  it("nicht abgegeben: /umsatzsteuer öffnet November 2026, nach der Frist ist er überfällig", async () => {
    await beginn("2026-11", 2025);
    expect(await umsatzsteuer.aeltesterOffenerZeitraum(HEUTE)).toEqual({ year: 2026, month: 11 });
    expect(await ueberfaellig("2026-12-10")).not.toContain("ustva-2026-11");
    expect(await ueberfaellig("2026-12-11")).toContain("ustva-2026-11");
  });

  it("vierteljährlich zählt ein Quartal, dessen letzter Monat ab dem Startmonat liegt", async () => {
    await sql`insert into vat_frequencies (year, from_month, frequency) values (2023, 1, 'vierteljaehrlich')`;
    await beginn("2026-09", 2025);
    expect((await ueberfaellig()).filter((id) => id.startsWith("ustva-"))).toEqual(["ustva-2026-Q3"]);
    await beginn("2026-10", 2025);
    expect((await ueberfaellig()).filter((id) => id.startsWith("ustva-"))).toEqual([]);
  });

  it.each([
    ["2027-01", ["svz-2027"]],
    ["2026-11", ["svz-2027"]],
    ["2026-01", ["svz-2026", "svz-2027"]],
    [null, ["svz-2024", "svz-2025", "svz-2026", "svz-2027"]],
  ])("Sondervorauszahlung mit Beginn %s: %j", async (ab, erwartet) => {
    await sql`insert into vat_extensions (year, active) values (2023, true)`;
    await beginn(ab, 2025);
    expect((await fristen.listFristen(HEUTE)).map((f) => f.id).filter((id) => id.startsWith("svz-"))).toEqual(erwartet);
  });

  it("GmbH: Mit der ersten Jahreserklärung zählen alle Erklärungen dieses Jahres", async () => {
    // Die Rechtsform ist ab der ersten Buchung fest
    await leeren(sql)`truncate journal_lines, journal_entries cascade`;
    await sql`update company set rechtsform = 'gmbh'`;
    await beginn("2026-11", 2025);
    expect((await ueberfaellig()).filter((id) => id.endsWith("2025")).sort()).toEqual(["ebilanz-2025", "gewst-2025", "kst-2025", "ust-2025"]);
  });

  it("die Datenbank lehnt ungültige Monate und Jahre ab", async () => {
    await expect(beginn("2026-13", null)).rejects.toThrow(/company_erste_voranmeldung/);
    await expect(beginn(null, 1999)).rejects.toThrow(/company_erste_jahreserklaerung/);
  });
});
