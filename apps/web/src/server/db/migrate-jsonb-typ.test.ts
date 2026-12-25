import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { problems, rolledBack, tamper } from "../modules/auswertungen/test-anhaengbar.ts";
import { testDatabaseUrl } from "../test-db.ts";
import { kopiereMigrationen } from "./test-migrationen-kopie.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));

/*
 * Migration „JSON-Typ im Hash“ (#2133, 0358): Einträge von vorher nennen den JSON-Typ von vast_requests.abholung nicht.
 * Die Prüfung vergleicht ihn nur, wenn der maßgebliche Eintrag ihn nennt: kein Fehlalarm auf dem Bestand, und für Zeilen
 * von vor dem Update bleibt der Typ ungeprüft, wie in docs/buchhaltung.md unter „Nicht abgedeckt“. Die Tabelle gab es bis
 * 0451 (#2739); der Test migriert deshalb nur bis davor.
 */
describe.skipIf(!testDatabaseUrl)("Migration: JSON-Typ weggelassener jsonb-Spalten (Postgres)", () => {
  let sql: postgres.Sql;
  const objekt = '{"requestXml": "<A/>", "responseXml": "<B/>", "serverResponseXml": "<C/>"}';
  const vorher: Record<string, string> = {};

  /** Migriert bis vor die Migration, deren Name auf `bisVor` endet */
  async function migrieren(bisVor: string) {
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    const previous = mkdtempSync(join(tmpdir(), "haben-migrationen-"));
    try {
      kopiereMigrationen(MIGRATIONS, previous);
      const full = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"));
      const idx = full.entries.findIndex((e: { tag: string }) => e.tag.endsWith(bisVor));
      expect(idx).toBeGreaterThan(0);
      writeFileSync(join(previous, "meta", "_journal.json"), JSON.stringify({ ...full, entries: full.entries.slice(0, idx) }));
      await migrate(drizzle(sql), { migrationsFolder: previous });
    } finally {
      rmSync(previous, { recursive: true, force: true });
    }
  }

  /** Ein VaSt-Abruf, über die Trigger eingefügt */
  async function abruf(abholung: string | null) {
    return sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test', true)`;
      const [r] = await tx`insert into vast_requests (person, idnr, year, test, ok, code, message, request_xml, response_xml,
          server_response_xml, abholung)
        values ('a', '01234567890', 2026, true, true, 0, 'ok', '<Elster/>', '<Elster/>', '<Server/>', ${abholung}::jsonb)
        returning id`;
      return r!.id as string;
    });
  }

  const tauschen = (id: string, abholung: string | null) =>
    rolledBack(sql, async (tx) => {
      await tamper(tx, () => tx`update vast_requests set abholung = ${abholung}::jsonb where id = ${id}`);
      return (await problems(tx)).filter((p) => p.tabelle === "vast_requests").map((p) => p.befund);
    });

  /** Frische Datenbank bis vor 0358, Abrufe mit Objekt, SQL NULL und JSON null, dann das Update bis vor 0451 */
  beforeAll(async () => {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin`drop database if exists ${admin(name)} with (force)`;
    await admin`create database ${admin(name)}`;
    await admin.end();
    sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    await migrieren("_jsonb_typ_im_hash");
    vorher.objekt = await abruf(objekt);
    vorher.leer = await abruf(null);
    vorher.jsonNull = await abruf("null");
    await migrieren("_einkommensteuer_ausbauen");
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("meldet auf dem Bestand nichts, auch nicht an Einträgen ohne JSON-Typ", async () => {
    const eintraege = await sql`select new_value from audit_log where table_name = 'vast_requests' and action = 'INSERT'`;
    expect(eintraege).toHaveLength(3);
    for (const e of eintraege) expect(e.new_value).not.toHaveProperty("omitted_jsonb_type");
    expect((await rolledBack(sql, problems)).filter((p) => p.tabelle === "vast_requests")).toEqual([]);
  });

  it("lässt den Typ an Zeilen von vor dem Update ungeprüft, prüft aber weiter den Text", async () => {
    expect(await tauschen(vorher.objekt!, JSON.stringify(objekt))).toEqual([]);
    expect(await tauschen(vorher.leer!, "null")).toEqual([]);
    expect(await tauschen(vorher.objekt!, '{"requestXml": "<X/>"}')).toEqual(["Spalte abholung weicht vom Audit-Log ab"]);
  });

  it("prüft den Typ an Zeilen nach dem Update", async () => {
    const id = await abruf(objekt);
    expect(await tauschen(id, JSON.stringify(objekt))).toEqual(["Spalte abholung weicht vom Audit-Log ab"]);
  });
});
