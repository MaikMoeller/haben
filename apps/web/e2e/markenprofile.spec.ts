import { expect, type Page, test } from "@playwright/test";
import { SESSION } from "./daten.ts";
import { kundeWaehlen, weitereAngabenOeffnen } from "./einrichtung.ts";
import { gehe } from "./warten.ts";
import { pickOption } from "./pick-option.ts";

/*
 * Markenprofile (#245, docs/beleggestaltung.md#markenprofile): unter Einstellungen › Beleggestaltung ein zweites Profil
 * anlegen, seine Gestaltung bearbeiten, am Kontakt wählen; der Rechnungseditor schlägt es für diesen Kunden vor, für einen
 * anderen das Standardprofil. Am Ende gelöscht, damit die übrigen Tests von „mit-daten“ den Grundbestand sehen. Was auf
 * dem Beleg und in der E-Rechnung steht, prüft rechnungen/markenprofil-beleg.test.ts.
 */

test.use({ storageState: SESSION });
test.describe.configure({ mode: "serial" });

const NAME = "Studio";

const karte = (page: Page) => page.getByRole("region", { name: "Markenprofile" });

async function kontaktOeffnen(page: Page) {
  await gehe(page, "/kontakte");
  await page
    .getByRole("link", { name: /Nordwerk Software GmbH/ })
    .first()
    .click();
  await expect(page.getByRole("form", { name: "Kontakt" })).toBeVisible();
  await weitereAngabenOeffnen(page);
}

/** Löscht das Profil über die Karte, mit Rückfrage */
async function loeschen(page: Page) {
  await gehe(page, "/einstellungen?bereich=gestaltung");
  await karte(page)
    .getByRole("button", { name: `${NAME} löschen` })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByText(`Markenprofil „${NAME}“ gelöscht.`)).toBeVisible();
}

test("Markenprofil anlegen, seine Gestaltung wählen, am Kontakt bevorzugen, im Rechnungsentwurf vorbelegt und löschen", async ({ page }) => {
  // Mit nur einem Profil bleibt alles wie bisher: keine Auswahl im Editor und am Kontakt
  await gehe(page, "/rechnungen/neu");
  await expect(page.getByLabel("Markenprofil", { exact: true })).toHaveCount(0);
  await gehe(page, "/einstellungen?bereich=gestaltung");
  await expect(karte(page).getByLabel("Gestaltung bearbeiten für", { exact: true })).toHaveCount(0);

  await karte(page).getByRole("button", { name: "Markenprofil hinzufügen" }).click();
  const formular = page.getByRole("form", { name: "Neues Markenprofil" });
  await formular.getByRole("button", { name: "Markenprofil anlegen" }).click();
  await expect(formular.getByLabel("Name")).toHaveAttribute("aria-invalid", "true");
  await formular.getByLabel("Name").fill(NAME);
  await formular.getByLabel("Marke").fill("Muster Studio");
  await formular.getByLabel("E-Mail").fill("hallo@studio.example");
  await formular.getByLabel("Website").fill("studio.example");
  await formular.getByRole("button", { name: "Markenprofil anlegen" }).click();
  await expect(page.getByText(`Markenprofil „${NAME}“ angelegt.`, { exact: false })).toBeVisible();
  // Die Karten darunter gehören jetzt zum neuen Profil
  await expect(page).toHaveURL(/profil=[0-9a-f-]{36}/);
  const wahl = karte(page).getByLabel("Gestaltung bearbeiten für", { exact: true });
  await expect(wahl).toHaveText(NAME);
  await pickOption(wahl, "Standard (Standard)");
  await expect(page).not.toHaveURL(/profil=/);

  await kontaktOeffnen(page);
  await pickOption(page.getByLabel("Markenprofil", { exact: true }), NAME);
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText(/Gespeichert/)).toBeVisible();

  await gehe(page, "/rechnungen/neu");
  const auswahl = page.getByLabel("Markenprofil", { exact: true });
  await expect(auswahl).toHaveText("Standard (Standard)");
  await kundeWaehlen(page, "Nordwerk Software GmbH · Hamburg");
  await expect(auswahl).toHaveText(NAME);
  await kundeWaehlen(page, "Rheinpixel GmbH · Köln");
  await expect(auswahl).toHaveText("Standard (Standard)");

  // Gelöscht: der Kontakt nimmt wieder das Standardprofil, und mit einem Profil steht kein Feld mehr da
  await loeschen(page);
  await kontaktOeffnen(page);
  await expect(page.getByLabel("Markenprofil", { exact: true })).toHaveCount(0);
});

test.afterAll(async ({ browser }) => {
  // Falls der Test vor dem Löschen abbrach
  const page = await browser.newPage({ storageState: SESSION });
  await gehe(page, "/einstellungen?bereich=gestaltung");
  if (
    await karte(page)
      .getByRole("button", { name: `${NAME} löschen` })
      .count()
  )
    await loeschen(page);
  await page.close();
});
