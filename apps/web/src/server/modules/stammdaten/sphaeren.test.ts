import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Schalter „Sphären erfassen“ (#497): nur für eine GmbH oder UG, unter Einstellungen › Kostenstellen und nicht Teil der
 * Firmendaten. Daten erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Sphären einschalten (Postgres, #497)", () => {
  let sql: postgres.Sql;
  let company: typeof import("./company.ts");
  let guard: typeof import("../auswertungen/settings-guard.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    company = await import("./company.ts");
    guard = await import("../auswertungen/settings-guard.ts");
    await sql`insert into company(id, name, strasse, plz, ort) values (1, 'Sportfreunde gGmbH', 'Lindenstraße 12', '10969', 'Berlin') on conflict (id) do nothing`;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const gespeichert = async () => (await sql`select sphaeren from company`)[0]?.sphaeren;

  it("schaltet Sphären in einer GmbH oder UG ein und aus und protokolliert es", async () => {
    await sql`update company set rechtsform = 'gmbh'`;
    await company.setSphaeren("test-user", true);
    expect(await gespeichert()).toBe(true);
    await sql`update company set rechtsform = 'ug'`;
    await company.setSphaeren("test-user", false);
    expect(await gespeichert()).toBe(false);
    const protokoll = await sql`
      select new_value->>'sphaeren' as sphaeren, actor from audit_log
      where table_name = 'company' and action = 'UPDATE' and new_value->>'sphaeren' is distinct from old_value->>'sphaeren'
      order by id`;
    expect(protokoll).toEqual([
      { sphaeren: "true", actor: "test-user" },
      { sphaeren: "false", actor: "test-user" },
    ]);
  });

  it("lehnt Sphären außerhalb einer Kapitalgesellschaft ab, ausschalten geht immer", async () => {
    await sql`update company set rechtsform = 'einzelunternehmen', sphaeren = false`;
    await expect(company.setSphaeren("test-user", true)).rejects.toThrow(/GmbH oder UG/);
    expect(await gespeichert()).toBe(false);
    await sql`update company set sphaeren = true`;
    await company.setSphaeren("test-user", false);
    expect(await gespeichert()).toBe(false);
  });

  it("lässt den Schalter beim Speichern der Firmendaten, wie er war", async () => {
    await sql`update company set rechtsform = 'gmbh', sphaeren = true`;
    const { sphaeren: _s, ...ohne } = await company.loadCompany();
    await guard.saveCompany("test-user", company.companySchema.parse(ohne), "2026-12-04");
    expect(await gespeichert()).toBe(true);
  });
});
