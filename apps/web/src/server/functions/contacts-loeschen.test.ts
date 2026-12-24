import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";

/* Die Server Functions der Kontaktseite mit ersetzter HTTP-Laufzeit gegen Postgres: wann sie „Löschen“ zeigt und wer gelöscht hat (#3830) */
vi.mock("@tanstack/react-start", () => {
  type Validator = z.ZodType | ((data: unknown) => unknown);
  const pruefen = (validator: Validator, data: unknown) => (typeof validator === "function" ? validator(data) : validator.parse(data));
  const handler = (validator?: Validator) => (h: (args: object) => unknown) => async (args: { data?: unknown }) =>
    h({ ...args, data: validator ? pruefen(validator, args.data) : undefined });
  return { createServerFn: () => ({ middleware: () => ({ validator: (validator: Validator) => ({ handler: handler(validator) }), handler: handler() }) }) };
});
vi.mock("../middleware.ts", () => ({ authMiddleware: {} }));

type Aufruf<T> = (args: { data?: unknown; context: unknown }) => Promise<T>;

describe.skipIf(!testDatabaseUrl)("Kontakt auf seiner Seite löschen (Postgres, #3830)", () => {
  let sql: postgres.Sql;
  let fns: typeof import("./contacts.ts");
  const context = { user: { id: "wer-loescht" } };

  beforeAll(async () => {
    sql = await setupTestDb();
    fns = await import("./contacts.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate invoices, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
  });

  it("nennt nur einen Kontakt ohne Verweis löschbar und löscht ihn im Namen des angemeldeten Nutzers", async () => {
    const rows = await sql<{ id: string }[]>`insert into contacts (name) values ('Frei GmbH'), ('Benutzt GmbH') returning id`;
    const [frei, benutzt] = rows.map((row) => row.id) as [string, string];
    await sql`insert into invoices (contact_id, issue_date, due_date) values (${benutzt}, '2026-01-10', '2026-01-24')`;
    const detail = (id: string) => (fns.getContactDetail as unknown as Aufruf<{ deletable: boolean }>)({ data: id, context });
    expect([(await detail(frei)).deletable, (await detail(benutzt)).deletable]).toEqual([true, false]);

    await (fns.deleteContactFn as unknown as Aufruf<unknown>)({ data: { id: frei }, context });

    expect((await sql`select name from contacts`).map((row) => row.name)).toEqual(["Benutzt GmbH"]);
    const log = await sql`select actor from audit_log where table_name = 'contacts' and action = 'DELETE' and row_id = ${frei}`;
    expect(log.map((row) => row.actor)).toEqual(["wer-loescht"]);
  });
});
