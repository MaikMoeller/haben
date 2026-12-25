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
 * Migration 0450 (#912): Kontaktwege. Jede bestehende Adresse wird als Allgemein in alter Reihenfolge übernommen, die
 * Telefonnummer als Arbeit; Kontakte ohne Adresse und Nummer bleiben ohne neue Version.
 */
describe.skipIf(!testDatabaseUrl)("Migration 0450: Kontaktwege aus Adressen und Nummer (Postgres)", () => {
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
    const idx = full.entries.findIndex((e: { tag: string }) => e.tag === "0450_kontakt_kommunikation");
    writeFileSync(join(previous, "meta", "_journal.json"), JSON.stringify({ ...full, entries: full.entries.slice(0, idx) }));
    sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: previous });
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("übernimmt Adressen als Allgemein und die Nummer als Arbeit, Kontakte ohne beides ohne neue Version", async () => {
    const ids = await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test:vorher', true)`;
      const [alpha] = await tx`insert into contacts (name, email, telefon)
        values ('Alpha', 'info@a.example, buchhaltung@a.example ;rechnung@a.example', ' 0941  123 ') returning id`;
      const [beta] = await tx`insert into contacts (name, email, telefon) values ('Beta', '', '0170   1') returning id`;
      const [gamma] = await tx`insert into contacts (name, email, telefon) values ('Gamma', '', '') returning id`;
      return { alpha: alpha!.id as string, beta: beta!.id as string, gamma: gamma!.id as string };
    });

    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });

    const [alpha, beta, gamma] = await Promise.all(
      [ids.alpha, ids.beta, ids.gamma].map(async (id) => {
        const [row] = await sql`select kommunikation, version from contacts where id = ${id}`;
        return row!;
      }),
    );
    expect(alpha!.kommunikation).toEqual([
      { art: "email", zweck: "allgemein", wert: "info@a.example" },
      { art: "email", zweck: "allgemein", wert: "buchhaltung@a.example" },
      { art: "email", zweck: "allgemein", wert: "rechnung@a.example" },
      { art: "telefon", zweck: "arbeit", wert: "0941 123" },
    ]);
    expect(alpha!.version).toBe(2);
    expect(beta!.kommunikation).toEqual([{ art: "telefon", zweck: "arbeit", wert: "0170 1" }]);
    expect(beta!.version).toBe(2);
    expect(gamma!.kommunikation).toEqual([]);
    expect(gamma!.version).toBe(1);
    const versionen = await sql`select contact_id, version from contact_versions where contact_id in (${ids.alpha}, ${ids.beta}, ${ids.gamma})`;
    expect(versionen.filter((v) => v.contact_id === ids.gamma)).toHaveLength(1);
    // Wendet alle Migrationen ab 0450 an; das dauert mit jeder neuen länger als die 5 s ohne Angabe (wie migrate-0339)
  }, 120_000);
});
