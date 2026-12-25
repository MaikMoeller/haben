import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withDunningSalutation } from "@haben/core";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../test-db.ts";
import { kopiereMigrationen } from "./test-migrationen-kopie.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));

/*
 * Migration mahnung_anrede_in_einleitung (#355): Haben setzte die Anrede fest vor die Einleitung jeder Mahnung. Jetzt steht
 * sie darin; die eigenen Standard-Einleitungen der Mahnstufen bekommen sie, andere Bausteine bleiben. Die Texte danach
 * sind dieselben, die withDunningSalutation beim Einlesen einer älteren Exportdatei ergibt.
 */
describe.skipIf(!testDatabaseUrl)("Migration: Anrede der Mahnung in der Einleitung (Postgres, #355)", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin`drop database if exists ${admin(name)} with (force)`;
    await admin`create database ${admin(name)}`;
    await admin.end();
    const previous = mkdtempSync(join(tmpdir(), "haben-migrationen-"));
    kopiereMigrationen(MIGRATIONS, previous);
    const full = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"));
    const idx = full.entries.findIndex((e: { tag: string }) => e.tag.endsWith("_mahnung_anrede_in_einleitung"));
    writeFileSync(join(previous, "meta", "_journal.json"), JSON.stringify({ ...full, entries: full.entries.slice(0, idx) }));
    sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: previous });
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("stellt die Anrede nur den Standard-Einleitungen der Mahnstufen voran, die noch keine haben", async () => {
    const texte: [name: string, kind: string, text: string, standard: string | null][] = [
      ["Erinnerung", "kopf", "unsere Rechnung ist noch offen.", "mahnstufe_1"],
      ["Eigene Anrede", "kopf", "*Guten\u00A0Tag* {ansprechpartner}, bitte zahlen.", "mahnstufe_2"],
      ["Schluss", "fuss", "Rufen Sie mich gern an.", "mahnstufe_1"],
      ["Rechnung", "kopf", "Ich berechne Ihnen:", "rechnung"],
      ["Ohne Standard", "kopf", "wir mahnen die Rechnung an.", null],
    ];
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test:vorher', true)`;
      for (const [name, kind, text, standard] of texte)
        await tx`insert into text_blocks (name, kind, text, standard_fuer) values (${name}, ${kind}, ${text}, ${standard})`;
    });

    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });

    const danach = Object.fromEntries((await sql`select name, text from text_blocks`).map((r) => [r.name, r.text]));
    expect(danach).toEqual({
      Erinnerung: "Sehr geehrte Damen und Herren,\nunsere Rechnung ist noch offen.",
      "Eigene Anrede": "*Guten\u00A0Tag* {ansprechpartner}, bitte zahlen.",
      Schluss: "Rufen Sie mich gern an.",
      Rechnung: "Ich berechne Ihnen:",
      "Ohne Standard": "wir mahnen die Rechnung an.",
    });
    const urheber = await sql`select distinct actor from audit_log where table_name = 'text_blocks' and actor <> 'test:vorher'`;
    expect(urheber).toEqual([{ actor: "system:migration" }]);
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  }, 120_000);

  // Mit der Anrede (31 Einheiten) genau 2000 UTF-16-Einheiten, und eine zu viel
  it.each([
    ["ohne Anrede", "bitte zahlen.", true],
    ["genau 2000 Einheiten", `${"a".repeat(1967)}😀`, true],
    ["eine Einheit zu lang", `${"b".repeat(1968)}😀`, false],
    ["Umlaut groß", "GRÜSS GOTT, bitte zahlen.", true],
    ["Guten Morgen", "Guten Morgen {ansprechpartner},\nbitte zahlen.", false],
    ["Guten Abend", "Guten\u00A0Abend, bitte zahlen.", false],
    ["Geehrte ohne Sehr", "Geehrte Frau Muster, bitte zahlen.", false],
    ["Werte", "Werte Frau Muster, bitte zahlen.", false],
    ["Servus", "Servus Max, bitte zahlen.", false],
    ["Guten ohne Tageszeit", "guten Gewissens mahnen wir die Rechnung an.", true],
    ["Umlaut", "Grüß Gott, bitte zahlen.", false],
    ["Leerraum und Auszeichnung davor", " \n*\u202FHallo*, bitte zahlen.", false],
    ["geschütztes Leerzeichen", "Sehr\u00A0geehrte Frau Muster, bitte zahlen.", false],
  ])("ergänzt wie der Import älterer Dateien: %s", async (_name, text, ergaenzt) => {
    const datei = readdirSync(MIGRATIONS).find((name) => name.endsWith("_mahnung_anrede_in_einleitung.sql"))!;
    const update = readFileSync(join(MIGRATIONS, datei), "utf8")
      .split("--> statement-breakpoint")
      .find((teil) => teil.trim().startsWith("UPDATE"))!;
    const [zeile] = await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test:vergleich', true)`;
      await tx`update text_blocks set text = ${text} where standard_fuer = 'mahnstufe_1' and kind = 'kopf'`;
      await tx.unsafe(update);
      return tx`select text from text_blocks where standard_fuer = 'mahnstufe_1' and kind = 'kopf'`;
    });
    expect(zeile!.text).toBe(withDunningSalutation(text));
    expect(zeile!.text !== text).toBe(ergaenzt);
  });
});
