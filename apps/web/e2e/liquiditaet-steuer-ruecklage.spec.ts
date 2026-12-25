import { expect, type Page, test } from "@playwright/test";
import { SESSION } from "./daten.ts";
import { axeVerstoesse } from "./einrichtung.ts";
import { HANDY } from "./kopfzeile.ts";
import { gehe } from "./warten.ts";

/*
 * Steuer-Rücklage auf der Seite Liquidität (#1629) mit den Daten aus dem Grundbestand: über die Schnellsuche finden,
 * Prozentsatz eintragen, Rechnung ansehen, am Handy ohne Scrollen, wieder entfernen.
 */

test.use({ storageState: SESSION });
// Der Prozentsatz gehört zu den Daten, die „mit-daten“ teilt: Die Tests ändern ihn nacheinander, afterAll entfernt ihn
test.describe.configure({ mode: "serial" });

const karte = (page: Page) => page.getByRole("region", { name: /^Steuer-Rücklage \d{4}$/ });

async function satzSpeichern(page: Page, satz: string) {
  await karte(page).getByLabel("Anteil vom Gewinn (%)").fill(satz);
  await karte(page).getByRole("button", { name: "Speichern", exact: true }).click();
}

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage({ storageState: SESSION });
  await gehe(page, "/auswertungen/liquiditaet");
  if ((await karte(page).getByLabel("Anteil vom Gewinn (%)").inputValue()) !== "") {
    await satzSpeichern(page, "");
    await expect(karte(page).getByText("Prozentsatz entfernt.")).toBeVisible();
  }
  await page.close();
});

test("Steuer-Rücklage: finden, Prozentsatz eintragen, Rechnung ansehen", async ({ page }) => {
  await gehe(page, "/");
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").fill("Steuerrücklage");
  await dialog.getByRole("option", { name: /Liquidität/ }).click();
  await expect(page).toHaveURL(/\/auswertungen\/liquiditaet$/);

  // Ohne Prozentsatz nur Erklärung und Feld
  await expect(karte(page)).toContainText("Haben berechnet die Einkommensteuer nicht und bucht hier nichts.");
  await expect(karte(page).getByRole("table")).toHaveCount(0);

  await satzSpeichern(page, "120");
  await expect(karte(page).getByLabel("Anteil vom Gewinn (%)")).toHaveAttribute("aria-invalid", "true");
  await expect(karte(page)).toContainText("Trag einen Prozentsatz von 0 bis 100 ein");

  await satzSpeichern(page, "32,5");
  await expect(karte(page).getByRole("status")).toHaveText(/^Prozentsatz gespeichert\. (Es fehlen|Gedeckt|Zurückzulegen: )/);
  const rechnung = karte(page).getByRole("table", { name: "Zurückzulegen" });
  await expect(rechnung.getByRole("rowheader", { name: "Davon 32,5" })).toBeVisible();
  await expect(rechnung.getByRole("rowheader", { name: /^Offene Umsatzsteuer bis / })).toBeVisible();
  await expect(rechnung.getByRole("row", { name: /^Zurückzulegen/ })).toContainText("€");
  expect(await axeVerstoesse(page)).toEqual([]);

  // Gespeichert, nicht nur angezeigt
  await gehe(page, "/auswertungen/liquiditaet");
  await expect(karte(page).getByLabel("Anteil vom Gewinn (%)")).toHaveValue("32,5");
});

test("Steuer-Rücklage am Handy: Die Tabelle passt ins Bild und füllt die Karte", async ({ page }) => {
  await page.setViewportSize(HANDY);
  await gehe(page, "/auswertungen/liquiditaet");
  await satzSpeichern(page, "30");
  const tabelle = karte(page).getByRole("table", { name: "Zurückzulegen" });
  await expect(tabelle.getByRole("rowheader", { name: "Davon 30" })).toBeVisible();
  const { inhalt, platz, rahmen } = await tabelle.evaluate((t) => ({ inhalt: t.scrollWidth, platz: t.clientWidth, rahmen: t.parentElement!.clientWidth }));
  expect(inhalt).toBeLessThanOrEqual(platz);
  expect(Math.abs(rahmen - platz)).toBeLessThanOrEqual(1);
  expect(await axeVerstoesse(page)).toEqual([]);

  await satzSpeichern(page, "");
  await expect(karte(page).getByText("Prozentsatz entfernt.")).toBeVisible();
  await expect(karte(page).getByRole("table")).toHaveCount(0);
});
