import { describe, expect, it } from "vitest";
import { suchformMuster } from "./volltext.ts";

describe("suchformMuster (#3447)", () => {
  it("bildet das LIKE-Muster aus der Vergleichsform der Eingabe", () => {
    expect(suchformMuster("A.B.C.")).toBe("%abc%");
    expect(suchformMuster("X.Y.")).toBe("%xy%");
    expect(suchformMuster("Straße")).toBe("%strasse%");
  });

  it("liefert null bei Datum, Betrag und nur Satzzeichen, damit kein LIKE '%%' entsteht", () => {
    for (const eingabe of [".", "-", "…", "  ", "14.11.2026", "1.190,00", "89 EUR"]) {
      expect(suchformMuster(eingabe), eingabe).toBeNull();
    }
  });
});
