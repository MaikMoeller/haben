import type { Line, PageText, Word } from "@speicherstadt/pdf/text-layer";
import { describe, expect, it, vi } from "vitest";
import { betrete, jedeSeiteEinmal, naechsterOrt, type Pfeil, wortzeilen } from "./belegwoerter.ts";

const wort = (text: string, x: number, y: number, width = text.length * 5, height = 10): Word => ({ text, x, y, width, height });
const zeile = (...words: Word[]): Line => ({ rotation: 0, words });
const seite = (...lines: Line[]): PageText => ({ width: 595, height: 842, lines, truncated: false });

/** Wie der Leser eine Rechnung liefert: erst die ganze linke Spalte, dann die rechte */
const RECHNUNG = seite(
  zeile(wort("Kontor", 50, 50), wort("Nord", 85, 50)),
  zeile(wort("Rechnungsnummer", 50, 80)),
  zeile(wort("Gesamtbetrag", 50, 95)),
  zeile(wort("KN-4711", 300, 80)),
  zeile(wort("654,50", 300, 95)),
);

const texte = (text: PageText) => wortzeilen(text).map((z) => z.map((w) => w.text));

/** Geht die Tasten entlang und nennt die Wörter, `null` am Rand der Seite */
function weg(text: PageText, ...tasten: Pfeil[]) {
  const zeilen = wortzeilen(text);
  let ort = { zeile: 0, wort: 0 };
  return tasten.map((taste) => {
    const neu = naechsterOrt(zeilen, ort, taste);
    if (!neu) return null;
    ort = neu;
    return zeilen[ort.zeile]![ort.wort]!.text;
  });
}

describe("Wörter einer Belegseite für die Tastatur (#2289)", () => {
  it("bildet die Zeilen, wie man sie sieht: Beschriftung und Wert daneben stehen in einer", () => {
    expect(texte(RECHNUNG)).toEqual([
      ["Kontor", "Nord"],
      ["Rechnungsnummer", "KN-4711"],
      ["Gesamtbetrag", "654,50"],
    ]);
  });

  it("ordnet eine Zeile von links nach rechts, auch wenn der Wert rechts etwas höher steht", () => {
    expect(texte(seite(zeile(wort("Rechnungsnummer", 50, 80.5)), zeile(wort("KN-4711", 300, 80))))).toEqual([["Rechnungsnummer", "KN-4711"]]);
  });

  it("nimmt kleine Schrift daneben in die Zeile, die Zeile darunter nicht", () => {
    expect(texte(seite(zeile(wort("Summe", 50, 100, 60, 20)), zeile(wort("EUR", 200, 108, 15, 8)), zeile(wort("netto", 50, 122))))).toEqual([
      ["Summe", "EUR"],
      ["netto"],
    ]);
  });

  it("mischt kleine Zeilen neben einem hohen Wort (Logo) nicht zu einer", () => {
    const adresse = ["Beispielweg", "20095", "Hamburg"].map((text, nr) => zeile(wort(text, 300, 40 + nr * 14)));
    expect(texte(seite(zeile(wort("KONTOR", 50, 38, 150, 40)), ...adresse))).toEqual([["Beispielweg"], ["KONTOR", "20095"], ["Hamburg"]]);
  });

  it("summiert kleine Abstände nicht: Steht die rechte Spalte eine halbe Zeile tiefer, bleiben die Zeilen getrennt", () => {
    const versetzt = seite(
      zeile(wort("Rechnungsnummer", 50, 80)),
      zeile(wort("Rechnungsdatum", 50, 90)),
      zeile(wort("KN-4711", 300, 85)),
      zeile(wort("14.12.2026", 300, 95)),
    );
    expect(texte(versetzt)).toEqual([
      ["Rechnungsnummer", "KN-4711"],
      ["Rechnungsdatum", "14.12.2026"],
    ]);
  });

  it("lässt eine gedrehte Zeile am Rand zusammen, hinter den übrigen", () => {
    const rand: Line = { rotation: 90, words: [wort("HRB", 10, 78, 8, 20), wort("4711", 10, 100, 8, 25)] };
    expect(texte(seite(rand, ...RECHNUNG.lines)).at(-1)).toEqual(["HRB", "4711"]);
    expect(texte(seite(rand, ...RECHNUNG.lines)).slice(0, -1)).toEqual(texte(RECHNUNG));
  });

  it("geht mit links und rechts von Wort zu Wort, am Ende in die nächste Zeile", () => {
    expect(weg(RECHNUNG, "ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft", "ArrowLeft")).toEqual([
      "Nord",
      "Rechnungsnummer",
      "KN-4711",
      "Rechnungsnummer",
      "Nord",
    ]);
  });

  it("geht mit hoch und runter zum Wort, das am nächsten darüber oder darunter steht", () => {
    expect(weg(RECHNUNG, "ArrowDown", "ArrowRight", "ArrowDown", "ArrowUp")).toEqual(["Rechnungsnummer", "KN-4711", "654,50", "KN-4711"]);
  });

  it("nimmt mit runter unter einem breiten Wort das am linken Rand", () => {
    const text = seite(
      zeile(wort("Leistungsbeschreibung", 100, 50, 120)),
      zeile(wort("1", 95, 70, 8), wort("Flyer", 104, 70, 30), wort("Herbst", 140, 70, 35)),
    );
    expect(weg(text, "ArrowDown")).toEqual(["Flyer"]);
  });

  it("nimmt mit runter das Wort direkt darunter, auch wenn der linke Rand eines anderen näher liegt", () => {
    const text = seite(zeile(wort("654,50", 300, 50, 30)), zeile(wort("Gesamtbetrag", 220, 70, 100), wort("EUR", 335, 70, 20)));
    expect(weg(text, "ArrowDown")).toEqual(["Gesamtbetrag"]);
  });

  it("bleibt mit hoch und runter in der Spalte, auch wenn die Wörter verschieden lang sind", () => {
    const text = seite(
      zeile(wort("Gesamtbetrag", 50, 50), wort("654,50", 300, 50)),
      zeile(wort("Bitte", 50, 65), wort("zahlen", 78, 65), wort("Sie", 111, 65)),
      zeile(wort("Zwischensumme", 50, 80), wort("1.550,00", 290, 80)),
    );
    expect(weg(text, "ArrowDown", "ArrowDown", "ArrowUp")).toEqual(["Bitte", "Zwischensumme", "Bitte"]);
    // Rechtsbündige Beträge: von „654,50“ über die kurze Zeile zurück in die Betragsspalte
    expect(weg(text, "ArrowRight", "ArrowDown", "ArrowDown", "ArrowRight", "ArrowUp")).toEqual(["654,50", "Sie", "Zwischensumme", "1.550,00", "Sie"]);
  });

  it("meldet den Rand der Seite; von dort geht es auf der nächsten an der passenden Stelle weiter", () => {
    expect(weg(RECHNUNG, "ArrowUp")).toEqual([null]);
    expect(weg(RECHNUNG, "ArrowLeft")).toEqual([null]);
    expect(weg(RECHNUNG, "ArrowDown", "ArrowDown", "ArrowDown")).toEqual(["Rechnungsnummer", "Gesamtbetrag", null]);
    const zeilen = wortzeilen(RECHNUNG);
    const rechts = wort("rechts", 310, 700);
    expect(betrete(zeilen, "ArrowRight", rechts)).toEqual({ zeile: 0, wort: 0 });
    expect(betrete(zeilen, "ArrowDown", rechts)).toEqual({ zeile: 0, wort: 1 });
    expect(betrete(zeilen, "ArrowLeft", rechts)).toEqual({ zeile: 2, wort: 1 });
    expect(betrete(zeilen, "ArrowUp", rechts)).toEqual({ zeile: 2, wort: 1 });
  });

  it("hat ohne Text keine Zeilen (Scan)", () => {
    expect(wortzeilen(seite())).toEqual([]);
  });
});

describe("Text einer Seite nur einmal holen", () => {
  it("teilt sich eine Anfrage je Seite", async () => {
    const lesen = vi.fn(async (nr: number) => nr);
    const text = jedeSeiteEinmal(lesen);
    expect(await Promise.all([text(1), text(1), text(2)])).toEqual([1, 1, 2]);
    expect(lesen.mock.calls).toEqual([[1], [2]]);
  });
});
