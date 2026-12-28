import { expect, type Page, test } from "@playwright/test";
import { SESSION } from "./daten.ts";
import { axeVerstoesse, type Kontakt, kontaktAnlegen } from "./einrichtung.ts";
import { gehe } from "./warten.ts";

/*
 * Karte „Bankverbindungen“ am Kontakt (#915, docs/kontakte.md#bankverbindungen): anlegen, eine andere bevorzugen, deaktivieren
 * und löschen. Eigener Kontakt, am Ende archiviert, weil die übrigen Tests von „mit-daten“ parallel laufen. „Im Kontakt
 * speichern“ steht am Beleg in belege-steuern-bank.spec.ts und an der Zahlung in bank-bestaetigen.spec.ts.
 */

test.use({ storageState: SESSION });

const KONTAKT: Kontakt = { name: "ZZZ Bankwechsel Beispiel GmbH", street: "Kaistraße 9", zip: "28195", city: "Bremen" };
const HAUSBANK = "DE89 3704 0044 0532 0130 00";
const ZWEITE = "DE02 1203 0000 0000 2020 51";

const karte = (page: Page) => page.getByRole("region", { name: "Bankverbindungen" });
const zeile = (page: Page, name: string) => karte(page).locator(".history-row").filter({ hasText: name });
const bevorzugt = (page: Page, name: string) => zeile(page, name).getByText("bevorzugt", { exact: true });

async function hinzufuegen(page: Page, iban: string, bezeichnung: string, alsBevorzugte = false) {
  await karte(page).getByRole("button", { name: "Bankverbindung hinzufügen" }).click();
  await karte(page).getByLabel("IBAN", { exact: true }).fill(iban);
  await karte(page).getByLabel("Bezeichnung (optional)").fill(bezeichnung);
  if (alsBevorzugte) await karte(page).getByRole("checkbox", { name: "Bevorzugt" }).check();
  await karte(page).getByRole("button", { name: "Bankverbindung anlegen" }).click();
}

test("Bankverbindungen am Kontakt anlegen, umstellen, deaktivieren und löschen", async ({ page }) => {
  await kontaktAnlegen(page, KONTAKT);
  await expect(karte(page)).toContainText("Noch keine Bankverbindung.");

  // Ohne gültige IBAN steht der Fehler am Feld, gespeichert wird nichts
  await hinzufuegen(page, "DE89 3704 0044 0532 0130 01", "Hausbank");
  await expect(karte(page).getByLabel("IBAN", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await karte(page).getByLabel("IBAN", { exact: true }).fill(HAUSBANK);
  await karte(page).getByRole("button", { name: "Bankverbindung anlegen" }).click();
  await expect(page.getByText("Bankverbindung hinzugefügt.")).toBeVisible();
  // Die erste ist von selbst bevorzugt; der Fokus steht auf ihrer Zeile
  await expect(bevorzugt(page, "Hausbank")).toBeVisible();
  await expect(zeile(page, "Hausbank")).toContainText(HAUSBANK);
  await expect(page.getByRole("button", { name: "Hausbank ändern" })).toBeFocused();

  await hinzufuegen(page, ZWEITE, "Factoring", true);
  await expect(bevorzugt(page, "Factoring")).toBeVisible();
  await expect(bevorzugt(page, "Hausbank")).toHaveCount(0);
  // Die bevorzugte lässt sich erst entfernen, wenn eine andere sie ablöst
  await expect(page.getByRole("button", { name: "Factoring deaktivieren" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Factoring löschen" })).toHaveCount(0);
  expect(await axeVerstoesse(page)).toEqual([]);

  await page.getByRole("button", { name: "Hausbank deaktivieren" }).click();
  await expect(page.getByText("Hausbank deaktiviert.")).toBeVisible();
  await expect(zeile(page, "Hausbank")).toContainText("deaktiviert");
  await page.getByRole("button", { name: "Hausbank aktivieren" }).click();
  await expect(page.getByText("Hausbank aktiviert.")).toBeVisible();

  await page.getByRole("button", { name: "Hausbank löschen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByText("Bankverbindung Hausbank gelöscht.")).toBeVisible();
  await expect(karte(page).locator(".history-row")).toHaveCount(1);

  // Alles steht nach dem Neuladen noch da, auch am schmalen Handy ohne waagrechtes Rollen
  await page.setViewportSize({ width: 320, height: 720 });
  await gehe(page, new URL(page.url()).pathname);
  await expect(zeile(page, "Factoring")).toContainText(ZWEITE);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  await page.getByRole("button", { name: "Archivieren" }).click();
  await expect(page.getByRole("button", { name: "Wiederherstellen" })).toBeVisible();
});
