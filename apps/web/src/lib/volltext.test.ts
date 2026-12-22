import { describe, expect, it } from "vitest";
import { ausschnitt, fundstelleText, istBetragseingabe, istVolltextSuche, suchform, suchformNadel } from "./volltext.ts";

describe("istVolltextSuche (#2075)", () => {
  it("sucht ab drei Zeichen Text in Positionen und Texten", () => {
    expect(istVolltextSuche("Objekt Nord")).toBe(true);
    expect(istVolltextSuche(" Nor ")).toBe(true);
    expect(istVolltextSuche("No")).toBe(false);
    expect(istVolltextSuche("   ")).toBe(false);
  });

  it("sucht bei Datum und Betrag mit Cent oder Währung nicht in Texten, bei einer Ziffernfolge schon (Artikelnummer)", () => {
    expect(istVolltextSuche("05.10.2026")).toBe(false);
    expect(istVolltextSuche("1.190,00")).toBe(false);
    expect(istVolltextSuche("89 €")).toBe(false);
    expect(istVolltextSuche("19.99")).toBe(false);
    expect(istVolltextSuche("4711")).toBe(true);
  });

  it("erkennt Beträge wie der Suchplan", () => {
    expect(istBetragseingabe("89 EUR")).toBe(true);
    expect(istBetragseingabe("1190")).toBe(false);
    expect(istBetragseingabe("Nord")).toBe(false);
    // Beträge über der int4-Grenze findet die Suche in Fremdwährung (#2950), sie sind keine Volltextsuche
    expect(istBetragseingabe("50.000.000,00")).toBe(true);
  });
});

describe("suchformNadel (#3447)", () => {
  it("bildet die Nadel der Feldsuche in der Vergleichsform, auch für Eingaben mit Punkt und Umlaut", () => {
    expect(suchformNadel("X.Y.")).toBe("xy");
    expect(suchformNadel("A.B.C.")).toBe("abc");
    expect(suchformNadel("Straße")).toBe("strasse");
    expect(suchformNadel("4711")).toBe("4711");
    expect(suchform("X.Y.")).toBe(suchformNadel("X.Y."));
  });

  it("liefert null bei Datum, Betrag und Eingaben ohne Buchstaben und Ziffern", () => {
    for (const eingabe of ["14.11.2026", "2026-11-14", "1.190,00", "89 EUR", "19.99", ".", "…", "  "]) {
      expect(suchformNadel(eingabe), eingabe).toBeNull();
    }
  });
});

describe("Fundstelle (#2075)", () => {
  it("nennt die Art und zeigt kurze Texte ganz, ohne Auszeichnungen und Zeilenumbrüche", () => {
    expect(fundstelleText({ art: "position", text: "Wartung · *Objekt Nord*\nzweite Zeile" }, "nord")).toBe("Position: Wartung · Objekt Nord zweite Zeile");
    expect(fundstelleText({ art: "lieferschein", text: "LS-77" }, "LS-77")).toBe("Lieferscheinnummer: LS-77");
  });

  it("schneidet lange Texte um die Fundstelle, auch wenn die Eingabe keinen Umlaut hat", () => {
    const text = `${"Sehr geehrte Damen und Herren, wie besprochen erhalten Sie hiermit unser Angebot. ".repeat(2)}Die Arbeiten betreffen den Nordflügel des Objekts am Hafen. ${"Mit freundlichen Grüßen. ".repeat(3)}`;
    const kurz = ausschnitt(text, "nordflugel");
    expect(kurz).toMatch(/^… /);
    expect(kurz).toMatch(/ …$/);
    expect(kurz).toContain("Nordflügel des Objekts");
    expect(kurz.length).toBeLessThanOrEqual(84);
  });

  it("findet die Stelle bei „ß“ und „ss“ wie haben_unaccent, in beide Richtungen", () => {
    const vorne = "Sehr geehrte Damen und Herren, wie besprochen erhalten Sie hiermit unser Angebot. ".repeat(2);
    expect(ausschnitt(`${vorne}Die Arbeiten betreffen die Hauptstraße 5 am Hafen.`, "hauptstrasse")).toContain("Hauptstraße 5");
    expect(ausschnitt(`${vorne}Die Arbeiten betreffen die Hauptstrasse 5 am Hafen.`, "Hauptstraße")).toContain("Hauptstrasse 5");
  });

  it("schneidet um die Fundstelle, wenn die Eingabe Auszeichnungszeichen des gespeicherten Textes mitbringt", () => {
    // Die Datenbank vergleicht den gespeicherten Text samt Auszeichnung, die Fundstelle zeigt ihn ohne
    const vorne = "Sehr geehrte Damen und Herren, wie besprochen erhalten Sie hiermit unser Angebot. ".repeat(2);
    const fund = { art: "einleitung", text: `${vorne}Die Arbeiten betreffen den *Nordflügel* des Objekts am Hafen.` } as const;
    expect(fundstelleText(fund, "*Nordflügel")).toContain("Nordflügel des Objekts");
    expect(fundstelleText(fund, "*Nordflügel*")).toContain("Nordflügel des Objekts");
  });

  it("schneidet um das erste Wort, wenn die Wörter getrennt stehen, wie in der Textebene der PDFs (#2160)", () => {
    const vorne = "Sehr geehrte Damen und Herren, wie besprochen erhalten Sie hiermit unser Angebot. ".repeat(2);
    const kurz = fundstelleText({ art: "pdf", text: `${vorne}Hausmeisterdienst und Gartenpflege im Lindenhof.` }, "Lindenhof Hausmeister");
    expect(kurz).toMatch(/^PDF: … /);
    expect(kurz).toContain("Gartenpflege im Lindenhof.");
  });

  it("zeigt den Anfang, wenn die Eingabe im Text nicht wörtlich steht", () => {
    const text = "a".repeat(100);
    expect(ausschnitt(text, "Nord")).toBe(`${"a".repeat(80)} …`);
  });
});
