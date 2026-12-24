import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { withChecksum } from "./integritaet.ts";

/** Der Teil der Exportdatei, den die Fälle ändern */
interface Export {
  version: number;
  contacts: { tags?: string[] }[];
}

describe.skipIf(!testDatabaseUrl)("Umzug in eine neue Instanz mit Tags (#2377)", () => {
  let sql: postgres.Sql;
  let iw: typeof import("./index.ts");
  const neu = () => leeren(sql)`truncate company, contacts, contact_versions, tags, contact_tags, audit_log, audit_chain cascade`;
  beforeAll(async () => {
    sql = await setupTestDb();
    iw = await import("./index.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await neu();
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
    await sql`insert into contacts(name) values ('Nordwerk')`;
  });
  async function mit(aendern: (d: Export) => void) {
    const zip = await iw.exportSettingsZip(new Date("2026-12-20T10:00:00Z"));
    const files = unzipSync(zip);
    const { sha256: _s, ...d } = JSON.parse(strFromU8(files["einstellungen.json"]!));
    aendern(d);
    await neu();
    return zipSync({ ...files, "einstellungen.json": strToU8(JSON.stringify(withChecksum(d))) });
  }
  const namen = async () => (await sql`select t.name from contact_tags c join tags t on t.id = c.tag_id order by 1`).map((r) => r.name);

  it("doppelte Namen in anderer Schreibweise ergeben einen Tag", async () => {
    const zip = await mit((d) => (d.contacts[0]!.tags = ["Messe", "messe", " #Messe ", "İstanbul"]));
    await iw.importSettings("neu", zip, "2026-12-20");
    expect((await namen()).sort()).toEqual(["Messe", "İstanbul"]);
  });
  it.each([["A, B"], ["x".repeat(41)], [" "], ["x".repeat(201)]])("ungültiger Name %j: Meldung nennt den Kontakt, nichts übernommen", async (name) => {
    const zip = await mit((d) => (d.contacts[0]!.tags = ["Gut", name]));
    await expect(iw.importSettings("neu", zip, "2026-12-20")).rejects.toThrow(/Nordwerk/);
    expect((await sql`select count(*)::int n from contacts`)[0]!.n).toBe(0);
    expect((await sql`select count(*)::int n from tags`)[0]!.n).toBe(0);
  });
  it("Format 32 ohne Tags", async () => {
    const zip = await mit((d) => {
      d.version = 32;
      delete d.contacts[0]!.tags;
    });
    await iw.importSettings("neu", zip, "2026-12-20");
    expect((await sql`select count(*)::int n from contacts`)[0]!.n).toBe(1);
    expect(await namen()).toEqual([]);
  });
});
