import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";

/* Review #3681: Wem und für welchen Tag der Sphärenbericht die Umlage anbietet (Beschluss in #3680) */
vi.mock("@tanstack/react-start", () => {
  const kette = { middleware: () => kette, validator: () => kette, handler: (h: unknown) => h };
  return { createServerFn: () => kette };
});
vi.mock("../middleware.ts", () => ({ authMiddleware: {}, readMiddleware: {} }));
const uhr = vi.hoisted(() => ({ heute: "2026-08-10" }));
vi.mock("../today.ts", () => ({ today: () => uhr.heute }));

describe.skipIf(!testDatabaseUrl)("Review: Angebot der Umlage im Sphärenbericht", () => {
  let sql: postgres.Sql;
  type Antwort = { umlage?: { datum: string; kosten: { betrag: number }[]; ziele: { code: string }[] } | null };
  let lesen: (role: string, data?: Record<string, unknown>) => Promise<Antwort>;
  beforeAll(async () => {
    sql = await setupTestDb();
    const { getSphaerenBericht } = await import("./reports.ts");
    lesen = (role, data = {}) =>
      (getSphaerenBericht as unknown as (a: unknown) => Promise<Antwort>)({
        data: { year: 2026, gruppe: "sammelposten", seite: 1, ...data },
        context: { user: { id: "test", role } },
      });
    await leeren(sql)`truncate journal_lines, journal_entries, cost_centers, company cascade`;
    await sql`insert into company (id, name, kontenrahmen, rechtsform, sphaeren, wirtschaftsjahr_beginn) values (1, 'Test gGmbH', 'SKR03', 'gmbh', true, 7)`;
    await sql`insert into cost_centers (dimension, code, name, sphaere, created_by) values
      ('kost1', '1', 'Ideell', 'ideell', 'test'), ('kost1', '9', 'Sammelposten', 'sammelposten', 'test')`;
    await sql.begin(async (tx) => {
      const [e] =
        await tx`insert into journal_entries (date,description,source_type,source_id,kontenrahmen) values ('2025-11-02','Verwaltungskosten','document',gen_random_uuid(),'SKR03') returning id`;
      await tx`insert into journal_lines (entry_id,account,debit,credit,kost1) values (${e!.id},'4900',20000,0,'9'),(${e!.id},'1600',0,20000,null)`;
      await tx`update journal_entries set locked_at=now() where id=${e!.id}`;
    });
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });

  it("nennt für ein früheres Jahr den letzten Tag des Wirtschaftsjahrs, im laufenden den heutigen", async () => {
    uhr.heute = "2026-08-10";
    expect((await lesen("inhaber")).umlage).toMatchObject({ datum: "2026-06-30", kosten: [{ betrag: 20000 }], ziele: [{ code: "1" }] });
    uhr.heute = "2026-03-15";
    expect((await lesen("inhaber")).umlage).toMatchObject({ datum: "2026-03-15", kosten: [{ betrag: 20000 }] });
  });

  it("bietet sie der Steuerberatung, im Monatsbericht und in anderen Gruppen nicht an", async () => {
    expect((await lesen("steuerberatung")).umlage).toBeUndefined();
    expect((await lesen("inhaber", { monat: 11 })).umlage).toBeUndefined();
    expect((await lesen("inhaber", { gruppe: "ideell" })).umlage).toBeUndefined();
  });
});
