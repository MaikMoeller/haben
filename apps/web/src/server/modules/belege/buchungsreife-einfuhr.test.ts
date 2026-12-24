import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { Belegposition } from "./positionen.ts";

const position = (p: Partial<Belegposition> & Pick<Belegposition, "category" | "taxRate" | "net" | "tax">): Belegposition =>
  ({ position: 1, ownAccountId: null, description: "", originalNet: null, ...p }) as Belegposition;

const doc = { privateShare: 0, reverseCharge: null, erstattetBezahltes: false };
const amounts = [
  { taxRate: 1900, net: 10_00, tax: 1_90 },
  { taxRate: 0, net: 425_00, tax: 0 },
];

// Die Module hängen an der Konfiguration der Datenbank (positionen.ts), deshalb wie die übrigen Tests der Belege mit Testdatenbank
describe.skipIf(!testDatabaseUrl)("einfuhrumsatzsteuerProbleme (#3648)", () => {
  let sql: postgres.Sql;
  let einfuhrumsatzsteuerProbleme: typeof import("./buchungsreife-einfuhr.ts").einfuhrumsatzsteuerProbleme;

  beforeAll(async () => {
    sql = await setupTestDb();
    ({ einfuhrumsatzsteuerProbleme } = await import("./buchungsreife-einfuhr.ts"));
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const einfuhr = position({ category: "einfuhrumsatzsteuer", taxRate: 0, net: 380_00, tax: 0 });
  const gebuehr = position({ category: "bezugsnebenkosten", taxRate: 1900, net: 10_00, tax: 1_90 });

  it("lässt den Sammelbeleg zu, auch mit einem Privatanteil an der Gebühr", () => {
    expect(einfuhrumsatzsteuerProbleme(doc, amounts, [einfuhr, gebuehr], true)).toEqual([]);
    const privat = position({ category: "privatentnahme", taxRate: 1900, net: 2_00, tax: 38, parentId: 2 });
    expect(einfuhrumsatzsteuerProbleme(doc, amounts, [einfuhr, gebuehr, privat], true)).toEqual([]);
  });

  it("lehnt einen Privatanteil an der Einfuhrumsatzsteuer, § 13b und eine erstattete Gutschrift ab", () => {
    const privat = position({ category: "privatentnahme", taxRate: 0, net: 80_00, tax: 0, parentId: 1 });
    expect(einfuhrumsatzsteuerProbleme(doc, amounts, [einfuhr, gebuehr, privat], true)).toEqual([
      { text: expect.stringMatching(/Privatanteil/), feld: "positions" },
    ]);
    expect(einfuhrumsatzsteuerProbleme({ ...doc, reverseCharge: "eu" }, amounts, [einfuhr, gebuehr], true)).toEqual([
      { text: expect.stringMatching(/§ 13b/), feld: "positions" },
    ]);
    expect(einfuhrumsatzsteuerProbleme({ ...doc, erstattetBezahltes: true }, amounts, [einfuhr, gebuehr], true)).toEqual([
      { text: expect.stringMatching(/Erstattet bereits Bezahltes/), feld: "erstattetBezahltes" },
    ]);
  });

  it("prüft Belege ohne Einfuhrumsatzsteuer nicht", () => {
    expect(einfuhrumsatzsteuerProbleme({ ...doc, reverseCharge: "eu" }, amounts, [gebuehr], false)).toEqual([]);
  });
});
