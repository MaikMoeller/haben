import { describe, expect, it } from "vitest";
import { gebuchterAufwand } from "./beleg-aufwand.ts";
import { documentSplitPosting } from "./document-split.ts";
import { openingDocumentPosting } from "./eroeffnungsbuchung.ts";
import { documentPosting } from "./posting.ts";

const beleg = (base: number, tax: number, rate = 1900) => ({ net: base, tax, gross: base + tax, taxes: [{ rate, base, tax }] });

describe.each(["SKR03", "SKR04"] as const)("Gebuchter Aufwand eines Belegs, %s (#1519)", (kr) => {
  it("ist mit Vorsteuerabzug das Netto, gleich wie bezahlt wurde", () => {
    for (const payment of ["bank", "kasse", "privat"] as const) {
      expect(gebuchterAufwand(documentPosting(beleg(9_000, 1_710), "software", kr, "einzelunternehmen", payment), kr)).toBe(9_000);
      expect(gebuchterAufwand(documentPosting(beleg(9_000, 1_710), "software", kr, "gmbh", payment), kr)).toBe(9_000);
    }
  });

  it("ist ohne Vorsteuerabzug das Brutto und bei anteiligem Abzug das Netto samt nicht abziehbarer Steuer", () => {
    expect(gebuchterAufwand(documentPosting(beleg(10_000, 1_900), "wareneinkauf", kr, "einzelunternehmen", "bank", false), kr)).toBe(11_900);
    expect(gebuchterAufwand(documentPosting(beleg(10_000, 1_900), "wareneinkauf", kr, "einzelunternehmen", "bank", 4_000), kr)).toBe(11_140);
  });

  it("zählt den Privatanteil nicht mit", () => {
    const zeilen = documentPosting(beleg(10_000, 1_900), "telefon", kr, "einzelunternehmen", "bank", true, undefined, 30);
    expect(gebuchterAufwand(zeilen, kr)).toBe(7_000);
  });

  it("ist bei § 13b und innergemeinschaftlichem Erwerb das Netto, ohne Abzug samt der selbst geschuldeten Steuer", () => {
    const totals = { ...beleg(10_000, 1_900), gross: 10_000 };
    for (const art of ["eu", "drittland", "ig_erwerb"] as const) {
      const buchung = (abzug: boolean) => documentPosting(totals, "software", kr, "einzelunternehmen", "bank", abzug, undefined, 0, art);
      expect(gebuchterAufwand(buchung(true), kr)).toBe(10_000);
      expect(gebuchterAufwand(buchung(false), kr)).toBe(11_900);
    }
  });

  it("bleibt gleich, solange die Vorsteuer auf dem Zwischenkonto wartet", () => {
    const zeilen = documentPosting(beleg(10_000, 1_900), "software", kr, "einzelunternehmen", "bank", true, undefined, 0, null, false, true);
    expect(gebuchterAufwand(zeilen, kr)).toBe(10_000);
  });

  it("lässt an einem aufgeteilten Beleg Einfuhrumsatzsteuer und Entnahme weg", () => {
    const totals = {
      net: 16_000,
      tax: 1_140,
      gross: 17_140,
      taxes: [
        { rate: 1900, base: 6_000, tax: 1_140 },
        { rate: 0, base: 10_000, tax: 0 },
      ],
    };
    const zeilen = documentSplitPosting(
      totals,
      [
        { category: "bezugsnebenkosten", taxRate: 1900, net: 5_000, tax: 950 },
        { category: "privatentnahme", taxRate: 1900, net: 1_000, tax: 190 },
        { category: "einfuhrumsatzsteuer", taxRate: 0, net: 10_000, tax: 0 },
      ],
      kr,
      "einzelunternehmen",
      "bank",
    );
    expect(gebuchterAufwand(zeilen, kr)).toBe(5_000);
  });

  it("ist null bei einem offenen Beleg aus der Vorgänger-Buchhaltung: Sein Aufwand steht in den alten Büchern", () => {
    expect(gebuchterAufwand(openingDocumentPosting(11_900, kr), kr)).toBe(0);
  });

  it("ist bei einer Gutschrift negativ", () => {
    expect(gebuchterAufwand(documentPosting(beleg(-10_000, -1_900), "wareneinkauf", kr, "einzelunternehmen", "bank"), kr)).toBe(-10_000);
  });
});
