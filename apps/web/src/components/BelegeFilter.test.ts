import { describe, expect, it } from "vitest";
import { belegZaehler, filterName, leerSatz } from "./BelegeFilter.tsx";

describe("leerSatz", () => {
  it("nennt mit Filter den Stand des Filters", () => {
    expect(leerSatz("pruefen", true)).toContain("Alles geprüft");
    expect(leerSatz("gebucht", true)).toContain("Noch kein Beleg gebucht");
  });

  it("sagt unter „Kein Beleg“ nichts über die Auslesung, die ohne KI nicht stattfindet (#2353)", () => {
    expect(leerSatz("kein-beleg", true)).toBe("Kein Dokument ist als „Kein Beleg?“ markiert.");
  });

  it("nennt die leeren Sätze der Vorlagegrundlagen-Filter (#3298)", () => {
    expect(leerSatz("in-vorlage", true)).toContain("Vorlage");
    expect(leerSatz("abgelegt", true)).toContain("abgelegt");
  });

  it("nennt den Filter aus dem BWA-Link mit Namen und leerem Satz (#3400)", () => {
    expect(filterName("unvollstaendig")).toBe("Offen im Zeitraum");
    expect(leerSatz("unvollstaendig", true)).toBe("Kein offener Beleg in diesem Zeitraum.");
  });

  it("sagt unter „Abzurechnen“, dass nichts auf eine Rechnung wartet (#1519)", () => {
    expect(filterName("weiterberechnung-offen")).toBe("Abzurechnen");
    expect(leerSatz("weiterberechnung-offen", true)).toBe("Keine Weiterberechnung wartet auf eine Rechnung.");
  });

  it("lässt Nutzer ohne Hochladen nur den kurzen Satz sehen", () => {
    expect(leerSatz(undefined, false)).toBe("Noch keine Belege.");
  });

  it("verspricht keine Auslesung, die ohne KI nicht stattfindet, und kein Ziehen am Handy", () => {
    const satz = leerSatz(undefined, true);
    expect(satz).toContain("Stromrechnung");
    expect(satz).not.toMatch(/liest Haben|liest die Angaben|Ziehe/);
  });
});

describe("Zähler der Belegliste (#1974)", () => {
  it("nennt ohne gewählte Spalte die Reihenfolge, weil kein Spaltenkopf einen Pfeil trägt (#2117)", () => {
    expect(belegZaehler(6, 6, false)).toBe("6 Belege, zuletzt hochgeladen zuerst");
    expect(belegZaehler(2, 6, false)).toBe("2 von 6 Belegen, zuletzt hochgeladen zuerst");
  });

  it("nennt mit gewählter Spalte nur die Zahl, die Reihenfolge zeigt der Kopf", () => {
    expect(belegZaehler(1, 1, true)).toBe("1 Beleg");
    expect(belegZaehler(2, 6, true)).toBe("2 von 6 Belegen");
  });
});
