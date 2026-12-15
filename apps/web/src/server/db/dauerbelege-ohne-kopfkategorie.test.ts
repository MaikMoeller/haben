import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../test-db.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));
const migration = readFileSync(join(MIGRATIONS, "0486_dauerbelege_ohne_kopfkategorie.sql"), "utf8").split("--> statement-breakpoint");

/*
 * Kategorie der Vorlage in die Positionen (#355): Eine Position ohne eigene Kategorie buchte bisher auf die der Vorlage.
 * Die Migration schreibt sie hinein, bevor die Spalte entfällt; eine eigene Kategorie (etwa die Entnahme) bleibt.
 */
describe.skipIf(!testDatabaseUrl)("Migration 0486: Kategorie nur noch an der Position (#355, Postgres)", () => {
  let sql: postgres.Sql;
  beforeAll(async () => {
    sql = await setupTestDb();
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });

  it("schreibt die Kategorie der Vorlage in jede Position ohne eigene und entfernt die Spalte", async () => {
    const ohne = [{ taxRate: 1900, net: 4_000, tax: 760 }];
    const gemischt = [
      { key: "k1", taxRate: 1900, net: 3_000, tax: 570, category: null },
      { key: "k2", parentKey: "k1", taxRate: 1900, net: 1_000, tax: 190, category: "privatentnahme" },
      { key: "k3", taxRate: 700, net: 500, tax: 35 },
    ];
    const eigene = [{ taxRate: 1900, net: 2_000, tax: 380, category: "internet", description: "Internet" }];
    await sql.begin(async (tx) => {
      await tx`create temporary table recurring_documents (name text not null, category text not null, amounts jsonb not null) on commit drop`;
      await tx`insert into recurring_documents values
        ('ohne', 'telefon', ${JSON.stringify(ohne)}::jsonb),
        ('gemischt', 'telefon', ${JSON.stringify(gemischt)}::jsonb),
        ('eigene', 'telefon', ${JSON.stringify(eigene)}::jsonb),
        ('leer', 'miete', '[]'::jsonb)`;
      for (const statement of migration) await tx.unsafe(statement);
      const zeilen = Object.fromEntries((await tx`select name, amounts from recurring_documents`).map((r) => [r.name, r.amounts]));
      expect(zeilen).toEqual({
        ohne: [{ taxRate: 1900, net: 4_000, tax: 760, category: "telefon" }],
        // Reihenfolge, Schlüssel und Verweis bleiben; eine Kategorie null zählt als fehlend
        gemischt: [
          { key: "k1", taxRate: 1900, net: 3_000, tax: 570, category: "telefon" },
          { key: "k2", parentKey: "k1", taxRate: 1900, net: 1_000, tax: 190, category: "privatentnahme" },
          { key: "k3", taxRate: 700, net: 500, tax: 35, category: "telefon" },
        ],
        eigene,
        leer: [],
      });
      expect(await tx`select column_name from information_schema.columns where table_name = 'recurring_documents' and column_name = 'category'`).toEqual([]);
    });
  });
});
