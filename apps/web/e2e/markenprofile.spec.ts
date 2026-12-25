import { expect, type Page, test } from "@playwright/test";
import { day, SESSION } from "./daten.ts";
import { editorAbschnittOeffnen } from "./editor-abschnitte.ts";
import { kundeWaehlen, weitereAngabenOeffnen } from "./einrichtung.ts";
import { gehe, mitServerAufrufen, warteAufHydrierung } from "./warten.ts";
import { pickOption } from "./pick-option.ts";
import { bezeichnungFeld } from "./positionen.ts";
import { vorlageAnlegen, vorlageLoeschen } from "./serie.ts";

/*
 * Markenprofile (#245, docs/beleggestaltung.md#markenprofile): unter Einstellungen › Beleggestaltung ein zweites Profil
 * anlegen, seine Gestaltung bearbeiten, am Kontakt wählen, eigenen Standard-Kopftext und Belegtext geben; der Rechnungseditor schlägt es für diesen Kunden vor, für einen
 * anderen das Standardprofil, und Auswertungen › Verträge filtert danach. Am Ende gelöscht, damit die übrigen Tests von „mit-daten“ den Grundbestand sehen. Was auf
 * dem Beleg und in der E-Rechnung steht, prüft rechnungen/markenprofil-beleg.test.ts, den Absender im Versand
 * rechnungen-abrechnung.spec.ts. Zum Umsatz je Marke: KOST1 und KOST2 am Profil als Vorgabe in Rechnung und Vorlage, dazu
 * der Filter der Rechnungsliste; was gebucht wird, prüft rechnungen/marken-kostenstellen.test.ts.
 */

test.use({ storageState: SESSION });
test.describe.configure({ mode: "serial" });

const NAME = "Studio";
const BAUSTEIN = "Kopftext Studio";
const KOPFTEXT = "Danke für die Zusammenarbeit mit dem Studio.";
/** Kostenstellen des Profils: Kennung und Name je DATEV-Feld */
const KOSTENSTELLEN = { KOST1: { kennung: "STUDIO245", name: "Marke Studio" }, KOST2: { kennung: "TEAM245", name: "Team Studio" } };
const FELDER = ["KOST1", "KOST2"] as const;
const eintrag = (feld: (typeof FELDER)[number]) => `${KOSTENSTELLEN[feld].kennung} ${KOSTENSTELLEN[feld].name}`;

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

/** Auswertungen › Verträge (#3887): ab zwei Profilen filtert die Seite die Einnahmen, das Profil kommt hier vom Kunden */
async function vertraegeFiltern(page: Page) {
  const naechste = day(20);
  const urls = [
    await vorlageAnlegen(page, { name: "Hosting Studio", kunde: "Nordwerk Software GmbH · Hamburg", preis: "20,00", naechste }),
    await vorlageAnlegen(page, { name: "Wartung Standard", kunde: "Rheinpixel GmbH · Köln", preis: "89,00", naechste }),
  ];
  await gehe(page, "/auswertungen/vertraege");
  const einnahmen = page.getByRole("region", { name: "Feste Einnahmen" });
  const wahl = page.getByLabel("Markenprofil", { exact: true });
  await expect(einnahmen.getByRole("link", { name: "Wartung Standard" })).toBeVisible();
  const kennzahl = page.locator(".card", { hasText: "Feste Einnahmen je Monat" }).locator(".kpi-value");
  const gesamt = await kennzahl.textContent();
  await pickOption(wahl, NAME);
  await expect(page).toHaveURL(/marke=[0-9a-f-]{36}/);
  const gefiltert = page.url();
  await expect(einnahmen.getByRole("link", { name: "Hosting Studio" })).toBeVisible();
  await expect(einnahmen.getByRole("link", { name: "Wartung Standard" })).toHaveCount(0);
  await expect(einnahmen.getByRole("row", { name: /^Summe/ })).toContainText("20,00 €");
  // Die Kennzahlen gelten weiter für die ganze Firma
  await expect(kennzahl).toHaveText(gesamt!);
  await vorlageLoeschen(page, urls[0]!);
  // Ohne Vertrag bleibt die gewählte Marke wählbar, der Leertext führt zurück zu allen
  await gehe(page, gefiltert);
  await expect(einnahmen).toContainText(`Keine Verträge mit dem Markenprofil „${NAME}“.`);
  await einnahmen.getByRole("link", { name: "Filter zurücksetzen" }).click();
  await expect(einnahmen.getByRole("link", { name: "Wartung Standard" })).toBeVisible();
  await vorlageLoeschen(page, urls[1]!);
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

  await vertraegeFiltern(page);

  await standardTextLoeschen(page);
  // Gelöscht: der Kontakt nimmt wieder das Standardprofil, und mit einem Profil steht kein Feld mehr da
  await loeschen(page);
  await kontaktOeffnen(page);
  await expect(page.getByLabel("Markenprofil", { exact: true })).toHaveCount(0);
});

/** Rechnungsentwurf für den Kunden des Profils: Vorgabe und Position folgen dem Profil und der Rechnungsart */
async function entwurfMitKostenstellen(page: Page) {
  const position = (feld: string) => page.getByLabel(`${feld} Position 1`, { exact: true });
  const vomProfil = async () => {
    for (const feld of FELDER) await expect(position(feld)).toHaveText(eintrag(feld));
  };
  const auswahl = page.getByLabel("Markenprofil", { exact: true });
  await gehe(page, "/rechnungen/neu");
  await kundeWaehlen(page, "Nordwerk Software GmbH · Hamburg");
  await editorAbschnittOeffnen(page, "Kostenstellen");
  for (const feld of FELDER) await expect(page.getByLabel(`${feld} für neue Positionen`, { exact: true })).toHaveText(eintrag(feld));
  await vomProfil();
  await pickOption(auswahl, "Standard (Standard)");
  for (const feld of FELDER) await expect(position(feld)).toHaveText("Ohne Kostenstelle");
  await pickOption(auswahl, NAME);
  await vomProfil();
  // Eine Anzahlung trägt keine Kostenstelle, eine Teilleistung schon
  await editorAbschnittOeffnen(page, "Rechnungsart, E-Rechnung und Sprache");
  await pickOption(page.getByLabel("Rechnungsart", { exact: true }), "Abschlagsrechnung");
  for (const feld of FELDER) await expect(position(feld)).toHaveCount(0);
  await page.getByLabel("Teilleistung bereits erbracht").check();
  await vomProfil();
  await pickOption(page.getByLabel("Rechnungsart", { exact: true }), "Rechnung");
  await bezeichnungFeld(page, 1).fill("Gestaltung");
  await page.getByLabel("Einzelpreis netto Position 1 in Euro").fill("100,00");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  await editorAbschnittOeffnen(page, "Kostenstellen");
  await vomProfil();
}

/** Filter der Rechnungsliste: nur der Entwurf des Profils, die Wahl steht in der Adresse; danach ist der Entwurf gelöscht */
async function listeGefiltert(page: Page) {
  const liste = page.getByRole("region", { name: "Rechnungsliste" });
  const zeilen = liste.locator("a.invoice-cols");
  const filter = page.getByLabel("Markenprofil", { exact: true });
  await gehe(page, "/rechnungen");
  const alle = await zeilen.count();
  expect(alle).toBeGreaterThan(1);
  await pickOption(filter, NAME);
  await expect(page).toHaveURL(/marke=[0-9a-f-]{36}/);
  await expect(zeilen).toHaveCount(1);
  await page.reload();
  await warteAufHydrierung(page);
  await expect(filter).toHaveText(NAME);
  await page.getByRole("link", { name: "Erledigt", exact: true }).click();
  await expect(liste).toContainText(`Keine Rechnung unter „Erledigt“ mit dem Markenprofil „${NAME}“.`);
  await liste.getByRole("link", { name: "Filter zurücksetzen" }).click();
  await expect(zeilen).toHaveCount(alle);
  await pickOption(filter, NAME);
  await liste.getByRole("button", { name: /^Weitere Aktionen/ }).click();
  await page.getByRole("menuitem", { name: "Entwurf löschen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Entwurf löschen" }).click();
  await expect(liste).toContainText(`mit dem Markenprofil „${NAME}“`);
}

test("Umsatz je Marke: Kostenstellen am Markenprofil als Vorgabe in Rechnung und Vorlage, Rechnungsliste nach Profil filtern", async ({ page }) => {
  const kostenstellen = page.getByRole("region", { name: "Kostenstellen", exact: true });
  await gehe(page, "/einstellungen?bereich=konten");
  const neu = kostenstellen.getByRole("form", { name: "Neue Kostenstelle" });
  for (const feld of FELDER) {
    await pickOption(neu.getByRole("combobox", { name: "DATEV-Feld" }), feld);
    await neu.getByLabel("Kennung").fill(KOSTENSTELLEN[feld].kennung);
    await neu.getByLabel("Name", { exact: true }).fill(KOSTENSTELLEN[feld].name);
    await neu.getByRole("button", { name: "Kostenstelle anlegen" }).click();
    await expect(kostenstellen.getByText(`${feld} · ${KOSTENSTELLEN[feld].kennung}`, { exact: true })).toBeVisible();
  }
  try {
    // Mit nur einem Profil hat die Rechnungsliste keinen Filter danach
    await gehe(page, "/rechnungen");
    await expect(page.getByLabel("Markenprofil", { exact: true })).toHaveCount(0);

    await gehe(page, "/einstellungen?bereich=gestaltung");
    await karte(page).getByRole("button", { name: "Markenprofil hinzufügen" }).click();
    const formular = page.getByRole("form", { name: "Neues Markenprofil" });
    await formular.getByLabel("Name").fill(NAME);
    for (const feld of FELDER) await pickOption(formular.getByLabel(`Kostenstelle (${feld})`, { exact: true }), eintrag(feld));
    await formular.getByRole("button", { name: "Markenprofil anlegen" }).click();
    await expect(page.getByText(`Markenprofil „${NAME}“ angelegt.`, { exact: false })).toBeVisible();
    await kontaktOeffnen(page);
    await pickOption(page.getByLabel("Markenprofil", { exact: true }), NAME);
    await page.getByRole("button", { name: "Speichern" }).click();
    await expect(page.getByText(/Gespeichert/)).toBeVisible();

    await entwurfMitKostenstellen(page);
    await listeGefiltert(page);

    await gehe(page, "/rechnungen/wiederkehrend/neu");
    await kundeWaehlen(page, "Nordwerk Software GmbH · Hamburg");
    await editorAbschnittOeffnen(page, "Kostenstellen je Position");
    const wieProfil = (feld: (typeof FELDER)[number]) => `Wie Markenprofil: ${eintrag(feld)}`;
    for (const feld of FELDER) await expect(page.getByRole("combobox", { name: `${feld} Position 1`, exact: true })).toHaveText(wieProfil(feld));
    const kost2 = page.getByRole("combobox", { name: "KOST2 Position 1", exact: true });
    for (const wahl of ["Ohne Kostenstelle", wieProfil("KOST2")]) {
      await pickOption(kost2, wahl);
      await expect(kost2).toHaveText(wahl);
    }
    await loeschen(page);
  } finally {
    await gehe(page, "/einstellungen?bereich=konten");
    for (const feld of FELDER) {
      const archivieren = kostenstellen.getByRole("button", { name: `Kostenstelle ${feld} ${KOSTENSTELLEN[feld].kennung} archivieren`, exact: true });
      await mitServerAufrufen(page, () => archivieren.click());
    }
  }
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
