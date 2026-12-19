import { expect, type Locator } from "@playwright/test";

/*
 * Hinweise, die der Screenreader ansagt, weil sie nach einer Auswahl oder einer Änderung an einem anderen Feld erscheinen
 * (#3156, DESIGN.md › Felder: `announceHint`, dazu `VatTerritoryHint`): Der Platz steht leer mit `aria-live` im DOM, bevor
 * ein Hinweis kommt, denn eine Live-Region, die erst mit ihrem Text entsteht, sagt er nicht sicher an. Mit einem echten
 * Screenreader prüft das kein Test; hier nur DOM und Barrierefreiheitsbaum von Chromium.
 */

/** Der Platz für den Hinweis eines Felds mit announceHint; `feld` ist das Eingabefeld oder der Knopf einer Auswahl */
export const hinweisPlatz = (feld: Locator): Locator => feld.page().locator(".field").filter({ has: feld }).locator(":scope > .field-hint[aria-live]");

/**
 * `aktion` lässt den Hinweis `text` in `platz` erscheinen, der vorher leer dastand (oder `vorher` zeigte, wenn das Feld
 * schon einen Hinweis hat), und zwar im selben Knoten; die Felder in `beschrieben` tragen ihn erst danach als Beschreibung
 */
export async function hinweisErscheint(
  platz: Locator,
  aktion: () => Promise<void>,
  text: RegExp,
  beschrieben: Locator[],
  vorher: string | RegExp = "",
): Promise<void> {
  await expect(platz).toHaveText(vorher);
  await expect(platz).toHaveAttribute("aria-live", "polite");
  for (const feld of beschrieben) await expect(feld).not.toHaveAccessibleDescription(text);
  // Eine Marke am Knoten: Ersetzt die Seite ihn durch einen neuen, fehlt sie danach
  await platz.evaluate((el) => el.setAttribute("data-e2e-vorher", ""));
  await aktion();
  await expect(platz).toHaveText(text);
  await expect(platz).toHaveAttribute("data-e2e-vorher", "");
  for (const feld of beschrieben) await expect(feld).toHaveAccessibleDescription(text);
}

/** Leer nimmt der Platz keinen Raum, am Desktop wie am Handy: Ohne ihn (`display: none`) wäre sein Bereich gleich hoch */
export async function leerOhneAbstand(platz: Locator): Promise<void> {
  const page = platz.page();
  const fenster = page.viewportSize()!;
  for (const groesse of [fenster, { width: 375, height: 812 }]) {
    await page.setViewportSize(groesse);
    await expect(platz).toHaveText("");
    const hoehe = await platz.evaluate((el) => {
      const bereich = el.parentElement!;
      const mit = bereich.getBoundingClientRect().height;
      (el as HTMLElement).style.display = "none";
      const ohne = bereich.getBoundingClientRect().height;
      (el as HTMLElement).style.display = "";
      return { mit, ohne };
    });
    expect(hoehe.mit, `${groesse.width} px breit`).toBe(hoehe.ohne);
  }
  await page.setViewportSize(fenster);
}
