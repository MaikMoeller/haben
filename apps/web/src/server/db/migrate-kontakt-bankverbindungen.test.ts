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
 * Migration kontakt_bankverbindungen (#915): Jeder Kontakt mit IBAN hat danach genau diese als bevorzugte Bankverbindung, das
 * Feld iban bleibt, wie es war; Kontakte ohne IBAN bekommen keine neue Version. Entscheidungen am Beleg gelten weiter.
 */
describe.skipIf(!testDatabaseUrl)("Migration: Bankverbindungen am Kontakt aus der IBAN (Postgres)", () => {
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
    const idx = full.entries.findIndex((e: { tag: string }) => e.tag.endsWith("_kontakt_bankverbindungen"));
    writeFileSync(join(previous, "meta", "_journal.json"), JSON.stringify({ ...full, entries: full.entries.slice(0, idx) }));
    sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: previous });
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("macht aus der IBAN die bevorzugte, lässt Kontakte ohne IBAN in Ruhe und behält die Entscheidungen", async () => {
    const vorher = await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test:vorher', true)`;
      const [mit] = await tx`insert into contacts (name, iban) values ('Alpha', 'DE89370400440532013000') returning id`;
      const [ohne] = await tx`insert into contacts (name) values ('Beta') returning id`;
      const [beleg] = await tx`insert into documents (supplier_contact_id, filename, mime_type, sha256, size)
        values (${mit!.id}, 'a.pdf', 'application/pdf', ${"a".repeat(64)}, 1) returning id`;
      await tx`insert into document_iban_decisions (document_id, kontakt_iban, rechnungs_iban, wahl, decided_by)
        values (${beleg!.id}, 'DE89370400440532013000', 'DE02120300000000202051', 'kontakt', 'test-user')`;
      return { mit: mit!.id as string, ohne: ohne!.id as string };
    });

    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });

    const kontakt = async (id: string) => (await sql`select iban, bankverbindungen, version from contacts where id = ${id}`)[0];
    expect(await kontakt(vorher.mit)).toEqual({
      iban: "DE89370400440532013000",
      bankverbindungen: [{ iban: "DE89370400440532013000", bic: "", kontoinhaber: "", bezeichnung: "", bevorzugt: true, aktiv: true }],
      version: 2,
    });
    expect(await kontakt(vorher.ohne)).toEqual({ iban: "", bankverbindungen: [], version: 1 });
    expect(await sql`select wahl, kontakt_iban, rechnungs_iban from document_iban_decisions`).toEqual([
      { wahl: "kontakt", kontakt_iban: "DE89370400440532013000", rechnungs_iban: "DE02120300000000202051" },
    ]);
    const [protokoll] = await sql`select actor from audit_log where table_name = 'contacts' and row_id = ${vorher.mit} and action = 'UPDATE'`;
    expect(protokoll!.actor).toBe("system:migration");
  });
});
