import { expect, type Page, test } from "@playwright/test";
import { SESSION } from "./daten.ts";
import { kundeWaehlen, weitereAngabenOeffnen } from "./einrichtung.ts";
import { gehe, mitServerAufrufen } from "./warten.ts";
import { pickOption } from "./pick-option.ts";

/*
 * Markenprofile (#245, docs/beleggestaltung.md#markenprofile): unter Einstellungen › Beleggestaltung ein zweites Profil
 * anlegen, seine Gestaltung bearbeiten, am Kontakt wählen, eigenen Standard-Kopftext und Belegtext geben; der Rechnungseditor schlägt es für diesen Kunden vor, für einen
 * anderen das Standardprofil. Am Ende gelöscht, damit die übrigen Tests von „mit-daten“ den Grundbestand sehen. Was auf
 * dem Beleg und in der E-Rechnung steht, prüft rechnungen/markenprofil-beleg.test.ts, den Absender im Versand
 * rechnungen-abrechnung.spec.ts.
 */

test.use({ storageState: SESSION });
test.describe.configure({ mode: "serial" });

const NAME = "Studio";
const BAUSTEIN = "Kopftext Studio";
const KOPFTEXT = "Danke für die Zusammenarbeit mit dem Studio.";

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

/** Standard-Kopftext für Rechnungen dieses Profils über die Seite Textbausteine */
async function standardTextAnlegen(page: Page) {
  await gehe(page, "/textbausteine");
  await page.locator(".page-head").getByRole("button", { name: "Neuer Textbaustein" }).click();
  const form = page.getByRole("form", { name: "Neuer Textbaustein" });
  await form.getByLabel("Bezeichnung").fill(BAUSTEIN);
  await form.getByRole("textbox", { name: "Text", exact: true }).fill(KOPFTEXT);
  // Das Markenprofil gehört zum Standard; ohne ihn steht kein Feld da
  await expect(form.getByLabel("Markenprofil", { exact: true })).toHaveCount(0);
  await form.getByLabel("Standard für").selectOption({ label: "Rechnungen" });
  await pickOption(form.getByLabel("Markenprofil", { exact: true }), NAME);
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByRole("region", { name: "Textbausteine" })).toContainText(`Standard für Rechnungen (${NAME})`);
}

async function standardTextLoeschen(page: Page) {
  await gehe(page, "/textbausteine");
  await page.getByRole("button", { name: `${BAUSTEIN} löschen` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByRole("region", { name: "Textbausteine" })).not.toContainText(BAUSTEIN);
}

/** Eigener Satz für Belege dieses Profils; der für alle Marken bleibt */
async function belegtextAnlegen(page: Page) {
  await gehe(page, "/einstellungen?bereich=belegtexte");
  const texte = page.getByRole("region", { name: "Belegtexte", exact: true });
  await pickOption(texte.getByLabel("Markenprofil", { exact: true }), NAME);
  await texte.getByRole("button", { name: "Text bearbeiten: Stornorechnung" }).click();
  const dialog = page.getByRole("dialog", { name: `Stornorechnung · ${NAME}` });
  await expect(dialog.getByRole("button", { name: "Deutsch auf Text für alle Marken zurücksetzen" })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Deutsch", exact: true }).fill("Das Studio hebt die Rechnung auf.");
  await mitServerAufrufen(page, () => dialog.getByRole("button", { name: "Speichern und schließen" }).click());
  await expect(texte).toContainText("Das Studio hebt die Rechnung auf.");
  await expect(texte.getByText("Eigener Text")).toHaveCount(1);
  await pickOption(texte.getByLabel("Markenprofil", { exact: true }), "Alle Marken");
  await expect(texte).not.toContainText("Das Studio hebt die Rechnung auf.");
}

test("Markenprofil anlegen, seine Gestaltung wählen, am Kontakt bevorzugen, im Rechnungsentwurf mit seinen Texten vorbelegt und löschen", async ({ page }) => {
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
  await standardTextAnlegen(page);
  await belegtextAnlegen(page);

  const auswahl = page.getByLabel("Markenprofil", { exact: true });
  const kopftext = page.getByLabel("Kopftext über den Positionen", { exact: true });
  // Von der Kontaktseite aus steht der Entwurf gleich mit Profil und Texten des Kunden da
  await kontaktOeffnen(page);
  await page.getByRole("link", { name: "Rechnung schreiben" }).click();
  await expect(auswahl).toHaveText(NAME);
  await expect(kopftext).toHaveValue(KOPFTEXT);
  await pickOption(auswahl, "Standard (Standard)");
  await expect(kopftext).toHaveValue("");

  await gehe(page, "/rechnungen/neu");
  await expect(auswahl).toHaveText("Standard (Standard)");
  await kundeWaehlen(page, "Nordwerk Software GmbH · Hamburg");
  await expect(auswahl).toHaveText(NAME);
  // Der Kopftext der Marke kommt mit dem Profil, sichtbar ohne Klick, und geht mit ihm; ein selbst geschriebener bleibt
  await expect(kopftext).toHaveValue(KOPFTEXT);
  await kundeWaehlen(page, "Rheinpixel GmbH · Köln");
  await expect(auswahl).toHaveText("Standard (Standard)");
  await expect(kopftext).toHaveValue("");
  await pickOption(auswahl, NAME);
  await expect(kopftext).toHaveValue(KOPFTEXT);
  await kopftext.fill("Wie besprochen berechne ich:");
  await pickOption(auswahl, "Standard (Standard)");
  await expect(kopftext).toHaveValue("Wie besprochen berechne ich:");

  await standardTextLoeschen(page);
  // Gelöscht: der Kontakt nimmt wieder das Standardprofil, und mit einem Profil steht kein Feld mehr da
  await loeschen(page);
  await kontaktOeffnen(page);
  await expect(page.getByLabel("Markenprofil", { exact: true })).toHaveCount(0);
});

test.afterAll(async ({ browser }) => {
  // Falls der Test vor dem Löschen abbrach
  const page = await browser.newPage({ storageState: SESSION });
  await gehe(page, "/textbausteine");
  if (await page.getByRole("button", { name: `${BAUSTEIN} löschen` }).count()) await standardTextLoeschen(page);
  await gehe(page, "/einstellungen?bereich=gestaltung");
  if (
    await karte(page)
      .getByRole("button", { name: `${NAME} löschen` })
      .count()
  )
    await loeschen(page);
  await page.close();
});
