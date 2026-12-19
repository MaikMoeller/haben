import type { FullResult, TestCase, TestResult } from "@playwright/test/reporter";
import { afterEach, describe, expect, it, vi } from "vitest";
import dauerReporter from "../../e2e/dauer-reporter.ts";
import { DAUER_AUSNAHMEN, DAUER_GRENZE, dauernJeProjekt, grenzeFuer, zusammenfassung } from "../../e2e/dauern.ts";
import { DURCHLAEUFE, HAUPTPROJEKTE } from "../../e2e/durchlaeufe.ts";

// Wächter über die Dauer je E2E-Projekt (e2e/dauer-reporter.ts)
describe("dauernJeProjekt", () => {
  it("misst vom Beginn des ersten bis zum Ende des letzten Tests, auch wenn Tests anderer Projekte dazwischen liegen", () => {
    const dauern = dauernJeProjekt([
      { projekt: "gmbh", beginn: 10_000, dauer: 5_000 },
      { projekt: "rechnungen", beginn: 0, dauer: 1_000 },
      { projekt: "gmbh", beginn: 1_000, dauer: 2_000 },
      { projekt: "gmbh", beginn: 300_000, dauer: 61_400 },
    ]);
    expect(dauern).toEqual([
      { projekt: "gmbh", sekunden: 360, grenze: grenzeFuer("gmbh") },
      { projekt: "rechnungen", sekunden: 1, grenze: DAUER_GRENZE },
    ]);
  });

  it("nimmt die Ausnahme eines Projekts, sonst die allgemeine Grenze", () => {
    expect(grenzeFuer("mit-daten-2")).toBe(DAUER_AUSNAHMEN["mit-daten-2"]);
    expect(grenzeFuer("betriebe")).toBe(DAUER_GRENZE);
  });
});

describe("DAUER_AUSNAHMEN", () => {
  it("nennt nur bestehende Projekte und liegt über der allgemeinen Grenze", () => {
    const projekte = new Set<string>([...HAUPTPROJEKTE, ...Object.keys(DURCHLAEUFE)]);
    for (const [projekt, grenze] of Object.entries(DAUER_AUSNAHMEN)) {
      expect(projekte.has(projekt), projekt).toBe(true);
      expect(grenze, projekt).toBeGreaterThan(DAUER_GRENZE);
    }
  });
});

describe("zusammenfassung", () => {
  it("markiert Projekte über ihrer Grenze", () => {
    const text = zusammenfassung([
      { projekt: "gmbh", sekunden: 500, grenze: 430 },
      { projekt: "ek", sekunden: 40, grenze: 240 },
    ]);
    expect(text).toContain("| ❌ gmbh | 500 s | 430 s |");
    expect(text).toContain("| ek | 40 s | 240 s |");
  });
});

describe("dauerReporter", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** Ein Lauf mit einem Test im Projekt „ek“ (Grenze DAUER_GRENZE) von `sekunden` Länge */
  const lauf = async (sekunden: number, status: TestResult["status"] = "passed", gesamt: FullResult["status"] = "passed") => {
    const reporter = dauerReporter();
    const test = { parent: { project: () => ({ name: "ek" }) } } as unknown as TestCase;
    reporter.onTestEnd?.(test, { status, startTime: new Date(0), duration: sekunden * 1000 } as TestResult);
    return reporter.onEnd?.({ status: gesamt } as FullResult);
  };

  it("macht einen grünen Lauf rot, wenn ein Projekt über seiner Grenze liegt", async () => {
    vi.stubEnv("E2E_DAUER_PRUEFEN", "1");
    vi.stubEnv("GITHUB_STEP_SUMMARY", "");
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await lauf(DAUER_GRENZE + 10)).toEqual({ status: "failed" });
    expect(await lauf(DAUER_GRENZE - 10)).toBeUndefined();
  });

  it("prüft nicht ohne E2E_DAUER_PRUEFEN, nicht in einem roten Lauf und ohne übersprungene Tests", async () => {
    expect(await lauf(DAUER_GRENZE + 10)).toBeUndefined();
    vi.stubEnv("E2E_DAUER_PRUEFEN", "1");
    vi.stubEnv("GITHUB_STEP_SUMMARY", "");
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await lauf(DAUER_GRENZE + 10, "passed", "failed")).toBeUndefined();
    expect(await lauf(DAUER_GRENZE + 10, "skipped")).toBeUndefined();
  });
});
