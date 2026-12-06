import { groupedQuoteLineNumbers } from "@haben/core";
import { describe, expect, it } from "vitest";
import { duplizierenAktion, DuplizierenGrenze } from "../components/LineLayout.tsx";
import { editorPositionDuplizieren, emptyLine, type LineState } from "./editor-lines.ts";

const position = (description: string, fields: Partial<LineState> = {}): LineState => ({
  ...emptyLine("Std.", 1900),
  description,
  ...fields,
});

const duplizieren = (lines: LineState[], key: number) => editorPositionDuplizieren(key)(lines);

describe("Position duplizieren", () => {
  it("kopiert alle fachlichen Felder mit neuen Schlüsseln und unabhängig vom Original", () => {
    const original = position("Beratung", {
      detail: "Vor Ort\nmit Bericht",
      itemNumber: "B-12",
      quantity: "1,5",
      unit: "Tag",
      unitPrice: "200,00",
      taxRate: 700,
      discount: "10 %",
      arbeitskosten: true,
      hidePrice: true,
    });
    const lines = duplizieren(duplizieren([original], original.key), original.key);
    expect(lines).toHaveLength(3);
    expect(new Set(lines.map((line) => line.key)).size).toBe(3);
    for (const kopie of lines.slice(1)) {
      expect(kopie).not.toBe(original);
      expect(kopie).toEqual({ ...original, key: kopie.key });
    }
    lines[1]!.description = "Konzept";
    expect(lines.map((line) => line.description)).toEqual(["Beratung", "Konzept", "Beratung"]);
  });

  it("fügt die Kopie in dieselbe Gruppe ein und behält Überschrift und Zwischensumme je einmal", () => {
    const original = position("Beratung", { heading: "Paket", subtotalAfter: true });
    const danach = position("Anfahrt");
    const lines = duplizieren([original, danach], original.key);
    expect(lines.map(({ description, heading, subtotalAfter }) => [description, heading, subtotalAfter])).toEqual([
      ["Beratung", "Paket", false],
      ["Beratung", null, true],
      ["Anfahrt", null, false],
    ]);
    expect(original.subtotalAfter).toBe(true);
    expect(groupedQuoteLineNumbers(lines, true)).toEqual(["1.1", "1.2", "2"]);
  });

  it("behält Alternativen bei ihrer Hauptposition und optionale Kopien optional", () => {
    const haupt = position("Standard", { heading: "Paket" });
    const alternative = position("Variante", { kind: "alternative", subtotalAfter: true });
    const optional = position("Bericht", { kind: "optional" });
    const mitHauptkopie = duplizieren([haupt, alternative, optional], haupt.key);
    const mitAlternative = duplizieren(mitHauptkopie, alternative.key);
    const lines = duplizieren(mitAlternative, optional.key);
    expect(lines.map(({ description, kind, subtotalAfter }) => [description, kind, subtotalAfter])).toEqual([
      ["Standard", null, false],
      ["Variante", "alternative", false],
      ["Variante", "alternative", false],
      ["Standard", null, true],
      ["Bericht", "optional", false],
      ["Bericht", "optional", false],
    ]);
    expect(groupedQuoteLineNumbers(lines, true)).toEqual(["1.1", "1.1a", "1.1b", "1.2", "2", "3"]);
  });

  it("fügt vor dem Original ein, wenn seine Zwischensumme vor einer Alternative liegt", () => {
    const haupt = position("Standard", { heading: "Paket", subtotalAfter: true });
    const alternative = position("Variante", { kind: "alternative" });
    const lines = duplizieren([haupt, alternative], haupt.key);
    expect(lines.map(({ heading, subtotalAfter }) => [heading, subtotalAfter])).toEqual([
      ["Paket", false],
      [null, true],
      [null, false],
    ]);
    expect(lines[1]!.key).toBe(haupt.key);
    expect(groupedQuoteLineNumbers(lines, true)).toEqual(["1.1", "1.2", "1.2a"]);
  });

  it("lässt die Liste stehen, wenn die ausgewählte Position inzwischen fehlt", () => {
    const lines = [position("Beratung")];
    expect(duplizieren(lines, -1)).toBe(lines);
  });

  it("verwendet bei erneutem Aufruf desselben State-Updaters denselben Schlüssel", () => {
    const original = position("Beratung");
    const kopieren = editorPositionDuplizieren(original.key);
    expect(kopieren([original])[1]!.key).toBe(kopieren([original])[1]!.key);
  });

  it("erreicht die Speichergrenze mit 200 Positionen und sperrt dann die Aktion", () => {
    const lines = Array.from({ length: 199 }, () => position("Beratung"));
    expect(duplizierenAktion(lines.length, () => {}).disabled).toBe(false);
    const voll = duplizieren(lines, lines[0]!.key);
    expect(voll).toHaveLength(200);
    const hinweis = DuplizierenGrenze({ anzahl: voll.length });
    expect(hinweis?.props).toMatchObject({ id: "duplizieren-positionsgrenze" });
    expect(duplizierenAktion(voll.length, () => {})).toMatchObject({ disabled: true, beschreibung: hinweis?.props.id });
    expect(duplizieren(voll, voll[0]!.key)).toBe(voll);
  });
});
