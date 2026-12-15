import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { frischeDatenbank } from "./frische-datenbank.ts";
import { nachweis, pruefeProtokoll, pruefeStand } from "./migrationswege.ts";
import soll from "./trigger-inventory.json";
import { setupTestDb, testDatabaseUrl } from "../test-db.ts";

const MIGRATIONEN = fileURLToPath(new URL("../../../drizzle", import.meta.url));

describe.skipIf(!testDatabaseUrl)("Stand nach einer Migration (Postgres)", () => {
  let sql: postgres.Sql;
  beforeAll(async () => {
    sql = await setupTestDb();
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });

  it("prüft die angewendeten Schritte und den Sollbestand getrennt", async () => {
    await pruefeStand(sql, MIGRATIONEN, soll);
    await expect(pruefeStand(sql, MIGRATIONEN, { ...soll, triggers: [] })).rejects.toThrow("trigger-inventory.json");
    await expect(
      sql.begin(async (tx) => {
        await tx`delete from drizzle.__drizzle_migrations where id = (select min(id) from drizzle.__drizzle_migrations)`;
        await pruefeProtokoll(tx, MIGRATIONEN);
        throw new Error("Fehlender Schritt blieb unbemerkt");
      }),
    ).rejects.toThrow("Migration 0000 fehlt");
  });

  it("erkennt eine optionale Spalte, die trotz vollständigem Migrationsprotokoll fehlt", async () => {
    await sql`alter table app_versions rename column note to alte_notiz`;
    try {
      await expect(pruefeStand(sql, MIGRATIONEN, soll)).rejects.toThrow("public.app_versions.note fehlt");
    } finally {
      await sql`alter table app_versions rename column alte_notiz to note`;
    }
  });

  it("entfernt die eigene Datenbank auch nach einem Fehler und lässt den Einstieg stehen", async () => {
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    let name = "";
    try {
      await expect(
        frischeDatenbank(async (client) => {
          name = (await client`select current_database() as name`)[0]!.name;
          throw new Error("Abbruch");
        }),
      ).rejects.toThrow("Abbruch");
      expect(name).toMatch(/^haben_migration_/);
      expect(await admin`select 1 from pg_database where datname = ${name}`).toEqual([]);
    } finally {
      await admin.end();
    }
  });

  // Kleine Tabellen in einer leeren Datenbank: Bei einer richtigen Installation verhindern die Sperren solche Updates.
  async function testtabellen(client: postgres.Sql) {
    await client`create temporary table seals as select 1 as id, 'invoices' as table_name, '1' as row_id, 1 as format, 'alt' as digest,
        timestamptz '2026-03-01 10:00:00.123456+00' as created_at`;
    await client`create temporary table audit_log as select 1 as seq, 'anfang' as row_hash, 'invoices' as table_name, 'INSERT' as action, '{}'::jsonb as new_value`;
    await client`create temporary table seal_formats (format integer)`;
  }

  it("erkennt gerundete Siegelzeiten trotz unverändertem Digest", async () => {
    await frischeDatenbank(async (client) => {
      await testtabellen(client);
      const pruefen = await nachweis(client, []);
      await pruefen();
      await client`alter table seals alter column created_at type timestamptz(3)`;
      await expect(pruefen()).rejects.toThrow("Siegel");
    });
  });

  it("unterscheidet geänderte Siegel, geänderte Hashes und zusätzliche Audit-Einträge", async () => {
    await frischeDatenbank(async (client) => {
      await testtabellen(client);
      const pruefen = await nachweis(client, []);
      await pruefen();
      await client`update seals set digest = 'neu'`;
      await expect(pruefen()).rejects.toThrow("Siegel");
      await client`update seals set digest = 'alt'`;
      await client`update audit_log set row_hash = 'neu'`;
      await expect(pruefen()).rejects.toThrow("Audit-Kette");
      await client`update audit_log set row_hash = 'anfang'`;
      await client`insert into audit_log values (2, 'neu', 'company', 'UPDATE', '{}')`;
      await expect(pruefen()).rejects.toThrow("Migrationsnachweis");

      const neuesFormat = await nachweis(client, ['{"format": 2}']);
      await client`insert into seal_formats values (2)`;
      await client`insert into audit_log values (3, 'format', 'seal_formats', 'INSERT', '{"format":1}')`;
      await expect(neuesFormat()).rejects.toThrow("Migrationsnachweis");
      await client`update audit_log set new_value = '{"format":2}' where seq = 3`;
      await neuesFormat();
    });
  });
});
