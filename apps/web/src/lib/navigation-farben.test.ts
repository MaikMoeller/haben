import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Schrift auf der Navigation kommt aus Variablen (DESIGN.md › Farben und Themes), damit eigenes CSS eines Betreibers sie überall
 * erreicht (#3279). Geprüft wird jede Regel, deren Selektor eine Klasse der Navigation nennt, in allen Stylesheets der App.
 */
const SRC = new URL("../", import.meta.url);
const DATEIEN = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".css"));
const NAVIGATION = /\.(?:nav|brand|firma-(?:dropdown|kachel|leer|liste|portal|suche|wechsler)|theme-(?:picker|sheet))(?![a-z0-9])/;
/** Die Schriftfarbe und die Variablen, über die das Blatt „Darstellung“ am Handy sie an seine Bauteile gibt */
const SCHRIFT = /(?:^|;)\s*(color|--(?:text|text-subtle|accent-text))\s*:([^;]+)/gi;
/** Erlaubt sind Variablen ohne Rückfallwert, vererbte Werte und Mischungen daraus; was übrig bleibt, ist eine feste Farbe */
const OHNE_FESTE_FARBE = /var\(--[\w-]+\)|color-mix\(in [\w-]+|\b(?:inherit|currentcolor|transparent|unset)\b|!important|[\d.]+%|[\s,()]/gi;

/** Feste Schriftfarben in den Regeln der Navigation, je Fund Datei, Selektor und Wert */
function festeSchriftfarben(datei: string, css: string): string[] {
  const regeln = css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g);
  return [...regeln].flatMap(([, selektor, inhalt]) =>
    NAVIGATION.test(selektor!)
      ? [...inhalt!.matchAll(SCHRIFT)]
          .map((treffer) => ({ name: treffer[1]!, wert: treffer[2]!.trim() }))
          .filter(({ wert }) => wert.replace(OHNE_FESTE_FARBE, "") !== "")
          .map(({ name, wert }) => `${datei}: ${selektor!.trim().replace(/\s+/g, " ")} { ${name}: ${wert} }`)
      : [],
  );
}

describe("Schriftfarben der Navigation", () => {
  it("stehen in keiner Regel fest, sondern kommen aus Variablen", () => {
    expect(DATEIEN).toEqual(expect.arrayContaining(["styles.css", "styles/firma-wechseln.css", "components/two-factor.css"]));
    expect(DATEIEN.flatMap((datei) => festeSchriftfarben(datei, readFileSync(new URL(datei, SRC), "utf8")))).toEqual([]);
  });

  it.each([
    [".nav-link:hover { color: #fff; }", "a.css: .nav-link:hover { color: #fff }"],
    ["@media (max-width: 860px) {\n  .nav-toggle { border: 0; color: white; }\n}", "a.css: .nav-toggle { color: white }"],
    [".card,\n.brand { color: rgb(255 255 255 / 0.9) }", "a.css: .card, .brand { color: rgb(255 255 255 / 0.9) }"],
    [".nav { color: var(--nav-text-strong, #fff); }", "a.css: .nav { color: var(--nav-text-strong, #fff) }"],
    [".nav { color: color-mix(in srgb, white 80%, transparent); }", "a.css: .nav { color: color-mix(in srgb, white 80%, transparent) }"],
    [".nav-link { COLOR: #fff; }", "a.css: .nav-link { COLOR: #fff }"],
    [".firma-leer { color : #000; }", "a.css: .firma-leer { color: #000 }"],
    [".firma-dropdown-knopf:hover { color: #fff; }", "a.css: .firma-dropdown-knopf:hover { color: #fff }"],
    [".theme-sheet-row { color: #fff; }", "a.css: .theme-sheet-row { color: #fff }"],
    [".option-sheet.nav-tone { --text: #fff; --text-subtle: var(--nav-text); }", "a.css: .option-sheet.nav-tone { --text: #fff }"],
  ])("der Wächter meldet Datei und Selektor: %s", (css, fund) => {
    expect(festeSchriftfarben("a.css", css)).toEqual([fund]);
  });

  it.each([
    ".nav-link { color: var(--nav-text); }",
    ".nav-version { color: inherit; background: #fff; border-color: #fff; }",
    ".nav { color: color-mix(in srgb, var(--nav-text) 55%, transparent); }",
    "/* .nav { color: #fff; } */ .navigation, .brandung { color: #fff; }",
  ])("und lässt stehen: %s", (css) => {
    expect(festeSchriftfarben("a.css", css)).toEqual([]);
  });
});
