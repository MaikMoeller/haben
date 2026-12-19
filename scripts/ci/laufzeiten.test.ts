import { describe, expect, it } from "vitest";
import { alsJson, e2eAusLog, vitestAusLog, zusammen } from "./laufzeiten.ts";

// Zeilen, wie GitHub sie im Log eines Jobs zeigt: Uhrzeit davor, Farben von Vitest als Steuerzeichen
const e2eLog = [
  "2026-12-18T22:03:00.0000000Z Running 3 tests using 2 workers",
  "2026-12-18T22:03:06.0000000Z   ✓    1 [rechnungen] › e2e/rechnungen.spec.ts:33:1 › Einrichtung (5.5s)",
  "2026-12-18T22:03:07.0000000Z   ✓    2 [rechnungen] › e2e/rechnungen.spec.ts:40:1 › Suche (1s)",
  "2026-12-18T22:03:08.0000000Z   ✓    3 [mit-daten-2] › e2e/gestaltung.spec.ts:12:3 › Schrift (2s)",
  "2026-12-18T22:03:08.0000000Z   ✓    4 [mit-daten-2] › e2e/gestaltung.spec.ts:20:3 › Farbe (500ms)",
  "2026-12-18T22:03:09.0000000Z   ✘    5 [gmbh] › e2e/gmbh.spec.ts:5:1 › Bilanz (1.1m)",
  "2026-12-18T22:03:09.5000000Z   -    6 [gmbh] › e2e/gmbh.spec.ts:9:1 › übersprungen (0ms)",
].join("\n");

describe("Laufzeiten aus den Logs der CI (scripts/ci/laufzeiten.ts)", () => {
  it("liest je E2E-Projekt Arbeit und Spanne, für „mit-daten“ auch je Datei", () => {
    const { projekte, mitDaten } = e2eAusLog(e2eLog);
    // Übersprungene (-) zählen nicht. Die Tests liefen nacheinander: Spanne vom Beginn des ersten (22:03:00.5) bis zum Ende des letzten (22:03:07)
    expect(projekte.get("rechnungen")).toEqual({ arbeit: 6.5, spanne: 6.5 });
    // Zwei Tests gleichzeitig: mehr Arbeit als Spanne
    expect(projekte.get("mit-daten-2")).toEqual({ arbeit: 2.5, spanne: 2 });
    expect(projekte.get("gmbh")).toEqual({ arbeit: 66, spanne: 66 });
    expect([...mitDaten.keys()]).toEqual(["gestaltung.spec.ts"]);
  });

  it("liest je Vitest-Datei die Dauer, eine doppelt gelaufene mit der längeren", () => {
    const log = [
      "2026-12-18T22:02:55.2993739Z  \x1b[32m✓\x1b[39m apps/web/src/a.test.ts \x1b[2m(\x1b[22m\x1b[2m38 tests\x1b[22m\x1b[2m)\x1b[22m\x1b[33m 5937\x1b[2mms\x1b[22m\x1b[39m",
      "2026-12-18T22:02:56.0000000Z  ✓ packages/b.test.ts (1 test | 1 skipped) 12ms",
      "2026-12-18T22:02:57.0000000Z  ✓ apps/web/src/a.test.ts (38 tests) 7000ms",
      "2026-12-18T22:02:58.0000000Z  ↓ packages/c.test.ts (2 tests | 2 skipped)",
      "2026-12-18T22:02:59.0000000Z stdout | apps/web/src/a.test.ts > Fall",
    ].join("\n");
    expect(Object.fromEntries(vitestAusLog(log))).toEqual({ "apps/web/src/a.test.ts": 7000, "packages/b.test.ts": 12, "packages/c.test.ts": 0 });
  });

  it("nimmt aus mehreren Jobs den höchsten Wert, nach Namen sortiert", () => {
    const ergebnis = zusammen(
      [
        new Map([
          ["b", 2],
          ["a", 5],
        ]),
        new Map([["b", 3]]),
      ],
      (neu, bisher) => neu > bisher,
    );
    expect(Object.entries(ergebnis)).toEqual([
      ["a", 5],
      ["b", 3],
    ]);
  });

  it("schreibt einen Eintrag je Zeile, gültiges JSON", () => {
    const text = alsJson({ quelle: "Lauf 1", projekte: { a: { arbeit: 1.5, spanne: 1 }, b: { arbeit: 2, spanne: 2 } } });
    expect(text).toBe(
      [
        "{",
        '  "quelle": "Lauf 1",',
        '  "projekte": {',
        '    "a": { "arbeit": 1.5, "spanne": 1 },',
        '    "b": { "arbeit": 2, "spanne": 2 }',
        "  }",
        "}",
        "",
      ].join("\n"),
    );
    expect(JSON.parse(text).projekte.a.arbeit).toBe(1.5);
    const vitest = alsJson({ quelle: "Lauf 1", dateien: { "a.test.ts": 1500, "b.test.ts": 20 } });
    expect(vitest).toBe(["{", '  "quelle": "Lauf 1",', '  "dateien": {', '    "a.test.ts": 1500,', '    "b.test.ts": 20', "  }", "}", ""].join("\n"));
  });
});
