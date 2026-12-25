import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../test-db.ts";
import { kopiereMigrationen } from "./test-migrationen-kopie.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));

/*
 * Einkommensteuer ausgebaut (#2739, 0451 und 0452): Eine Installation mit Angaben zur Einkommensteuer, Belegen von
 * ELSTER, Berechtigungen und einem Vermerk der Einkommensteuer wird migriert. Danach fehlen die Tabellen, die Prüfung der
 * Integrität meldet nichts, das Audit-Log mit seiner Kette bleibt, und die Zeilen der ESt in annual_submissions bleiben.
 */
describe.skipIf(!testDatabaseUrl)("Migration: Einkommensteuer ausgebaut (Postgres)", () => {
  let sql: postgres.Sql;
  let auditVorher: postgres.Row[];

  async function migrieren(migrationsFolder: string) {
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder });
  }

  /** Frische Datenbank bis vor 0451, der Bestand über die Trigger, dann das Update */
  beforeAll(async () => {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin`drop database if exists ${admin(name)} with (force)`;
    await admin`create database ${admin(name)}`;
    await admin.end();
    sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    const previous = mkdtempSync(join(tmpdir(), "haben-migrationen-"));
    try {
      kopiereMigrationen(MIGRATIONS, previous);
      const full = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"));
      const idx = full.entries.findIndex((e: { tag: string }) => e.tag.endsWith("_einkommensteuer_ausbauen"));
      expect(idx).toBeGreaterThan(0);
      writeFileSync(join(previous, "meta", "_journal.json"), JSON.stringify({ ...full, entries: full.entries.slice(0, idx) }));
      await migrieren(previous);
    } finally {
      rmSync(previous, { recursive: true, force: true });
    }
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test', true)`;
      const taxpayer = {
        a: { idnr: "86095742719", anrede: "Herrn", vorname: "Max", name: "Muster", geburtsdatum: "1985-04-12", religion: "02", beruf: "Entwickler" },
        b: { idnr: "65929970489", anrede: "Frau", vorname: "Erika", name: "Muster", geburtsdatum: "1986-05-13", religion: "03", beruf: "" },
        veranlagung: "zusammen",
        verheiratetSeit: "2015-06-20",
        keineVorauszahlungen: true,
      };
      await tx`insert into company (id, name, einkunftsart, taxpayer) values (1, 'Testfirma', 'selbstaendig', ${JSON.stringify(taxpayer)}::jsonb)`;
      await tx`insert into income_tax_inputs (year, data) values (2025, ${JSON.stringify({ vorsorge: { a: { pkv: 500_000 } } })}::jsonb)`;
      const [abruf] = await tx`insert into vast_requests (person, idnr, year, test, ok, code, message, request_xml, response_xml,
          server_response_xml, abholung)
        values ('a', '86095742719', 2025, true, true, 0, 'ok', '<Elster/>', '<Elster/>', '<Server/>', ${JSON.stringify({ requestXml: "<A/>" })}::jsonb)
        returning id`;
      await tx`insert into vast_belege (beleg_id, person, idnr, year, belegart, schemaversion, hashwert, xml, test, request_id)
        values ('B-1', 'a', '86095742719', 2025, 'LStB', '1', 'abc', '<Beleg/>', true, ${abruf!.id})`;
      await tx`insert into brm_requests (art, test, ok, code, message, request_xml, response_xml, server_response_xml)
        values ('liste', true, true, 0, 'ok', '<Elster/>', '<Elster/>', '<Server/>')`;
      await tx`insert into annual_submissions (form, year, kind, ok, code, message, transfer_ticket, filed_on, figures, request_xml,
          response_xml, server_response_xml)
        values ('est', 2024, 'vermerk', true, 0, 'Außerhalb von Haben abgegeben', 'EST123456789', '2025-05-20', '{}', '', '', '')`;
    });
    auditVorher = await sql`select seq, table_name, row_hash from audit_log order by seq`;
    await migrieren(MIGRATIONS);
  }, 180_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("löscht die Tabellen der Einkommensteuer, der Belege von ELSTER und der Berechtigungen", async () => {
    const tabellen = await sql`select table_name from information_schema.tables
      where table_schema = 'public' and table_name in ('income_tax_inputs', 'vast_requests', 'vast_belege', 'brm_requests')`;
    expect(tabellen).toEqual([]);
    const [liste] = await sql`select haben_audited_append_only_tables() as t`;
    expect(liste!.t).not.toEqual(expect.arrayContaining(["brm_requests"]));
    expect((liste!.t as string[]).filter((t) => t.startsWith("vast_"))).toEqual([]);
  });

  it("meldet danach keinen Befund und lässt Audit-Log und Kette unverändert", async () => {
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
    const nachher = await sql`select seq, table_name, row_hash from audit_log where seq <= ${auditVorher.at(-1)!.seq} order by seq`;
    expect(nachher).toEqual(auditVorher);
    expect(auditVorher.map((r) => r.table_name)).toEqual(expect.arrayContaining(["income_tax_inputs", "vast_requests", "vast_belege", "brm_requests"]));
  });

  it("behält die Zeilen der Einkommensteuer in annual_submissions", async () => {
    expect(await sql`select form, year, kind, transfer_ticket from annual_submissions`).toEqual([
      { form: "est", year: 2024, kind: "vermerk", transfer_ticket: "EST123456789" },
    ]);
  });

  it("löscht aus den persönlichen Angaben, was nur die Einkommensteuererklärung brauchte, und protokolliert es", async () => {
    const [company] = await sql`select taxpayer from company`;
    expect(company!.taxpayer).toEqual({
      a: { idnr: "86095742719", anrede: "Herrn", vorname: "Max", name: "Muster", geburtsdatum: "1985-04-12" },
      keineVorauszahlungen: true,
    });
    const [audit] = await sql`select actor, action from audit_log where table_name = 'company' order by seq desc limit 1`;
    expect(audit).toEqual({ actor: "system:migration", action: "UPDATE" });
  });
});
