import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../test-db.ts";
import { kopiereMigrationen } from "./test-migrationen-kopie.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));
const journal = (folder: string) => JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8"));
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const PDF = Buffer.from("%PDF-1.7\n%%EOF\n");

/*
 * Migrationen 0574 und 0575 (#245, Markenprofile): Logo und Briefpapier gehören zum Profil. Der Bestand bringt beide ins
 * Standardprofil; fehlt das Profil, weil die Gestaltung nie gespeichert wurde, legt die Migration es mit leeren
 * Einstellungen an, die wie bisher als die Vorgaben gelten.
 */
describe.skipIf(!testDatabaseUrl)("Migration 0575: Logo und Briefpapier ins Standardprofil (Postgres)", () => {
  async function bis0573(): Promise<postgres.Sql> {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin`drop database if exists ${admin(name)} with (force)`;
    await admin`create database ${admin(name)}`;
    await admin.end();
    const previous = mkdtempSync(join(tmpdir(), "haben-migrationen-"));
    kopiereMigrationen(MIGRATIONS, previous);
    const full = journal(MIGRATIONS);
    const idx = full.entries.findIndex((e: { idx: number }) => e.idx === 574);
    writeFileSync(join(previous, "meta", "_journal.json"), JSON.stringify({ ...full, entries: full.entries.slice(0, idx) }));
    const sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: previous });
    return sql;
  }

  async function weiter(sql: postgres.Sql) {
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });
  }

  it("legt Logo und Briefpapier ins vorhandene Standardprofil, die Gestaltung bleibt", async () => {
    const sql = await bis0573();
    try {
      await sql`insert into company(id,name) values(1,'Testfirma')`;
      await sql`insert into letterhead_profiles(name,is_default,settings) values ('Standard', true, ${JSON.stringify({ accent: "#AA3355" })}::jsonb)`;
      await sql`insert into company_logo(id, logo, format, sha256) values (1, ${PNG}, 'png', 'a1')`;
      await sql`insert into letterhead_background(id, background, format, sha256) values (1, ${PDF}, 'pdf', 'b2')`;
      await weiter(sql);
      const [profil] =
        await sql`select name, settings, logo, logo_format, logo_sha256, background, background_format, background_sha256 from letterhead_profiles`;
      expect(profil).toMatchObject({
        name: "Standard",
        settings: { accent: "#AA3355" },
        logo_format: "png",
        logo_sha256: "a1",
        background_format: "pdf",
        background_sha256: "b2",
      });
      expect(Buffer.from(profil!.logo)).toEqual(PNG);
      expect(Buffer.from(profil!.background)).toEqual(PDF);
      const tabellen = await sql`select table_name from information_schema.tables where table_name in ('company_logo', 'letterhead_background')`;
      expect(tabellen).toEqual([]);
    } finally {
      await sql.end();
    }
  }, 120_000);

  it("ohne gespeicherte Gestaltung: ein Standardprofil mit leeren Einstellungen für das Logo", async () => {
    const sql = await bis0573();
    try {
      await sql`insert into company(id,name) values(1,'Testfirma')`;
      await sql`insert into company_logo(id, logo, format, sha256) values (1, ${PNG}, 'png', 'a1')`;
      await weiter(sql);
      const profile = await sql`select name, is_default, settings, logo_format, background from letterhead_profiles`;
      expect(profile).toEqual([{ name: "Standard", is_default: true, settings: {}, logo_format: "png", background: null }]);
    } finally {
      await sql.end();
    }
  }, 120_000);

  it("ohne Logo und Briefpapier entsteht kein Profil", async () => {
    const sql = await bis0573();
    try {
      await weiter(sql);
      expect(await sql`select id from letterhead_profiles`).toEqual([]);
    } finally {
      await sql.end();
    }
  }, 120_000);
});
