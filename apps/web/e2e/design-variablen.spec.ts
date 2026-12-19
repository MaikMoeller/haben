import { expect, type Locator, type Page, test } from "@playwright/test";
import { THEMES, type ThemeId } from "../src/lib/theme.ts";
import { testStylesheet } from "./test-stylesheet.ts";
import { gehe } from "./warten.ts";

/**
 * Die Design-Variablen stehen in einer Ebene (`@layer tokens` in styles.css, DESIGN.md › Farben und Themes): Eine danach
 * geladene Datei ohne Ebene gewinnt in jeder Farbe, ohne deren Selektoren nachzubauen (#3278). Die Anmeldeseite lädt
 * styles.css auch ohne Daten.
 */
const EIGENE = {
  light: { "--accent": "#010203", "--ground": "#fefdfc" },
  dark: { "--accent": "#fcfdfe", "--ground": "#030201" },
} as const;
const regel = (selektor: string, werte: Record<string, string>) =>
  `${selektor} { ${Object.entries(werte)
    .map(([name, wert]) => `${name}: ${wert};`)
    .join(" ")} }`;

/** Die Anmeldeseite in Farbe und Modus; gibt das Wurzelelement zurück */
async function seiteIn(page: Page, theme: ThemeId, mode: "light" | "dark"): Promise<Locator> {
  await gehe(page, "/login");
  const html = page.locator("html");
  await html.evaluate((el, wahl) => Object.assign(el.dataset, wahl), { theme, mode });
  return html;
}

for (const { id, label } of THEMES)
  for (const mode of ["light", "dark"] as const) {
    const modus = mode === "dark" ? "dunkel" : "hell";

    test(`${label} ${modus}: color-scheme folgt dem Modus, eigenes CSS ohne Ebene setzt --accent und --ground`, async ({ page }) => {
      const html = await seiteIn(page, id, mode);
      // Stünde `color-scheme: light` neben der Ebene, zeichnete der Browser Datumswähler und Listen auch im dunklen Modus hell
      await expect(html).toHaveCSS("color-scheme", mode);
      const werte = () =>
        html.evaluate((el, namen) => Object.fromEntries(namen.map((name) => [name, getComputedStyle(el).getPropertyValue(name)])), Object.keys(EIGENE[mode]));
      const abWerk = await werte();
      for (const [name, wert] of Object.entries(EIGENE[mode])) expect(abWerk[name], `${name} ab Werk`).not.toBe(wert);

      await testStylesheet(page, `${regel(":root", EIGENE.light)}\n${regel('[data-mode="dark"]', EIGENE.dark)}`);

      expect(await werte()).toEqual(EIGENE[mode]);
    });
  }
