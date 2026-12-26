import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyLine, type LineState } from "../lib/editor-lines.ts";
import { ArbeitskostenZelle, kostenPatch, kostenWahl } from "./ArbeitskostenField.tsx";

/* Auswahl nach § 35a EStG an einer Position: Material, ein Teil als Arbeit oder die ganze Position (#712, #3620) */

const zeile = (patch: Partial<LineState>): LineState => ({ ...emptyLine("Stk.", 1900), ...patch });
const zelle = (patch: Partial<LineState>, error?: string) =>
  renderToStaticMarkup(createElement(ArbeitskostenZelle, { nummer: "2", line: zeile(patch), error, onChange: () => undefined }));
const feld = (html: string) => html.match(/<input[^>]*aria-label="Arbeitsanteil Position 2, Prozent oder Betrag je Einheit"[^>]*>/)?.[0];

describe("Kosten nach § 35a EStG an der Position (#3620)", () => {
  it("zeigt das Feld für den Anteil nur bei „Teils Arbeit“, mit dem gespeicherten Wert", () => {
    expect(zelle({})).toContain("Material und Sonstiges");
    expect(feld(zelle({}))).toBeUndefined();
    expect(zelle({ arbeitskosten: true })).toContain("Arbeit, Maschinen, Fahrt");
    expect(feld(zelle({ arbeitskosten: true }))).toBeUndefined();
    const teils = zelle({ arbeitskosten: true, arbeitsanteil: "60 %" });
    expect(teils).toContain("Teils Arbeit");
    expect(feld(teils)).toContain('value="60 %"');
  });

  it("nennt am Feld, dass ein Betrag je Einheit gilt, anders als beim Rabatt daneben", () => {
    const hinweis = "Prozent oder Betrag je Einheit";
    const html = zelle({ arbeitskosten: true, arbeitsanteil: "" });
    const id = feld(html)!.match(/aria-describedby="([^"]+)"/)![1]!;
    expect(html).toContain(`<span id="${id}" class="field-hint">${hinweis}</span>`);
    expect(zelle({ arbeitskosten: true })).not.toContain(hinweis);
  });

  it("meldet einen Fehler am Feld für den Anteil, nicht an der Auswahl", () => {
    const html = zelle({ arbeitskosten: true, arbeitsanteil: "" }, "Arbeitsanteil fehlt.");
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(1);
    expect(feld(html)).toContain('aria-invalid="true"');
    const [id] = feld(html)!
      .match(/aria-describedby="([^"]+)"/)![1]!
      .split(" ");
    expect(html).toContain(`<span id="${id}" class="field-error">Arbeitsanteil fehlt.</span>`);
  });

  it("ordnet Kennzeichen und Anteil der Auswahl zu und zurück", () => {
    for (const wahl of ["nein", "teils", "ja"] as const) expect(kostenWahl(zeile(kostenPatch(wahl)))).toBe(wahl);
    expect(kostenPatch("nein")).toEqual({ arbeitskosten: false, arbeitsanteil: null });
    expect(kostenPatch("teils")).toEqual({ arbeitskosten: true, arbeitsanteil: "" });
    expect(kostenPatch("ja")).toEqual({ arbeitskosten: true, arbeitsanteil: null });
  });
});
