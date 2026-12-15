import { describe, expect, it } from "vitest";
import { bilanziert, gewinnermittlungImJahr, gewinnermittlungImZeitraum, nutztHandelsplan } from "./gewinnermittlung.ts";
import { isKapitalgesellschaft, privatZulaessig, type Rechtsform } from "./rechtsform.ts";

describe("Gewinnermittlung vor der Freischaltung für Einzelunternehmen (#418)", () => {
  it.each<[Rechtsform, boolean, boolean]>([
    ["einzelunternehmen", false, true],
    ["ek", false, true],
    ["gbr", false, true],
    ["gmbh", true, false],
    ["ug", true, false],
  ])("%s: Bilanz %s, Privatkonten %s", (rechtsform, bilanz, privat) => {
    expect(bilanziert(rechtsform)).toBe(bilanz);
    expect(nutztHandelsplan(rechtsform)).toBe(bilanz);
    expect(isKapitalgesellschaft(rechtsform)).toBe(bilanz);
    expect(privatZulaessig(rechtsform)).toBe(privat);
  });
});

describe("Gewinnermittlung je Jahr (#418)", () => {
  it.each(["einzelunternehmen", "ek"] as const)("%s: beim direkten Bilanzstart werden externe Vorjahre nicht zu EÜR-Jahren", (rechtsform) => {
    const firma = { rechtsform, bilanzAbJahr: 2027, bilanzEinstieg: "direkt" as const };
    expect(gewinnermittlungImJahr(firma, 2026)).toBe("bilanz");
    expect(gewinnermittlungImJahr(firma, 2027)).toBe("bilanz");
    expect(gewinnermittlungImZeitraum(firma, "2026-01-01", "2027-12-31")).toBe("bilanz");
  });
  it("trennt Berichtszeiträume genau am 1. Januar des Bilanzjahres", () => {
    const firma = { rechtsform: "einzelunternehmen" as const, bilanzAbJahr: 2027 };
    expect(gewinnermittlungImZeitraum(firma, "2026-01-01", "2026-12-31")).toBe("euer");
    expect(gewinnermittlungImZeitraum(firma, "2027-01-01", "2027-12-31")).toBe("bilanz");
    expect(gewinnermittlungImZeitraum(firma, "2026-12-31", "2027-01-01")).toBeNull();
  });
  it.each(["einzelunternehmen", "ek"] as const)("%s: frühere EÜR-Jahre bleiben nach einem Wechsel erhalten", (rechtsform) => {
    const firma = { rechtsform, bilanzAbJahr: 2027 };
    expect(gewinnermittlungImJahr(firma, 2026)).toBe("euer");
    expect(gewinnermittlungImJahr(firma, 2027)).toBe("bilanz");
    expect(gewinnermittlungImJahr(firma, 2028)).toBe("bilanz");
    expect(gewinnermittlungImJahr({ rechtsform, bilanzAbJahr: null }, 2027)).toBe("euer");
    expect(gewinnermittlungImJahr({ rechtsform }, 2027)).toBe("euer");
    expect(nutztHandelsplan(rechtsform)).toBe(false);
    expect(privatZulaessig(rechtsform)).toBe(true);
  });

  it("behält die bisherige Gewinnermittlung für GmbH, UG und GbR", () => {
    expect(gewinnermittlungImJahr({ rechtsform: "gmbh" }, 2026)).toBe("bilanz");
    expect(gewinnermittlungImJahr({ rechtsform: "ug" }, 2026)).toBe("bilanz");
    expect(gewinnermittlungImJahr({ rechtsform: "gbr" }, 2026)).toBe("euer");
    expect(gewinnermittlungImJahr({ rechtsform: "gbr", bilanzAbJahr: 2026 }, 2026)).toBe("euer");
  });
});
