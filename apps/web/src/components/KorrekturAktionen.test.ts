import type { Belegart } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KorrekturAktionen } from "./KorrekturAktionen.tsx";

const render = ({ busy = false, schlussrechnung = false, problem = "", gesperrt = null as string | null, art = null as Belegart } = {}) =>
  renderToStaticMarkup(
    createElement(KorrekturAktionen, {
      art,
      busy,
      positionen: [],
      waehrung: "EUR",
      preise: "netto",
      gesperrt,
      rest: schlussrechnung ? { gross: 70000, problem: problem || null } : null,
      onCancel: () => {},
      onCorrect: () => {},
    }),
  );

/** Knopf mit Namen und der Text, auf den sein aria-describedby zeigt */
function knopf(html: string, name: string) {
  const button = new RegExp(`<button([^>]*)>${name}</button>`).exec(html);
  const id = /aria-describedby="([^"]+)"/.exec(button?.[1] ?? "")?.[1];
  const text = id ? new RegExp(`id="${id}"[^>]*>([^<]*)<`).exec(html)?.[1] : undefined;
  return { gefunden: button !== null, text };
}

describe("Korrigieren einer festgeschriebenen Rechnung", () => {
  it("behält die Namen der Knöpfe", () => {
    const html = render();
    expect(knopf(html, "Stornieren").gefunden).toBe(true);
    expect(knopf(html, "Rechnungskorrektur anlegen").gefunden).toBe(true);
  });

  it("erklärt jeden Knopf unter ihm und verbindet den Text mit dem Knopf", () => {
    const html = render();
    expect(knopf(html, "Stornieren").text).toMatch(/^Hebt die Rechnung ganz auf.*Korrekturen werden mit storniert/);
    // Das Papierstorno einer Schlussrechnung im Bilanzverfahren und einer Anzahlungsanforderung bucht nichts (advance-invoice.ts)
    expect(knopf(html, "Stornieren").text).not.toMatch(/gebucht/);
    expect(knopf(html, "Rechnungskorrektur anlegen").text).toMatch(/^Mindert den Betrag.*unbezahlte Rechnung ganz aufzuheben.*Storno/);
  });

  it("sperrt die Korrektur mit Grund, das Storno bleibt frei (#1664)", () => {
    const html = render({ gesperrt: "Noch nicht möglich." });
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Rechnungskorrektur anlegen/);
    expect(knopf(html, "Rechnungskorrektur anlegen").text).toBe("Noch nicht möglich.");
    expect(html).not.toMatch(/<button[^>]* disabled=""[^>]*>Stornieren/);
  });

  it("nennt eine erhaltene Gutschrift auch in den Erklärungen (#3744)", () => {
    const html = render({ art: "gutschrift" });
    expect(knopf(html, "Stornieren").text).toMatch(/^Hebt die Gutschrift ganz auf: Es entsteht eine Stornorechnung/);
    expect(knopf(html, "Rechnungskorrektur anlegen").text).toContain("eine unbezahlte Gutschrift ganz aufzuheben");
  });

  it("erklärt vor einer Korrektur der Schlussrechnung den Rest und die Abschläge", () => {
    const { text } = knopf(render({ schlussrechnung: true }), "Rechnungskorrektur anlegen");
    expect(text).toContain("Die Abschläge bleiben abgezogen");
    expect(text).toContain("gesamten Restbetrag");
    expect(text).not.toContain("Storno");
  });

  it("erklärt die Sperre auch am Knopf, wenn der gesamte Rest nicht korrigierbar ist", () => {
    const problem = "Ein Teil ist ausgebucht.";
    const html = render({ schlussrechnung: true, problem });
    expect(knopf(html, "Rechnungskorrektur anlegen").text).toContain(problem);
    expect(html).toContain("Weitere Korrekturmöglichkeiten");
  });

  it("sperrt beide Knöpfe, solange etwas läuft, und lässt die Erklärung stehen", () => {
    const html = render({ busy: true });
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(knopf(html, "Stornieren").text).toBeDefined();
  });
});
