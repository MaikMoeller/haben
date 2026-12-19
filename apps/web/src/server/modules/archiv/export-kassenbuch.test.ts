import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

vi.mock("@haben/dokumente", async (original) => ({
  ...(await original<typeof import("@haben/dokumente")>()),
  buildCashBookPdf: () => {
    throw new Error("Schrift fehlt");
  },
}));

describe.skipIf(!testDatabaseUrl)("Jahresarchiv: Kassenbuch-PDF nicht erstellbar (Postgres, #3363)", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("das Archiv enthält die CSV und nennt das fehlende PDF", async () => {
    const { createCashEntry } = await import("../bank/index.ts");
    const { bookingFiles } = await import("./export-bookings.ts");
    await createCashEntry("test-user", { kind: "einlage", date: "2026-03-01", amount: 10_000 }, "2026-03-01");
    const problems: string[] = [];
    const paths: string[] = [];
    for await (const file of bookingFiles(2026, false, problems, "2026-12-31")) paths.push(file.path);
    expect(paths.filter((path) => path.startsWith("kasse/"))).toEqual(["kasse/kassenbuch.csv"]);
    expect(problems).toEqual(["Kassenbuch 2026: PDF nicht erstellt – Schrift fehlt"]);
  });
});
