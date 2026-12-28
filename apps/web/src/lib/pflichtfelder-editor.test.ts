import { describe, expect, it } from "vitest";
import type { ArticleOption } from "../components/ArticleCombobox.tsx";
import { lineWithArticle } from "./artikel-position.ts";
import { emptyLine, type LineState, linesInLanguage, wieArtikel } from "./editor-lines.ts";
import {
  artikelAusPosition,
  duplizierePositionOhneWerte,
  ohneVorgaben,
  pflichtfeldFehler,
  pflichtfelderDerVorlage,
  pflichtfeldSchluessel,
} from "./pflichtfelder-editor.ts";

// Pflichtfelder des Artikels (#1142) an den Positionen im Editor: Die Werte überstehen, was der Katalog mit der Position macht

const notebook: ArticleOption = {
  id: "artikel-1",
  number: "NB-14",
  description: "Notebook 14 Zoll",
  detail: "16 GB",
  descriptionEn: "Laptop 14 inch",
  detailEn: "16 GB RAM",
  unit: "Stk.",
  unitPrice: 149_900,
  taxRate: 1900,
  priceIncludesTax: false,
  arbeitskosten: false,
  arbeitsanteil: null,
  requiredFields: ["Seriennummer", "Garantie bis"],
};
const position = (patch: Partial<LineState> = {}): LineState => ({
  ...emptyLine("Stk.", 1900),
  itemNumber: "NB-14",
  description: "Notebook 14 Zoll",
  detail: "16 GB\nSeriennummer: A1",
  unitPrice: "1.499,00",
  ...patch,
});
const waehle = (line: LineState, article = notebook) => lineWithArticle(line, article, "", "de", "netto", null).detail;

describe("Artikel wählen", () => {
  it("setzt seinen Text ein und behält schon eingetragene Werte", () => {
    expect(waehle(position({ detail: "" }))).toBe("16 GB");
    expect(waehle(position({ detail: "alter Text\nSeriennummer: A1" }))).toBe("16 GB\nSeriennummer: A1");
  });

  it("ohne eigenen Text bleibt der der Position, eine Angabe im Text des Artikels gilt, bis die Position eine eigene hat", () => {
    expect(waehle(position(), { ...notebook, detail: "" })).toBe("16 GB\nSeriennummer: A1");
    const vorbelegt = { ...notebook, detail: "Garantie bis: 31.12.2028" };
    expect(waehle(position({ detail: "" }), vorbelegt)).toBe("Garantie bis: 31.12.2028");
    expect(waehle(position({ detail: "Garantie bis: 30.06.2027" }), vorbelegt)).toBe("Garantie bis: 30.06.2027");
  });
});

describe("Vorgabe im Text des Artikels", () => {
  const mitGarantie = (detail: string, patch: Partial<ArticleOption> = {}) => ({ ...notebook, detail, requiredFields: ["Garantie bis"], ...patch });
  const bisher = mitGarantie("Garantie bis: 24 Monate", { detailEn: "Garantie bis: 24 months" });
  const monitor = mitGarantie("Garantie bis: 12 Monate", { id: "artikel-2", number: "MO-27", description: "Monitor" });
  const wechsle = (detail: string, zu: ArticleOption) => waehle(ohneVorgaben(position({ detail }), [bisher, monitor], "de"), zu);

  it("weicht beim Wechsel des Artikels der des neuen, eine eigene Angabe bleibt", () => {
    expect(wechsle("Garantie bis: 24 Monate", monitor)).toBe("Garantie bis: 12 Monate");
    expect(wechsle("Garantie bis: 24 Monate", { ...monitor, detail: "" })).toBe("");
    expect(wechsle("Garantie bis: 36 Monate", monitor)).toBe("Garantie bis: 36 Monate");
  });

  it("weicht beim Wechsel der Sprache der übersetzten, eine eigene Angabe bleibt", () => {
    const uebersetzt = (detail: string) => linesInLanguage([position({ detail })], [bisher], "de", "en")[0]!.detail;
    expect(uebersetzt("Garantie bis: 24 Monate")).toBe("Garantie bis: 24 months");
    expect(uebersetzt("Garantie bis: 36 Monate")).toBe("Garantie bis: 36 Monate");
  });
});

describe("Sprache wechseln", () => {
  it("übersetzt die Texte des Artikels trotz eingetragener Werte und behält sie, hin und zurück", () => {
    const [en] = linesInLanguage([position()], [notebook], "de", "en");
    expect(en).toMatchObject({ description: "Laptop 14 inch", detail: "16 GB RAM\nSeriennummer: A1" });
    expect(linesInLanguage([en!], [notebook], "en", "de")[0]).toMatchObject({ description: "Notebook 14 Zoll", detail: "16 GB\nSeriennummer: A1" });
  });
});

describe("Position und Katalog", () => {
  it("gleicht dem Artikel auch mit Werten, nicht mit einem anderen Text", () => {
    expect(wieArtikel(position(), notebook, "de")).toBe(true);
    expect(wieArtikel(position({ detail: "32 GB\nSeriennummer: A1" }), notebook, "de")).toBe(false);
    expect(wieArtikel(position({ itemNumber: "" }), notebook, "de")).toBe(false);
  });

  it("ein Artikel aus der Position übernimmt die Pflichtfelder, nicht die Werte", () => {
    expect(artikelAusPosition(position(), [notebook])).toEqual({ detail: "16 GB", requiredFields: ["Seriennummer", "Garantie bis"] });
    expect(artikelAusPosition(position({ itemNumber: "" }), [notebook])).toEqual({ detail: "16 GB\nSeriennummer: A1", requiredFields: [] });
  });

  it("die duplizierte Position kommt ohne Werte, das Original behält sie", () => {
    const original = position({ key: 1 });
    expect(duplizierePositionOhneWerte([original], 1, 2, [notebook]).map(({ key, detail }) => [key, detail])).toEqual([
      [1, "16 GB\nSeriennummer: A1"],
      [2, "16 GB"],
    ]);
  });
});

describe("pflichtfeldFehler", () => {
  it("nennt je Position die Felder ohne Wert; Positionen ohne Pflichtfelder haben keinen Schlüssel", () => {
    const lines = [position({ key: 1 }), position({ key: 2, itemNumber: "" }), position({ key: 3, detail: "" })];
    expect(pflichtfeldFehler(lines, [notebook])).toEqual({
      [pflichtfeldSchluessel(1, 0)]: null,
      [pflichtfeldSchluessel(1, 1)]: "Garantie bis fehlt.",
      [pflichtfeldSchluessel(3, 0)]: "Seriennummer fehlt.",
      [pflichtfeldSchluessel(3, 1)]: "Garantie bis fehlt.",
    });
  });
});

describe("pflichtfelderDerVorlage", () => {
  const lines = [position({ key: 1, detail: "Garantie bis: 2028" })];
  it("verlangt die Angaben nur, wo die Vorlage aktiv ist und sofort festschreibt", () => {
    expect(pflichtfelderDerVorlage({ active: true, mode: "festschreiben" }, lines, [notebook])).toEqual({
      [pflichtfeldSchluessel(1, 0)]: "Seriennummer fehlt. Die Vorlage schreibt sofort fest und braucht die Angabe.",
      [pflichtfeldSchluessel(1, 1)]: null,
    });
    expect(pflichtfelderDerVorlage({ active: true, mode: "entwurf" }, lines, [notebook])).toEqual({});
    expect(pflichtfelderDerVorlage({ active: false, mode: "festschreiben" }, lines, [notebook])).toEqual({});
  });
});
