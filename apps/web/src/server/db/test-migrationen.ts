import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { testDatabaseUrl } from "../test-db.ts";
import * as schema from "./schema.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));

/** Leere Datenbank dieses Workers, damit der Test den Bestand vor einem Update selbst anlegen kann. */
export async function migrationsDb() {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL fehlt");
  const name = decodeURIComponent(new URL(testDatabaseUrl).pathname.slice(1));
  const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    await admin`drop database if exists ${admin(name)} with (force)`;
    await admin`create database ${admin(name)}`;
  } finally {
    await admin.end();
  }
  return postgres(testDatabaseUrl, { max: 1, onnotice: () => {} });
}

/** Nur das Journal kürzen. Die SQL-Dateien bleiben dieselben, die großen Snapshots braucht der Migrator nicht. */
function vorbereiten(folder: string, tag: string) {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] };
  const index = journal.entries.findIndex((e) => e.tag === tag);
  if (index < 0) throw new Error(`Migration ${tag} fehlt`);
  const entries = journal.entries.slice(0, index);
  mkdirSync(join(folder, "meta"));
  writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
  for (const e of entries) symlinkSync(join(MIGRATIONS, `${e.tag}.sql`), join(folder, `${e.tag}.sql`));
}

/** Spalten, die vorgriff() je Datenbank angelegt hat */
const vorgegriffen = new WeakMap<postgres.Sql, { tabelle: string; spalte: string }[]>();

/**
 * Der Bestand vor einem Update entsteht mit dem aktuellen Code, und der liest jede Spalte seiner Tabellen (etwa
 * loadCompany). Spalten, die erst spätere Migrationen anlegen, kommen deshalb vorübergehend leer dazu und fallen vor
 * dem Update wieder weg, damit die Migrationen sie selbst anlegen.
 */
async function vorgriff(sql: postgres.Sql) {
  const vorhanden = new Set(
    (await sql<{ t: string; c: string }[]>`select table_name as t, column_name as c from information_schema.columns where table_schema = 'public'`).map(
      (r) => `${r.t}.${r.c}`,
    ),
  );
  const tabellen = new Set([...vorhanden].map((k) => k.split(".")[0]));
  const angelegt: { tabelle: string; spalte: string }[] = [];
  for (const wert of Object.values(schema)) {
    if (!is(wert, PgTable)) continue;
    const { name, schema: pgSchema, columns } = getTableConfig(wert);
    if ((pgSchema ?? "public") !== "public" || !tabellen.has(name)) continue;
    for (const spalte of columns) {
      if (vorhanden.has(`${name}.${spalte.name}`)) continue;
      await sql
        .unsafe(`alter table "${name}" add column "${spalte.name}" ${spalte.getSQLType()}`)
        .catch(() => sql.unsafe(`alter table "${name}" add column "${spalte.name}" text`));
      angelegt.push({ tabelle: name, spalte: spalte.name });
    }
  }
  vorgegriffen.set(sql, angelegt);
}

/**
 * Migriert bis vor bisVor oder ganz. Mit vorgriff legt es danach die späteren Spalten vorübergehend an (siehe vorgriff()),
 * der nächste Aufruf nimmt sie vor dem Migrieren wieder weg.
 */
export async function migrieren(sql: postgres.Sql, bisVor?: string, optionen: { vorgriff?: boolean } = {}) {
  for (const { tabelle, spalte } of vorgegriffen.get(sql) ?? []) await sql.unsafe(`alter table "${tabelle}" drop column "${spalte}"`);
  vorgegriffen.delete(sql);
  if (!bisVor) return migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });
  const folder = mkdtempSync(join(tmpdir(), "haben-migrationen-"));
  try {
    vorbereiten(folder, bisVor);
    await migrate(drizzle(sql), { migrationsFolder: folder });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  if (optionen.vorgriff) await vorgriff(sql);
}
