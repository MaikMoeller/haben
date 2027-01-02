import { describe, expect, it } from "vitest";
import { journalPasst } from "./-journal-filter.ts";

describe("journalPasst (#3447)", () => {
  it("findet Buchungstext und Kontonamen ohne Punkt, Bindestrich, Leerzeichen oder Akzent", () => {
    expect(journalPasst("A.B.C. Rechnung", ["Büro"], "ABC")).toBe(true);
    expect(journalPasst("Miete", ["A.B.C. Energie"], "ABC")).toBe(true);
    expect(journalPasst("Miete", ["Bank"], "ABC")).toBe(false);
    expect(journalPasst("Straße", ["Bank"], "Strasse")).toBe(true);
    expect(journalPasst("Miete", ["Müller"], "Muller")).toBe(true);
  });

  it("findet Buchungstexte mit „Lexware Office“ auch unter dem alten Namen (#4657)", () => {
    expect(journalPasst("Offene Rechnung RE-1 aus Lexware Office", [], "Lexoffice")).toBe(true);
    expect(journalPasst("Offene Rechnung RE-1 aus Lexoffice", [], "Lexoffice")).toBe(true);
    expect(journalPasst("Miete", [], "Lexoffice")).toBe(false);
    expect(journalPasst("Lexware Office nach Lexware Office", [], "Lexoffice nach Lexoffice")).toBe(true);
  });

  it("lässt ein leeres Suchfeld alles zeigen", () => {
    expect(journalPasst("Miete", ["Bank"], "")).toBe(true);
    expect(journalPasst("Miete", ["Bank"], "  ")).toBe(true);
  });

  it("vergleicht Datum, Betrag und reine Satzzeichen wörtlich wie bisher", () => {
    expect(journalPasst("Buchung 14.11.2026", ["Bank"], "14.11.2026")).toBe(true);
    expect(journalPasst("Buchung 14112026", ["Bank"], "14.11.2026")).toBe(false);
    expect(journalPasst("Buchung 1.190,00", ["Bank"], "1.190,00")).toBe(true);
    expect(journalPasst("Buchung 1190", ["Bank"], "1.190,00")).toBe(false);
    // Nur Satzzeichen filtern wörtlich, statt jede Buchung zu zeigen
    expect(journalPasst("Miete", ["Bank"], ".")).toBe(false);
    expect(journalPasst("M.i.e.t.e", ["Bank"], ".")).toBe(true);
  });
});
