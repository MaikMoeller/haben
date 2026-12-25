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
 * Migration 0444 (#2433): Lieferschein-Entwürfe aus der Zeit vor der eigenen Lieferanschrift (0443) bekommen die der
 * Auftragsbestätigung, wie sie beim Festschreiben bisher galt; ohne Lieferanschrift an der Bestätigung bleibt es bei null.
 */
describe.skipIf(!testDatabaseUrl)("Migration 0444: Lieferanschrift bestehender Lieferschein-Entwürfe (Postgres)", () => {
  let sql: postgres.Sql;
  let migrateAll: () => Promise<void>;

  beforeAll(async () => {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin`drop database if exists ${admin(name)} with (force)`;
    await admin`create database ${admin(name)}`;
    await admin.end();
    const previous = mkdtempSync(join(tmpdir(), "haben-migrationen-"));
    kopiereMigrationen(MIGRATIONS, previous);
    const full = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"));
    const idx = full.entries.findIndex((e: { tag: string }) => e.tag === "0444_lieferscheine_lieferanschrift");
    writeFileSync(join(previous, "meta", "_journal.json"), JSON.stringify({ ...full, entries: full.entries.slice(0, idx) }));
    sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: previous });
    migrateAll = () => migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
  });

  // Der Test wendet nach den Zeilen die gesamte Kette ab 0444 an; unter Last dauert das länger als die 5 s von Vitest
  it("trägt die Lieferanschrift der Bestätigung nach, ohne eine solche bleibt null", async () => {
    const lager = { name: "Lager Süd", strasse: "Lagerweg 7", plz: "80331", ort: "München", land: "DE" };
    const entwuerfe = await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test:vorher', true)`;
      const [mit] = await tx`insert into order_confirmations (number, number_year, number_counter, issue_date, document, pdf)
        values ('AB-2026-001', 2026, 1, '2026-10-01', ${JSON.stringify({ deliveryAddress: lager })}::jsonb, ${Buffer.from("%PDF")}) returning id`;
      const [ohne] = await tx`insert into order_confirmations (number, number_year, number_counter, issue_date, document, pdf)
        values ('AB-2026-002', 2026, 2, '2026-10-01', '{}', ${Buffer.from("%PDF")}) returning id`;
      const [a] = await tx`insert into delivery_note_drafts (order_confirmation_id, issue_date, delivery_date, lines)
        values (${mit!.id}, '2026-10-05', '2026-10-05', '[]') returning id`;
      const [b] = await tx`insert into delivery_note_drafts (order_confirmation_id, issue_date, delivery_date, lines)
        values (${ohne!.id}, '2026-10-05', '2026-10-05', '[]') returning id`;
      return { mit: a!.id as string, ohne: b!.id as string };
    });
    await migrateAll();
    const rows = await sql`select id, delivery_address from delivery_note_drafts`;
    expect(Object.fromEntries(rows.map((r) => [r.id, r.delivery_address]))).toEqual({ [entwuerfe.mit]: lager, [entwuerfe.ohne]: null });
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  }, 60_000);
});
