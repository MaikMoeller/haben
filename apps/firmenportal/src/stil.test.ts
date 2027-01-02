import { readFileSync } from "node:fs";
import { contrast } from "@haben/core";
import { describe, expect, it } from "vitest";
import { STIL } from "./stil.ts";

/*
 * Nicht-Text-Kontrast im Firmenportal (WCAG 2.2, 1.4.11, #2234): Das Suchfeld erkennt man nur an seinem Rahmen, der
 * braucht hell und dunkel 3 : 1 gegen die Karte (--surface), ungerundet verglichen. Wie theme-kontrast.test.ts in Haben,
 * direkt an den Tokens in STIL.
 */

const css = STIL.replace(/\/\*[\s\S]*?\*\//g, "");

/** Die Deklarationen des ersten Blocks mit genau diesem Selektor ab `ab`, Tokens wie Eigenschaften */
function block(selektor: string, ab = 0): Record<string, string> {
  const start = css.indexOf(`${selektor} {`, ab);
  if (start < 0) throw new Error(`${selektor} fehlt in STIL`);
  const offen = css.indexOf("{", start) + 1;
  const text = css.slice(offen, css.indexOf("}", offen));
  return Object.fromEntries([...text.matchAll(/([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

const hell = block(":root");
const dunkel = { ...hell, ...block(":root", css.indexOf("@media (prefers-color-scheme: dark)")) };

describe("Nicht-Text-Kontrast im Firmenportal (WCAG 1.4.11)", () => {
  it.each([
    ["hell", hell],
    ["dunkel", dunkel],
  ])("%s: Rahmen des Suchfelds und Fokusring mindestens 3 : 1 auf --surface", (_modus, t) => {
    expect(contrast(t["--control-border-color"]!, t["--surface"]!)).toBeGreaterThanOrEqual(3);
    expect(contrast(t["--accent"]!, t["--surface"]!)).toBeGreaterThanOrEqual(3);
  });

  it.each([
    ["hell", hell],
    ["dunkel", dunkel],
  ])("%s: Angaben zu Rechnungen und Fristen mindestens 4,5 : 1, auch beim Überfahren der Zeile (#4220)", (_modus, t) => {
    const flaechen = [t["--surface"]!, t[/var\((--[\w-]+)\)/.exec(t["--firma-hover"]!)![1]!]!];
    for (const flaeche of flaechen) {
      expect(contrast(t["--warning-text"]!, flaeche)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t["--text-subtle"]!, flaeche)).toBeGreaterThanOrEqual(4.5);
    }
  });

  // Die Portalseiten laden styles.css nicht, die Anteile stehen deshalb ein zweites Mal hier (#4540)
  it("mischt die Töne des Akzents mit denselben Anteilen wie Haben", () => {
    const haben = readFileSync(new URL("../../web/src/styles.css", import.meta.url), "utf8");
    const toene = (text: string) => [...text.matchAll(/--accent-(?:hover|text|surface): color-mix\([^;]+;/g)].map((m) => m[0]);
    const [, habenHell, habenDunkel] = /@layer tokens \{\n {2}:root \{([^}]*)\}[\s\S]*?\n {2}\[data-mode="dark"\] \{([^}]*)\}/.exec(haben)!;
    expect(toene(css)).toEqual([...toene(habenHell!), ...toene(habenDunkel!)]);
    expect(toene(css)).toHaveLength(6);
  });

  it("liest hell und dunkel getrennt: Karte weiß und #1a1a1d", () => {
    expect([hell["--surface"], dunkel["--surface"]]).toEqual(["#ffffff", "#1a1a1d"]);
  });

  it("das Suchfeld nimmt --control-border-color, die Knöpfe behalten --border-color", () => {
    expect(block(".suche input").border).toBe("1px solid var(--control-border-color)");
    expect(block(".btn").border).toBe("1px solid var(--border-color)");
  });
});
