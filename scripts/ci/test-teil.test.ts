import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { brauchtIsolation, gewichteNachMessung, gewichtFuer, parseTeilAngabe, verteileDateien } from "./test-teil.ts";

describe("Vitest-Teile nach Dauer (scripts/ci/test-teil.ts)", () => {
  it("ordnet jede Datei genau einem Teil zu und balanciert schwere Dateien aus", () => {
    const dateien = [
      { pfad: "a.test.ts", gewicht: 100 },
      { pfad: "b.test.ts", gewicht: 90 },
      { pfad: "c.test.ts", gewicht: 80 },
      { pfad: "d.test.ts", gewicht: 20 },
      { pfad: "e.test.ts", gewicht: 15 },
      { pfad: "f.test.ts", gewicht: 10 },
    ];
    const teile = verteileDateien(dateien, 3);
    expect(teile).toHaveLength(3);
    // Jede Datei genau einmal, keine Lücke, kein Duplikat
    expect(teile.flat().sort()).toEqual(dateien.map((d) => d.pfad).sort());
    // Die drei schwersten landen in getrennten Teilen
    expect(teile.map((t) => t[0])).toEqual(["a.test.ts", "b.test.ts", "c.test.ts"]);
    // Summen: 100+10=110, 90+15=105, 80+20=100
    const gewichte = Object.fromEntries(dateien.map((d) => [d.pfad, d.gewicht]));
    expect(teile.map((t) => t.reduce((sum, p) => sum + gewichte[p]!, 0))).toEqual([110, 105, 100]);
  });

  it("rechnet die Vorlast eines Teils mit: Teil 1 bekommt weniger Dateien", () => {
    const dateien = ["a", "b", "c", "d"].map((name) => ({ pfad: `${name}.test.ts`, gewicht: 50 }));
    const teile = verteileDateien(dateien, 2, [100]);
    expect(teile).toEqual([["c.test.ts"], ["a.test.ts", "b.test.ts", "d.test.ts"]]);
  });

  it("bewertet DB-Tests, echtePdf, Matrizen und Typst-Layout-Tests deutlich höher als reine Unit-Tests", () => {
    const unit = "import { it, expect } from 'vitest'; it('ok', () => expect(1).toBe(1));";
    const db = `${"it('fall', () => {});\n".repeat(4)}import { setupTestDb } from './test-db.ts';`;
    const dbPdf = `${db}\nsetupTestDb({ echtePdf: true });`;
    const dbMatrix = `${db}\nit.each([1, 2])('fall %s', () => {});`;
    expect(gewichtFuer(db)).toBeGreaterThan(gewichtFuer(unit) * 10);
    expect(gewichtFuer(dbPdf)).toBeGreaterThanOrEqual(gewichtFuer(db) * 2);
    expect(gewichtFuer(dbMatrix)).toBeGreaterThan(gewichtFuer(db));
    expect(gewichtFuer(unit, "packages/dokumente/src/layout-schema.test.ts")).toBeGreaterThan(gewichtFuer(unit) * 5);
  });

  it("erkennt Testdateien mit Mocks, Env-Änderungen oder eigener Umgebung für isolierte Ausführung", () => {
    expect(brauchtIsolation("const sql = await setupTestDb();")).toBe(false);
    expect(brauchtIsolation("vi.mock('./x.ts', () => ({}));")).toBe(true);
    expect(brauchtIsolation("process.env.FOO = 'bar';")).toBe(true);
    expect(brauchtIsolation(`// ${"@vitest-"}environment jsdom`)).toBe(true);
    expect(brauchtIsolation("await setupTestDb({ freshDb: true });")).toBe(true);
    expect(brauchtIsolation("await pruefwertMail.runDuePruefwertMail(now);")).toBe(true);
    expect(brauchtIsolation('const { setEnableBankingClientFactory } = await import("./eb-zugang.ts");')).toBe(true);
    // Setzt process.env im Helfer mcp/test-bankabruf.ts, die Testdatei selbst nennt es nicht
    expect(brauchtIsolation("const t = bankabrufTest();")).toBe(true);
  });

  it("parst gültige Teilangaben und lehnt ungültige ab", () => {
    expect(parseTeilAngabe("2/3")).toEqual({ teil: 2, gesamt: 3 });
    expect(() => parseTeilAngabe("0/3")).toThrow();
    expect(() => parseTeilAngabe("4/3")).toThrow();
    expect(() => parseTeilAngabe("abc")).toThrow();
  });

  it("nimmt die gemessene Dauer und rechnet die Schätzung einer neuen Datei im Verhältnis der gemessenen um", () => {
    const geschaetzt = [
      { pfad: "a.test.ts", gewicht: 10 },
      { pfad: "b.test.ts", gewicht: 30 },
      { pfad: "neu.test.ts", gewicht: 20 },
    ];
    // Gemessen 4000 ms für geschätzt 40: 100 ms je Punkt der Schätzung
    expect(gewichteNachMessung(geschaetzt, { "a.test.ts": 3000, "b.test.ts": 1000, "weg.test.ts": 9 })).toEqual([
      { pfad: "a.test.ts", gewicht: 3000 },
      { pfad: "b.test.ts", gewicht: 1000 },
      { pfad: "neu.test.ts", gewicht: 2000 },
    ]);
    // Ohne Messung bleibt die Schätzung
    expect(gewichteNachMessung(geschaetzt, {})).toEqual(geschaetzt);
  });

  it("kennt aus vitest-laufzeiten.json Pfade, wie `vitest list` sie nennt", () => {
    const { dateien } = JSON.parse(readFileSync(new URL("./vitest-laufzeiten.json", import.meta.url), "utf8")) as { dateien: Record<string, number> };
    expect(Object.keys(dateien).length).toBeGreaterThan(1000);
    expect(dateien["scripts/ci/test-teil.test.ts"]).toBeTypeOf("number");
  });
});
