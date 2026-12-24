import { describe, expect, it } from "vitest";
import { gelernteBezahlung, gelerntePositionen, nurEineKategorie, positionsText } from "./beleg-vorschlag.ts";

describe("gelernteBezahlung", () => {
  const z = (value: "bank" | "privat" | "kasse", count: number, last = "2026-09-01T10:00:00Z") => ({ value, count, last });

  it("die Bezahlung, mit der die Belege des Lieferanten meist gebucht sind: ab zweimal und mit Mehrheit", () => {
    expect(gelernteBezahlung([z("privat", 3, "2026-10-05T08:00:00Z"), z("bank", 1)])).toEqual({
      value: "privat",
      count: 3,
      total: 4,
      last: "2026-10-05T08:00:00Z",
    });
    expect(gelernteBezahlung([z("kasse", 2)])?.value).toBe("kasse");
  });

  it("kein Vorschlag bei nur einem Beleg, ohne Mehrheit oder ohne Belege", () => {
    expect(gelernteBezahlung([z("privat", 1)])).toBeNull();
    expect(gelernteBezahlung([z("privat", 2), z("bank", 2)])).toBeNull();
    expect(gelernteBezahlung([])).toBeNull();
  });
});

describe("Kategorie je Position (#3636)", () => {
  type Zeile = Parameters<typeof gelerntePositionen>[0][number];
  const z = (description: string, value: Zeile["value"], count: number, last = "2026-09-01T10:00:00Z") => ({ description, value, count, last });
  const gelernt = (rows: Zeile[], beschreibung: string) => gelerntePositionen(rows).get(positionsText(beschreibung)) ?? null;

  it("beim Vergleich zählen nur die Buchstaben, groß wie klein", () => {
    const gleich = ["Anzeigengebühr", "Anzeigengebühr 11/2026", "anzeigengebühr (12.2026)", "ANZEIGEN-GEBÜHR\u00a01/2027", "Anzeigengebu\u0308hr"];
    expect(new Set(gleich.map(positionsText)).size).toBe(1);
    expect(positionsText("Anzeigengebühr")).not.toBe(positionsText("Verkaufsprovision"));
  });

  it("ohne einen Buchstaben gibt es nichts zu vergleichen", () => {
    expect(["", "  ", "12/2026", "4711-08"].map(positionsText)).toEqual(["", "", "", ""]);
    expect(gelerntePositionen([z("11/2026", "werbung", 3), z("", "werbung", 2)]).size).toBe(0);
  });

  it("die häufigste Kategorie über alle Schreibweisen, mit Anzahl und letzter Buchung", () => {
    const rows = [
      z("Anzeigengebühr 11/2026", "werbung", 2, "2026-11-03T08:00:00Z"),
      z("Anzeigengebühr 10/2026", "werbung", 1, "2026-10-03T08:00:00Z"),
      z("Anzeigengebühr 9/2026", "fremdleistung", 2, "2026-12-01T08:00:00Z"),
      z("Verkaufsprovision", "fremdleistung", 9),
    ];
    expect(gelernt(rows, "Anzeigengebühr 12/2026")).toEqual({ value: "werbung", count: 3, total: 5, last: "2026-11-03T08:00:00Z" });
    expect(gelernt(rows, "Versand")).toBeNull();
  });

  it("bei Gleichstand die zuletzt gebuchte", () => {
    const rows = [z("Porto", "porto", 1, "2026-11-03T08:00:00Z"), z("Porto", "buero", 1, "2026-10-03T08:00:00Z")];
    expect(gelernt(rows, "Porto")?.value).toBe("porto");
    expect(gelernt([...rows, z("Porto 2", "buero", 1, "2026-09-01T08:00:00Z"), z("Porto 3", "porto", 1)], "Porto")?.value).toBe("porto");
  });

  it("eine Privatentnahme zählt mit, wird aber nicht vorgeschlagen", () => {
    expect(gelernt([z("Handy", "privatentnahme", 3), z("Handy", "telefon", 1)], "Handy")).toMatchObject({ value: "telefon", count: 1, total: 4 });
    expect(gelernt([z("Handy", "privatentnahme", 3)], "Handy")).toBeNull();
  });
});

describe("nurEineKategorie", () => {
  const beleg = { fremd: false, reverseCharge: null, abrechnung: false };

  it("Fremdwährung, innergemeinschaftlicher Erwerb und die Abrechnung über einen Zeitraum buchen auf eine Kategorie, alles andere auf mehrere", () => {
    expect(nurEineKategorie({ ...beleg, fremd: true })).toBe("fremdwaehrung");
    expect(nurEineKategorie({ ...beleg, reverseCharge: "ig_erwerb" })).toBe("ig_erwerb");
    expect(nurEineKategorie({ ...beleg, abrechnung: true })).toBe("abrechnung");
    expect(nurEineKategorie(beleg)).toBeNull();
    expect(nurEineKategorie({ ...beleg, reverseCharge: "13b_eu" })).toBeNull();
  });
});
