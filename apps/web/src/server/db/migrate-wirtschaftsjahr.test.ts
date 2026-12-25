import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../test-db.ts";
import { kopiereMigrationen } from "./test-migrationen-kopie.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));

/*
 * Migrationen 0490 und 0491 (#2880): Die Spalte company.wirtschaftsjahr_beginn kommt mit 1 dazu, und die Funktionen lesen
 * sie statt das Kalenderjahr fest einzubauen. Der Bestand hier ist vor 0490 gebucht, abgeschlossen und versiegelt: ein
 * abgeschlossenes Jahr 2025 mit Buchungen am 01.01. und 31.12., je eine Anlage mit AfA 2025 und Abgang am 31.12.2025
 * bzw. 01.01.2026. Danach müssen Siegel, bestehende Hash-Kette, Prüfwert des Abschlusses und Sollbestand gleich sein und
 * die Sperren an denselben Tagen greifen.
 */
describe.skipIf(!testDatabaseUrl)("Migrationen 0490 und 0491: Wirtschaftsjahr (Postgres)", () => {
  let sql: postgres.Sql;
  let vorher: {
    siegel: { table_name: string; row_id: string; digest: string }[];
    kette: { seq: number; row_hash: string }[];
    pruefwert: { entries: number; digest: string }[];
  };
  /** Was 0490 und 0491 ins Audit-Log schreiben, gelesen vor den späteren Migrationen */
  let protokoll: { table_name: string; action: string }[];
  const ANLAGE = { ende: "00000000-0000-4000-8000-0000000000a1", anfang: "00000000-0000-4000-8000-0000000000a2" };

  beforeAll(async () => {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin`drop database if exists ${admin(name)} with (force)`;
    await admin`create database ${admin(name)}`;
    await admin.end();
    const full = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"));
    const idx = full.entries.findIndex((e: { tag: string }) => e.tag === "0490_wirtschaftsjahr_beginn");
    const ersteMigrationen = (anzahl: number) => {
      const ordner = mkdtempSync(join(tmpdir(), "haben-migrationen-"));
      kopiereMigrationen(MIGRATIONS, ordner);
      writeFileSync(join(ordner, "meta", "_journal.json"), JSON.stringify({ ...full, entries: full.entries.slice(0, anzahl) }));
      return ordner;
    };
    sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: ersteMigrationen(idx) });
    await bestand();
    vorher = {
      siegel: [
        ...(await sql<{ table_name: string; row_id: string; digest: string }[]>`select table_name, row_id, digest from seals order by table_name, row_id`),
      ],
      kette: [...(await sql<{ seq: number; row_hash: string }[]>`select seq, row_hash from audit_log order by seq`)],
      pruefwert: [...(await sql<{ entries: number; digest: string }[]>`select entries, digest from year_closings where year = 2025`)],
    };
    await migrate(drizzle(sql), { migrationsFolder: ersteMigrationen(idx + 2) });
    protokoll = [...(await sql<typeof protokoll>`select table_name, action from audit_log where seq > ${vorher.kette.at(-1)!.seq} order by seq`)];
    await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });
  }, 180_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function buchung(date: string, konten: [string, string] = ["1200", "8400"], betrag = 11900) {
    return sql.begin(async (tx) => {
      const [e] = await tx<{ id: string }[]>`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values (${date}, ${`Buchung ${date}`}, 'manuell', gen_random_uuid(), 'SKR03') returning id`;
      await tx`insert into journal_lines (entry_id, account, debit, credit)
        values (${e!.id}, ${konten[0]}, ${betrag}, 0), (${e!.id}, ${konten[1]}, 0, ${betrag})`;
      await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
      return e!.id;
    });
  }

  /** Anlage mit gebuchter AfA 2025; der Abgang geht ins Siegel der AfA, wenn er im Jahr 2025 liegt */
  async function anlage(id: string, abgang: string) {
    await sql`insert into assets (id, name, kind, method, account, acquisition_date, cost, useful_life_months, disposal_date)
      values (${id}, 'Laptop', 'edv', 'linear', '0650', '2025-01-05', 150000, 36, ${abgang})`;
    const entry = await sql.begin(async (tx) => {
      const [e] = await tx<{ id: string }[]>`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values ('2025-12-31', 'AfA', 'asset', ${id}, 'SKR03') returning id`;
      await tx`insert into journal_lines (entry_id, account, debit, credit) values (${e!.id}, '4830', 50000, 0), (${e!.id}, '0650', 0, 50000)`;
      await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
      return e!.id;
    });
    await sql`insert into asset_depreciations (asset_id, year, depreciation, entry_id) values (${id}, 2025, 50000, ${entry})`;
  }

  async function bestand() {
    await sql`insert into company (id, name, versteuerung, rechtsform) values (1, 'Testfirma', 'ist', 'gmbh')`;
    for (const date of ["2024-12-31", "2025-01-01", "2025-06-15", "2025-12-31", "2026-01-01"]) await buchung(date);
    await anlage(ANLAGE.ende, "2025-12-31");
    await anlage(ANLAGE.anfang, "2026-01-01");
    await sql`insert into year_closings (year) values (2025)`;
  }

  it("lässt Siegel, Hash-Kette und den Prüfwert des Abschlusses 2025 unverändert und meldet nichts", async () => {
    expect(await sql`select table_name, row_id, digest from seals order by table_name, row_id`).toEqual(vorher.siegel);
    expect(await sql`select seq, row_hash from audit_log where seq <= ${vorher.kette.at(-1)!.seq} order by seq`).toEqual(vorher.kette);
    expect(protokoll).toEqual([
      { table_name: "seal_formats", action: "INSERT" },
      { table_name: "seal_formats", action: "INSERT" },
    ]);
    expect(vorher.pruefwert[0]!.entries).toBe(5);
    expect(await sql`select entries, digest from haben_year_digest(2025)`).toEqual(vorher.pruefwert);
    expect(await sql`select art, tabelle, zeile, befund from haben_integrity_problems()`).toEqual([]);
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { checkTriggerIntegrity } = await import("./trigger-inventory.ts");
    expect(await checkTriggerIntegrity(drizzle(sql))).toEqual({ problems: [], hints: [] });
  });

  it("gibt der bestehenden Firma das Kalenderjahr und sperrt dieselben Tage wie vorher", async () => {
    expect(await sql`select wirtschaftsjahr_beginn from company`).toEqual([{ wirtschaftsjahr_beginn: 1 }]);
    for (const date of ["2025-01-01", "2025-12-31"]) await expect(buchung(date)).rejects.toThrow("Das Jahr 2025 ist abgeschlossen");
    await buchung("2026-01-01");
    await expect(sql`update assets set disposal_date = '2026-01-01' where id = ${ANLAGE.ende}`).rejects.toThrow("Der Abgang geht nur in ein Jahr nach 2025");
    await sql`update assets set disposal_date = '2026-03-31' where id = ${ANLAGE.anfang}`;
    await expect(sql`update company set wirtschaftsjahr_beginn = 10 where id = 1`).rejects.toThrow(
      "Der Beginn des Wirtschaftsjahres lässt sich nur vor der ersten Buchung festlegen.",
    );
  });
});
