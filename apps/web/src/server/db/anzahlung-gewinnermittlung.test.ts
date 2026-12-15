import type postgres from "postgres";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../test-db.ts";
// Isolierte Firmenkonstellationen nur im rückgerollten Fixture setzen. Die Festschreibung selbst nutzt echte Trigger.
describe.skipIf(!testDatabaseUrl)("Anzahlungsprüfung folgt der Gewinnermittlung im Rechnungsjahr (Postgres)", () => {
  let sql: postgres.Sql;
  beforeAll(async () => {
    sql = await setupTestDb();
  }, 60000);
  afterAll(async () => {
    await sql?.end();
  });
  it.each([
    ["einzelunternehmen", "wechsel", "2026-12-31", false],
    ["ek", "wechsel", "2026-12-31", false],
    ["einzelunternehmen", "wechsel", "2027-01-01", true],
    ["ek", "direkt", "2026-12-31", true],
    ["gbr", null, "2027-01-01", false],
    ["einzelunternehmen", null, "2027-01-01", false],
    ["gmbh", null, "2026-12-31", true],
    ["ug", null, "2026-12-31", true],
  ] as const)("DB-Guard %s/%s/%s erlaubt=%s", async (rechtsform, kind, date, allowed) => {
    const rollback = new Error("rollback");
    const action = sql.begin(async (tx) => {
      await tx`set local session_replication_role=replica`;
      await tx`delete from accounting_transitions`;
      await tx`delete from company`;
      await tx`insert into company(id,name,rechtsform,bilanz_ab_jahr,bilanz_einstieg) values(1,'Musterbetrieb',${rechtsform},${kind ? 2027 : null},${kind})`;
      await tx`set local session_replication_role=origin`;
      const [i] =
        await tx`insert into invoices(issue_date,due_date,variant,advance_type,advance_accounting) values(${date},${date},'abschlag','anzahlung','deferred') returning id`;
      await tx`update invoices set status='final',number='TEST',locked_at=now() where id=${i!.id}`;
      throw rollback;
    });
    if (allowed) await expect(action).rejects.toBe(rollback);
    else await expect(action).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/Rechtsform wurde/) });
  });
});
