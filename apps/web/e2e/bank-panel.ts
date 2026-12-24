import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { abgearbeitet, warteAufSeite } from "./warten.ts";

/* Bedienung der Bankseite: Filtermenü über der Liste und die Wege am Hauptknopf im Panel „Zuordnung“ */

/** Knopf des Filtermenüs; sein Name nennt, was gilt, und die Zahl der Treffer („Filter: Offen · 3“) */
export const filterKnopf = (page: Page) => page.getByRole("button", { name: /^Filter: / });

/** Einen Filter an- oder abwählen */
export async function filtern(page: Page, name: string | RegExp) {
  await filterKnopf(page).click();
  await page.getByRole("menu", { name: "Filter" }).getByText(name, { exact: true }).click();
}

/** Zahl aller offenen Umsätze: steht unabhängig vom gewählten Filter am Punkt „Offen“ */
export async function erwarteOffen(page: Page, anzahl: number) {
  await expect(async () => {
    await filterKnopf(page).click();
    const punkt = page.getByRole("menuitemradio", { name: /^Offen · / });
    const text = await punkt.textContent({ timeout: 1_000 });
    await page.keyboard.press("Escape");
    expect(text).toBe(`Offen · ${anzahl}`);
  }).toPass();
}

/**
 * Einen Umsatz in der Liste anklicken und warten, bis er im Panel steht: Seine Details holt die Seite am Router vorbei
 * (`useUmsatzDetails` in routes/_app/bank.tsx). Bis sie da sind, zeigt das Panel den vorigen Umsatz, und nach
 * `warteAufSeite` allein kann der nächste Klick noch diesen treffen. Markiert ist immer die Zeile des Umsatzes im Panel.
 */
export async function umsatzWaehlen(zeile: Locator) {
  await zeile.click();
  await warteAufSeite(zeile.page());
  await expect(zeile).toContainClass("selected");
}

/** Einen Weg am Pfeil des Hauptknopfs wählen, etwa „Aufteilen“ */
export async function wegWaehlen(panel: Locator, name: string) {
  await panel.getByRole("button", { name: "Weitere Möglichkeiten", exact: true }).click();
  await panel.getByRole("menuitem", { name, exact: true }).click();
}

/** „Direkt buchen“, wenn das Formular dazu nicht schon offen steht */
export async function direktBuchen(panel: Locator) {
  const hauptknopf = panel.getByRole("button", { name: "Weitere Möglichkeiten", exact: true });
  await expect(hauptknopf).toBeVisible();
  if (!(await panel.getByLabel("Buchen als").isVisible())) await wegWaehlen(panel, "Direkt buchen");
}

/** Text hinter dem Fragezeichen am Vorschlag prüfen; danach ist er wieder zu, sonst liegt er über den Knöpfen */
export async function erwarteErklaerung(panel: Locator, ...texte: (string | RegExp)[]) {
  await panel.getByRole("button", { name: "Erklärung zu Vorschlag" }).click();
  const text = panel.getByRole("tooltip");
  await expect(text).toBeVisible();
  for (const t of texte) await expect(text).toContainText(t);
  await panel.page().keyboard.press("Escape");
  await expect(text).toBeHidden();
}

const serverfunktion = (url: URL) => url.pathname.startsWith("/_serverFn/");
const nennt = (url: URL, feld: string) => serverfunktion(url) && Boolean(url.searchParams.get("payload")?.includes(`"${feld}"`));
/** Der Abruf der Umsatzliste; nur er nennt die Sortierung */
export const listenabruf = (url: URL) => nennt(url, "sort");
/** Der Abruf der Details eines Umsatzes beim Wechsel */
export const detailabruf = (url: URL) => nennt(url, "umsatz") && !listenabruf(url);
/** Eine Buchung: Ihre Angaben stehen im Rumpf der Anfrage, nicht in der Adresse */
export const buchungsabruf = (url: URL) => serverfunktion(url) && !url.searchParams.has("payload");

/** Hält die Serverfunktionen an (`welche`, sonst alle), bis `freigeben` sie weiterlaufen lässt: So steht ein Wechsel, bis seine Antwort kommt */
export async function serverAnhalten(page: Page, welche = serverfunktion) {
  const wartend: Route[] = [];
  let halten = false;
  await page.route(welche, (route) => (halten ? void wartend.push(route) : route.continue()));
  return {
    anhalten: () => {
      halten = true;
    },
    wartet: async () => {
      await expect.poll(() => wartend.length).toBeGreaterThan(0);
      await abgearbeitet(page);
    },
    freigeben: async () => {
      halten = false;
      for (const route of wartend.splice(0)) await route.continue().catch(() => undefined);
    },
  };
}
