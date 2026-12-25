import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { SESSION, YEAR } from "./daten.ts";
import { axeVerstoesse } from "./einrichtung.ts";
import { HANDY } from "./kopfzeile.ts";
import { gehe } from "./warten.ts";

/*
 * Auswertungen › Kunden (#3181) mit den Rechnungen aus dem Grundbestand: freier Zeitraum, sortieren und filtern (auch per
 * Tastatur), von einer Zahl zu ihren Rechnungen, CSV mit denselben Zeilen. Wer als eingeschlafen gilt, prüfen
 * kundenstatus.test.ts und kunden.test.ts mit eigenen Rechnungen.
 */

test.use({ storageState: SESSION });

// Der Grundbestand rechnet ab heute zurück; Anfang Januar liegen seine Rechnungen im Vorjahr
const VON = `${YEAR - 1}-01-01`;
const BIS = `${YEAR}-12-31`;
const FREI = `/auswertungen/kunden?jahr=${YEAR}&zeitraum=frei&von=${VON}&bis=${BIS}`;

const tabelle = (page: Page) => page.getByRole("table", { name: "Rangliste" });
const namen = async (page: Page) => (await tabelle(page).getByRole("rowheader").allTextContents()).map((name) => name.trim());

test("Kunden: Von–bis wählen, sortieren und filtern; die Adresse behält alles", async ({ page }) => {
  await gehe(page, `/auswertungen/kunden?jahr=${YEAR}`);
  await page.getByLabel("Zeitraum", { exact: true }).selectOption("frei");
  const form = page.getByRole("form", { name: "Freier Zeitraum" });
  await form.getByLabel("Von").fill(VON);
  await form.getByLabel("Bis").fill(BIS);
  // Per Tastatur: Der Fokus bleibt auf dem Knopf, statt mit dem neuen Zeitraum verloren zu gehen
  await form.getByRole("button", { name: "Anzeigen" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Kunden 01.01.${YEAR - 1}–31.12.${YEAR}`);
  await expect(form.getByRole("button", { name: "Anzeigen" })).toBeFocused();
  await expect(tabelle(page).getByRole("columnheader", { name: /^Umsatz netto/ })).toHaveAttribute("aria-sort", "descending");

  // Sortieren per Tastatur, der zweite Druck dreht die Richtung
  const kopf = tabelle(page).getByRole("columnheader", { name: /^Kunde/ });
  await kopf.getByRole("link").focus();
  await page.keyboard.press("Enter");
  await expect(kopf).toHaveAttribute("aria-sort", "ascending");
  const auf = await namen(page);
  expect(auf.length).toBeGreaterThanOrEqual(3);
  expect(auf).toEqual(auf.toSorted((a, b) => a.localeCompare(b, "de")));
  await kopf.getByRole("link").focus();
  await page.keyboard.press("Enter");
  await expect(kopf).toHaveAttribute("aria-sort", "descending");
  expect(await namen(page)).toEqual(auf.toReversed());

  const filter = page.getByRole("search", { name: "Kunden filtern" });
  await filter.getByLabel("Kunden durchsuchen").fill("nordwerk");
  await expect(page).toHaveURL(/suche=nordwerk/);
  expect(await namen(page)).toEqual(["Nordwerk Software GmbH"]);
  await expect(filter.getByRole("status")).toHaveText(/^1 von \d+ Kunden$/);
  await expect(page.getByText(/^Gezeigte Kunden: /)).toBeVisible();
  await filter.getByRole("link", { name: "Wiederkehrend" }).click();
  await expect(page.getByText("Kein Kunde passt zu den Filtern.")).toBeVisible();
  await page.getByRole("link", { name: "Filter zurücksetzen" }).click();
  await expect(page).toHaveURL(/zeitraum=frei/);
  await expect(page).not.toHaveURL(/suche=|status=/);
  await expect(tabelle(page)).toBeVisible();
});

test("Kunden: ein Zeitraum, der nicht geht, meldet sich am Feld; Enter behält den Fokus, Zurück stellt die Felder zurück", async ({ page }) => {
  await gehe(page, FREI);
  const form = page.getByRole("form", { name: "Freier Zeitraum" });
  const von = form.getByLabel("Von");
  const bis = form.getByLabel("Bis");
  await bis.fill(`${YEAR - 2}-12-31`);
  await form.getByRole("button", { name: "Anzeigen" }).click();
  await expect(form.getByRole("alert")).toHaveText("Bis liegt vor Von.");
  await expect(bis).toHaveAccessibleDescription(/Bis liegt vor Von\./);
  await von.fill(`${YEAR - 3}-12-31`);
  await bis.fill(BIS);
  await form.getByRole("button", { name: "Anzeigen" }).click();
  await expect(form.getByRole("alert")).toHaveText("Höchstens 3 Kalenderjahre.");
  await expect(bis).toHaveAccessibleDescription(/Höchstens 3 Kalenderjahre\./);
  await expect(page).toHaveURL(new RegExp(`von=${VON}`));

  // Die Meldung geht, sobald das geänderte Feld verlassen ist
  await von.fill(`${YEAR}-01-01`);
  await von.press("Tab");
  await expect(form.getByRole("alert")).toHaveCount(0);
  await expect(bis).not.toHaveAccessibleDescription(/Kalenderjahre/);
  await von.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Kunden ${YEAR}`);
  await expect(von).toBeFocused();

  // Zurück und Vorwärts: Die Felder zeigen den Zeitraum der Adresse, auch nach einer Meldung oder einem Text, der kein Datum ist
  await bis.fill(`${YEAR - 2}-12-31`);
  await form.getByRole("button", { name: "Anzeigen" }).click();
  await expect(form.getByRole("alert")).toHaveText("Bis liegt vor Von.");
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Kunden 01.01.${YEAR - 1}–31.12.${YEAR}`);
  await expect(von).toHaveValue(`01.01.${YEAR - 1}`);
  await expect(bis).toHaveValue(`31.12.${YEAR}`);
  await expect(form.getByRole("alert")).toHaveCount(0);
  await bis.fill("abc");
  await page.goForward();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Kunden ${YEAR}`);
  await expect(von).toHaveValue(`01.01.${YEAR}`);
  await expect(bis).toHaveValue(`31.12.${YEAR}`);
});

test("Kunden: der Server rechnet mit der gewählten Schwelle", async ({ page }) => {
  await gehe(page, FREI);
  await expect(page.getByText(/seit mehr als 3 Monaten keine mehr/)).toBeVisible();
  await page.getByLabel("Eingeschlafen nach").selectOption("6");
  await expect(page).toHaveURL(/schwelle=6/);
  await expect(page.getByText(/seit mehr als 6 Monaten keine mehr/)).toBeVisible();
});

test("Kunden: eine Zahl öffnet ihre Rechnungen, die Summe ist die Zahl", async ({ page }) => {
  await gehe(page, FREI);
  const zahl = tabelle(page).getByRole("row").filter({ hasText: "Nordwerk Software GmbH" }).getByRole("cell").first().getByRole("link");
  const umsatz = (await zahl.textContent())!;
  await zahl.click();
  await expect(zahl).toHaveAttribute("aria-expanded", "true");
  await expect(zahl).not.toHaveAttribute("aria-current");
  const details = page.getByRole("region", { name: /^Umsatz · Nordwerk Software GmbH/ });
  await expect(details.getByRole("row", { name: /^Summe/ })).toContainText(umsatz);
  // Die offene Zahl trägt eine Kontur; blendet der Filter ihren Kunden aus, gehen ihre Rechnungen mit
  await expect(zahl.locator("..")).toHaveCSS("outline-style", "solid");
  const suche = page.getByLabel("Kunden durchsuchen");
  await suche.fill("gibt es nicht");
  await expect(page.getByText("Kein Kunde passt zu den Filtern.")).toBeVisible();
  await expect(details).toHaveCount(0);
  await suche.fill("");
  await expect(details).toBeVisible();
  await details
    .getByRole("link", { name: /^Rechnung / })
    .first()
    .click();
  await expect(page).toHaveURL(/\/rechnungen\/[0-9a-f-]{36}$/);
});

test("Kunden: die CSV hat dieselben Zeilen in derselben Reihenfolge wie die Tabelle", async ({ page, request }) => {
  await gehe(page, `${FREI}&sort=name&dir=ab&suche=gmbh`);
  const gezeigt = await namen(page);
  expect(gezeigt.length).toBeGreaterThanOrEqual(2);
  const laden = page.waitForEvent("download");
  await page.getByRole("link", { name: "CSV", exact: true }).click();
  const datei = await laden;
  expect(datei.suggestedFilename()).toMatch(new RegExp(`^Kunden-${VON}-bis-${BIS}-.+\\.csv$`));
  const zeilen = (await readFile(await datei.path(), "utf8")).trimEnd().split("\r\n");
  expect(zeilen.slice(1).map((z) => z.split(";")[0])).toEqual(gezeigt);

  expect((await request.get("/api/auswertungen/kunden/pdf")).status()).toBe(404);
  expect((await request.get("/api/auswertungen/kunden/csv?schwelle=0")).status()).toBe(404);
  expect((await request.get("/api/auswertungen/kunden/csv?zeitraum=frei&von=2026-05-01&bis=2026-01-01")).status()).toBe(400);
});

const passtInDieBreite = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test("Kunden: am Rechner stehen alle Spalten samt Status ohne Scrollen da", async ({ page }) => {
  // Schmaler als die üblichen 1280 px: Der Grundbestand hat nur kleine Beträge und kurze Status, größere brauchen den Rest
  await page.setViewportSize({ width: 1200, height: 900 });
  await gehe(page, FREI);
  await expect(tabelle(page)).toBeVisible();
  // Nur wenn die Tabelle breiter als die Karte ist, wird der Rahmen zum benannten Bereich (ScrollBox)
  await expect(page.getByRole("region", { name: "Tabelle der Rangliste" })).toHaveCount(0);
  expect(await passtInDieBreite(page)).toBe(true);
});

test("Kunden am Handy: keine Verstöße, die Seite scrollt nicht seitlich, die Tabelle ist per Tastatur erreichbar", async ({ page }) => {
  await page.setViewportSize(HANDY);
  await gehe(page, FREI);
  await tabelle(page).getByRole("row").filter({ hasText: "Nordwerk Software GmbH" }).getByRole("cell").first().getByRole("link").click();
  await expect(page.getByRole("region", { name: /^Umsatz · Nordwerk/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Tabelle der Rangliste" })).toHaveAttribute("tabindex", "0");
  expect(await passtInDieBreite(page)).toBe(true);
  expect(await axeVerstoesse(page)).toEqual([]);
});
