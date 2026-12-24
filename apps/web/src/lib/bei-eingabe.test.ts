import type { FormEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beiEingabe } from "./bei-eingabe.ts";

/** Vitest läuft ohne DOM: `instanceof` fragt hier nur nach `tag` */
const element = (tag: string) => ({ [Symbol.hasInstance]: (ziel: { tag?: string }) => ziel.tag === tag });

/** Die Ereignisse in der Reihenfolge des Browsers; zurück kommt, bei welchen das Formular die Eingabe gemeldet bekommt */
function gemeldetBei(target: { tag: string; type?: string }): string[] {
  const bei: string[] = [];
  const { onInput, onChange } = beiEingabe((event) => bei.push(event.type));
  onInput({ type: "input", target } as unknown as FormEvent<HTMLFormElement>);
  onChange({ type: "change", target } as unknown as FormEvent<HTMLFormElement>);
  return bei;
}

describe("beiEingabe (#3857)", () => {
  beforeEach(() => {
    vi.stubGlobal("HTMLSelectElement", element("select"));
    vi.stubGlobal("HTMLInputElement", element("input"));
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["Auswahl", { tag: "select" }],
    ["Kontrollkästchen", { tag: "input", type: "checkbox" }],
    ["Optionsfeld", { tag: "input", type: "radio" }],
  ])("%s: erst bei change", (_, ziel) => {
    expect(gemeldetBei(ziel)).toEqual(["change"]);
  });

  it.each([
    ["Textfeld", { tag: "input", type: "text" }],
    ["Datum", { tag: "input", type: "date" }],
    ["Datei", { tag: "input", type: "file" }],
    ["Textbereich", { tag: "textarea" }],
  ])("%s: schon bei input", (_, ziel) => {
    expect(gemeldetBei(ziel)).toEqual(["input"]);
  });
});
