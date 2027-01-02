import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { recreateWorkerDatabase, testDatabaseUrl } from "../test-db.ts";

// Läuft nur aus test-nachlauf.test.ts, in einem eigenen Vitest: Drei Zeitlimits reißen mit Absicht
const sql = postgres(testDatabaseUrl!, { onnotice: () => {} });
const namen = async () => (await sql<{ name: string }[]>`select name from zeilen order by name`).map(({ name }) => name);

/** Schreibt noch eine halbe Sekunde weiter, lange nach dem Zeitlimit des Aufrufers */
async function schreibeWeiter(name: string): Promise<void> {
  const ende = Date.now() + 500;
  while (Date.now() < ende) await sql`insert into zeilen values (${name})`;
}

beforeAll(async () => {
  await recreateWorkerDatabase();
  await sql`create table zeilen (name text)`;
});
afterEach(async () => {
  await sql`delete from zeilen`;
});
afterAll(() => sql.end());

it("Test im Zeitlimit", async () => {
  await schreibeWeiter("test");
  // Arbeit ohne Datenbank, wie das Setzen eines PDF
  await new Promise((fertig) => setTimeout(fertig, 3_000));
  await sql`insert into zeilen values ('nach der Pause')`;
}, 100);

it("Test danach", async () => {
  await sql`select pg_sleep(1.5)`;
  expect(await namen()).toEqual([]);
});

describe("beforeAll im Zeitlimit", () => {
  beforeAll(() => schreibeWeiter("hook"), 100);
  afterAll(async () => {
    await sql`delete from zeilen`;
  });
  it("läuft nicht", () => {});
});

it("Test nach beforeAll", async () => {
  await sql`select pg_sleep(0.3)`;
  expect(await namen()).toEqual([]);
});

describe("afterEach im Zeitlimit", () => {
  afterEach(() => schreibeWeiter("afterEach"), 100);
  it("Test mit afterEach", () => {});
});

it("Test nach afterEach", async () => {
  await sql`delete from zeilen`;
  await sql`select pg_sleep(0.3)`;
  expect(await namen()).toEqual([]);
});
