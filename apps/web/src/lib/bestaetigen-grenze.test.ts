import { describe, expect, it } from "vitest";
import { BESTAETIGEN_HOECHSTENS, ersteMarkierbare, fokusNachBuchen, markierenText, umschalten } from "./bestaetigen-grenze.ts";

describe("Grenze der Sammelbestätigung (#1440)", () => {
  it("Alle markieren setzt bei mehr Vorschlägen als erlaubt genau die ersten 200", () => {
    const ids = Array.from({ length: 500 }, (_, i) => `u${i}`);
    const markiert = ersteMarkierbare(ids);
    expect(markiert).toHaveLength(BESTAETIGEN_HOECHSTENS);
    expect(markiert[0]).toBe("u0");
    expect(markiert.at(-1)).toBe("u199");
  });

  it("bei wenigen Vorschlägen werden alle markiert", () => {
    expect(ersteMarkierbare(["a", "b", "c"])).toEqual(["a", "b", "c"]);
  });

  it("ein einzelner Haken schaltet um", () => {
    const an = umschalten(new Set(["a"]), "b");
    expect([...an.markiert]).toEqual(["a", "b"]);
    expect(an.voll).toBe(false);
    expect([...umschalten(an.markiert, "a").markiert]).toEqual(["b"]);
  });

  it("der 201. Haken von Hand wird abgelehnt, Wegnehmen geht immer", () => {
    const voll = new Set(Array.from({ length: BESTAETIGEN_HOECHSTENS }, (_, i) => `u${i}`));
    const abgelehnt = umschalten(voll, "u200");
    expect(abgelehnt.voll).toBe(true);
    expect(abgelehnt.markiert.size).toBe(BESTAETIGEN_HOECHSTENS);
    expect(abgelehnt.markiert.has("u200")).toBe(false);
    const weniger = umschalten(voll, "u0");
    expect(weniger.voll).toBe(false);
    expect(weniger.markiert.size).toBe(BESTAETIGEN_HOECHSTENS - 1);
  });
});

describe("Text zum Markieren aller Vorschläge (#2108)", () => {
  it("steht bei einem Vorschlag in der Einzahl", () => {
    expect(markierenText(1)).toBe("Den Vorschlag markieren");
  });

  it("nennt mehrere mit Zahl und über der Grenze die ersten", () => {
    expect(markierenText(3)).toBe("Alle 3 Vorschläge markieren");
    expect(markierenText(250)).toBe(`Die ersten ${BESTAETIGEN_HOECHSTENS} von 250 Vorschlägen markieren`);
  });
});

describe("Fokus nach dem Bestätigen einer Zeile (#1631)", () => {
  const nach = (markierbar: string[], fokus = "body") => fokusNachBuchen({ id: "b", vorher: ["a", "b", "c", "d"] }, markierbar, fokus);

  it("geht zum nächsten Vorschlag, der noch dasteht, nach dem letzten von vorn", () => {
    expect(nach(["a", "c", "d"])).toBe("c");
    // Ein Geldtransit hat „c“ gleich mitgebucht
    expect(nach(["a", "d"])).toBe("d");
    expect(nach(["a"])).toBe("a");
  });

  it("geht auf die Meldung, wenn die neue Liste keinen Vorschlag mehr hat", () => {
    expect(nach([])).toBe("meldung");
  });

  it("wartet, bis die Liste den gebuchten Umsatz nicht mehr anbietet", () => {
    expect(nach(["a", "b", "c"])).toBe("warten");
  });

  it("bleibt, wo er ist, wenn man inzwischen woanders arbeitet; die gebuchte Zeile gibt ihn weiter", () => {
    expect(nach(["c"], "betrag")).toBeNull();
    expect(nach([], "betrag")).toBeNull();
    expect(nach(["c"], "tx-b")).toBe("c");
  });
});
