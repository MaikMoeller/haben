import { expect, type Page, test } from "@playwright/test";
import {
  bestaetigen,
  durchlaufSeite,
  editorMenue,
  kundeWaehlen,
  landWaehlen,
  neuenKontaktOeffnen,
  ueberSchnellsuche,
  weitereAngabenOeffnen,
} from "./einrichtung.ts";
import { testClient } from "../src/server/test-db-client.ts";
import { databaseUrlFuer, type Durchlauf } from "./durchlaeufe.ts";
import { abzugEinspielen } from "./abzug.ts";
import { editorAbschnittOeffnen } from "./editor-abschnitte.ts";
import { bezeichnungFeld } from "./positionen.ts";
import { pickOption } from "./pick-option.ts";
import { gehe, warteAufHydrierung, warteAufSeite } from "./warten.ts";

/**
 * Abschnitt von rechnungen mit eigenem Server und eigener Datenbank (e2e/durchlaeufe.ts): Rückfrage „Ohne Speichern
 * verlassen?“ im Rechnungs- und Angebotseditor und im Kontaktformular (#2550), dazu das Festschreiben nach einer Änderung in
 * einem zweiten Tab. Beginnt mit dem Abzug nach der Einrichtung mit drei Kunden (e2e/abzug.ts).
 */

const DURCHLAUF = "rechnungen-verlassen" satisfies Durchlauf;

test.describe.configure({ mode: "serial" });

let page: Page;
let pageErrors: string[] = [];

test.beforeAll(async ({ browser }) => {
  ({ page, pageErrors } = await durchlaufSeite(browser, await abzugEinspielen("rechnungen", DURCHLAUF)));
});

test.afterAll(async () => {
  await page.context().close();
});

const go = (path: string) => gehe(page, path);
const rueckfrage = () => page.getByRole("dialog", { name: "Ohne Speichern verlassen?" });
const navigation = (name: string) => page.getByRole("link", { name, exact: true }).first();

/**
 * Formular öffnen, etwas eingeben und die Navigation anklicken, bis die Rückfrage da ist. Was vor der Hydration getippt
 * wird, sieht React nicht; dann bleibt die Rückfrage aus, und der Versuch beginnt von vorn.
 */
async function verlassenMitEingabe(pfad: string, eingeben: () => Promise<void>, ziel: string) {
  await expect(async () => {
    await go(pfad);
    await eingeben();
    await navigation(ziel).click();
    await expect(rueckfrage()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
}

/** Ein Wechsel über die Navigation ohne Rückfrage: Die Seite des Ziels steht, ohne dass ein Dialog aufging */
async function ohneRueckfrageNach(name: string, adresse: RegExp) {
  await navigation(name).click();
  await page.waitForURL(adresse);
  await expect(rueckfrage()).toHaveCount(0);
}

async function angebotAusfuellen() {
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Beratung Verlassen");
  await page.getByLabel("Menge Position 1").fill("2");
  await page.getByLabel(/Einzelpreis (netto|brutto) Position 1/).fill("150");
}

test("Neues Angebot ohne Eingaben: Verlassen fragt nicht nach", async () => {
  await go("/angebote/neu");
  await expect(page.getByRole("heading", { name: /^Angebot AN-\d{4}-\d{3}$/, level: 1 })).toBeVisible();
  await ohneRueckfrageNach("Kontakte", /\/kontakte$/);
});

test("Neues Angebot mit Eingaben: Abbrechen bleibt, Bestätigen verlässt", async () => {
  await go("/angebote/neu");
  await angebotAusfuellen();
  await navigation("Kontakte").click();
  await expect(rueckfrage()).toBeVisible();
  await expect(rueckfrage()).toContainText("ungespeicherte Änderungen");
  await rueckfrage().getByRole("button", { name: "Abbrechen" }).click();
  await expect(rueckfrage()).toHaveCount(0);
  await expect(page).toHaveURL(/\/angebote\/neu$/);
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Beratung Verlassen");
  await expect(page.getByLabel("Menge Position 1")).toHaveValue("2");

  await navigation("Kontakte").click();
  await bestaetigen(page, "Ohne Speichern verlassen");
  await page.waitForURL(/\/kontakte$/);
  await expect(rueckfrage()).toHaveCount(0);
});

test("Angebot: nach dem Speichern keine Rückfrage, eine weitere Änderung fragt wieder", async () => {
  await go("/angebote/neu");
  await angebotAusfuellen();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/angebote\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  const adresse = page.url();
  await ohneRueckfrageNach("Kontakte", /\/kontakte$/);

  await go(adresse);
  await page.getByLabel("Menge Position 1").fill("3");
  await navigation("Kontakte").click();
  await expect(rueckfrage()).toBeVisible();
  await rueckfrage().getByRole("button", { name: "Abbrechen" }).click();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByText("Entwurf gespeichert.")).toBeVisible();
  await ohneRueckfrageNach("Kontakte", /\/kontakte$/);
});

test("Rechnung: Browser-Zurück und Schnellsuche fragen nach, danach Verlassen", async () => {
  // Zurück im Browser: ein Schritt im Verlauf der Seite, nicht eine neue Adresse mit eigenem Dokument
  await go("/rechnungen");
  await page.getByRole("main").getByRole("link", { name: "Neue Rechnung" }).click();
  await page.waitForURL(/\/rechnungen\/neu$/);
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Wartung Verlassen");
  await page.goBack();
  await expect(rueckfrage()).toBeVisible();
  await rueckfrage().getByRole("button", { name: "Abbrechen" }).click();
  await expect(page).toHaveURL(/\/rechnungen\/neu$/);
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Wartung Verlassen");

  await ueberSchnellsuche(page, "Rheinpixel", /Rheinpixel GmbH/);
  await expect(rueckfrage()).toHaveCount(1);
  await bestaetigen(page, "Ohne Speichern verlassen");
  await page.waitForURL(/\/kontakte\/[0-9a-f-]{36}/);
});

test("Rechnung: Festschreiben und Löschen verlassen die Seite ohne Rückfrage", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Löschen ohne Rückfrage");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (netto|brutto) Position 1/).fill("80");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  await page.getByLabel("Menge Position 1").fill("2");
  await editorMenue(page, "Entwurf löschen");
  await bestaetigen(page, "Entwurf löschen");
  await page.waitForURL(/\/rechnungen$/);
  await expect(rueckfrage()).toHaveCount(0);

  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Festschreiben ohne Rückfrage");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (netto|brutto) Position 1/).fill("80");
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
  await expect(rueckfrage()).toHaveCount(0);
});

test("Kontaktformular: ohne Eingaben keine Rückfrage, mit Eingaben Abbrechen und Bestätigen", async () => {
  await go("/kontakte/neu");
  await ohneRueckfrageNach("Rechnungen", /\/rechnungen$/);

  await verlassenMitEingabe("/kontakte/neu", () => page.getByLabel("Name oder Firma").fill("Verlassen GmbH"), "Rechnungen");
  await rueckfrage().getByRole("button", { name: "Abbrechen" }).click();
  await expect(page).toHaveURL(/\/kontakte\/neu$/);
  await expect(page.getByLabel("Name oder Firma")).toHaveValue("Verlassen GmbH");
  await navigation("Rechnungen").click();
  await bestaetigen(page, "Ohne Speichern verlassen");
  await page.waitForURL(/\/rechnungen$/);
});

test("Kontaktformular: Eine Auswahl als erste Änderung bleibt stehen und zählt (#3857)", async () => {
  await go("/kontakte/neu");
  await weitereAngabenOeffnen(page);
  // Mit einer Taste statt selectOption: Nur bei einer echten Eingabe zeichnet Redact zwischen input und change neu
  const format = page.getByLabel("Standardformat für Rechnungen");
  await format.press("X");
  await expect(format).toHaveValue("xrechnung-cii");
  await navigation("Rechnungen").click();
  await bestaetigen(page, "Ohne Speichern verlassen");
  await page.waitForURL(/\/rechnungen$/);
});

test("Kontaktformular: Land und Skontostufen zählen als Änderung, Anlegen und Speichern nicht", async () => {
  await go("/kontakte/neu");
  await landWaehlen(page, "AT");
  await navigation("Rechnungen").click();
  await expect(rueckfrage()).toBeVisible();
  await rueckfrage().getByRole("button", { name: "Abbrechen" }).click();

  await page.getByLabel("Name oder Firma").fill("Anlegen Verlassen AG");
  await page.getByRole("button", { name: "Kontakt anlegen" }).click();
  await page.waitForURL(/\/kontakte\/[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name: "Versionen" })).toBeVisible();
  await warteAufSeite(page);
  await ohneRueckfrageNach("Rechnungen", /\/rechnungen$/);

  await page.goBack();
  await page.waitForURL(/\/kontakte\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Telefonnummer hinzufügen" }).click();
  await page.getByLabel("Telefonnummer 1", { exact: true }).fill("+43 1 234567");
  await navigation("Rechnungen").click();
  await expect(rueckfrage()).toBeVisible();
  await rueckfrage().getByRole("button", { name: "Abbrechen" }).click();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByText("Gespeichert.")).toBeVisible();
  await ohneRueckfrageNach("Rechnungen", /\/rechnungen$/);

  // Eine Skontostufe entfernen ändert nur den State des Formulars, kein Feld
  await page.goBack();
  await page.waitForURL(/\/kontakte\/[0-9a-f-]{36}/);
  await weitereAngabenOeffnen(page);
  await page.getByRole("combobox", { name: /^Skonto/ }).selectOption("eigen");
  await page.getByRole("button", { name: "Skontostufe hinzufügen" }).click();
  await page.getByLabel("Stufe 1: Skonto in %").fill("2");
  await page.getByLabel("Stufe 1: Frist in Tagen").fill("10");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByText("Gespeichert.")).toBeVisible();
  await expect(page.getByLabel("Stufe 1: Skonto in %")).toHaveValue("2");
  await ohneRueckfrageNach("Rechnungen", /\/rechnungen$/);
  await page.goBack();
  await page.waitForURL(/\/kontakte\/[0-9a-f-]{36}/);
  await weitereAngabenOeffnen(page);
  await page.getByRole("button", { name: "Skontostufe 1 entfernen" }).click();
  await navigation("Rechnungen").click();
  await expect(rueckfrage()).toBeVisible();
  await rueckfrage().getByRole("button", { name: "Abbrechen" }).click();
});

test("Kontaktformular: „Nummer vergeben“ zählt als Änderung und vergibt auch am vorhandenen Kontakt, Rolle hin und zurück ändert nichts (#1439)", async () => {
  await go("/kontakte/neu");
  await page.getByLabel("Name oder Firma").fill("Nummer Verlassen GmbH");
  await page.getByLabel("Lieferant", { exact: true }).check();
  await page.getByRole("button", { name: "Kontakt anlegen" }).click();
  await page.waitForURL(/\/kontakte\/[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name: "Versionen" })).toBeVisible();
  await warteAufSeite(page);
  // Nach dem Umschalten steht die Rolle wieder wie gespeichert
  await page.getByLabel("Lieferant", { exact: true }).uncheck();
  await page.getByLabel("Lieferant", { exact: true }).check();
  await ohneRueckfrageNach("Rechnungen", /\/rechnungen$/);

  await page.goBack();
  await page.waitForURL(/\/kontakte\/[0-9a-f-]{36}/);
  await weitereAngabenOeffnen(page);
  const kreditor = page.getByLabel("DATEV-Kreditor", { exact: true });
  await expect(kreditor).toHaveAttribute("placeholder", /^nächste freie: 7\d{4}$/);
  const vorschlag = (await kreditor.getAttribute("placeholder"))!.replace(/\D/g, "");
  await page.getByRole("button", { name: "Nummer vergeben: Kreditor" }).click();
  await navigation("Rechnungen").click();
  await expect(rueckfrage()).toBeVisible();
  await rueckfrage().getByRole("button", { name: "Abbrechen" }).click();
  await expect(kreditor).toHaveValue(vorschlag);
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByText("Gespeichert.")).toBeVisible();
  await expect(page.locator("details.weitere-angaben > summary")).toContainText(`DATEV-Kreditor ${vorschlag}`);
  await ohneRueckfrageNach("Rechnungen", /\/rechnungen$/);
});

// Der Browser fragt, wenn die Seite beforeunload abbricht; Chromium zeigt den Dialog in einem Test nicht verlässlich, das Abbrechen schon
const haeltAuf = () =>
  page.evaluate(() => {
    const ereignis = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(ereignis);
    return ereignis.defaultPrevented;
  });

test("Tab schließen oder neu laden: die Seite hält es nur mit Eingaben auf", async () => {
  await go("/kontakte/neu");
  expect(await haeltAuf()).toBe(false);
  // Was vor der Hydration getippt wird, sieht React nicht: so lange wiederholen, bis die Eingabe zählt
  let eingabe = 0;
  await expect(async () => {
    await page.getByLabel("Name oder Firma").fill(`Tab schließen GmbH ${++eingabe}`);
    expect(await haeltAuf()).toBe(true);
  }).toPass();
});

test("Kontakt im Dialog des Editors: das Formular darin hält die Seite nicht zusätzlich auf", async () => {
  // Ein zweiter Blocker aus dem Dialogformular würde beim Seitenwechsel ein zweites Mal fragen und den Tab aufhalten
  await go("/rechnungen/neu");
  await neuenKontaktOeffnen(page);
  await page.getByRole("dialog").getByLabel("Name oder Firma").fill("Dialog Verlassen GmbH");
  await expect(page.getByRole("dialog").getByLabel("Name oder Firma")).toHaveValue("Dialog Verlassen GmbH");
  expect(await haeltAuf()).toBe(false);
});

test("Festschreiben nach Änderung in einem zweiten Tab: der Entwurf bleibt, mit Hinweis", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Beratung zwei Tabs");
  await page.getByLabel("Menge Position 1").fill("2");
  await page.getByLabel(/Einzelpreis (netto|brutto) Position 1/).fill("150");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);

  // Zweiter Tab: andere Menge speichern, während der erste den alten Stand zeigt
  const zweiter = await page.context().newPage();
  await gehe(zweiter, new URL(page.url()).pathname);
  await zweiter.getByLabel("Menge Position 1").fill("3");
  await zweiter.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(zweiter.getByText("Entwurf gespeichert.")).toBeVisible();
  await zweiter.close();

  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/zwischenzeitlich geändert/)).toBeVisible();
  await expect(page.getByText(/Festgeschrieben/)).toHaveCount(0);
  // Neu geladen zeigt der Editor den Stand des zweiten Tabs, und der lässt sich festschreiben
  await page.reload();
  await warteAufSeite(page);
  await expect(page.getByLabel("Menge Position 1")).toHaveValue("3");
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
});

test("Keine Fehler im Browser", async () => {
  expect(pageErrors).toEqual([]);
});

test("Rechnungspositionen übernehmen die Vorbelegung und behalten eine Abweichung (#2521)", async () => {
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  try {
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'e2e-rechnung-kost', true)`;
      await tx`insert into cost_centers (dimension, code, name, created_by)
        values ('kost1', 'PROJEKT', 'Standardprojekt', 'e2e-rechnung-kost'),
          ('kost1', 'ABWEICHEND', 'Sonderleistung', 'e2e-rechnung-kost'),
          ('kost2', 'NORD', 'Standort Nord', 'e2e-rechnung-kost')`;
      await tx`insert into articles (description, unit, unit_price, tax_rate)
        values ('Beratung vom Katalog', 'Std.', 6000, 1900)`;
    });
  } finally {
    await sql.end();
  }
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  const abschnitt = page.getByRole("heading", { name: "Kostenstellen", exact: true });
  const kost1 = (i: number) => page.getByLabel(`KOST1 Position ${i}`, { exact: true });
  const kost2 = (i: number) => page.getByLabel(`KOST2 Position ${i}`, { exact: true });
  await expect(kost1(1)).toBeHidden();
  await abschnitt.click();
  await expect(page.getByRole("combobox", { name: "KOST1 für neue Positionen", exact: true })).toHaveAttribute("aria-haspopup", "listbox");

  await pickOption(kost1(1), "PROJEKT Standardprojekt");
  await editorAbschnittOeffnen(page, "Rechnungsart, E-Rechnung und Sprache");
  const rechnungsart = page.getByLabel("Rechnungsart", { exact: true });
  await pickOption(rechnungsart, "Abschlagsrechnung");
  await kost1(1).press("Alt+ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(kost1(1)).toHaveText("Ohne Kostenstelle");
  await expect(kost1(1)).toBeFocused();
  await pickOption(rechnungsart, "Rechnung");
  await pickOption(page.getByLabel("KOST1 für neue Positionen", { exact: true }), "PROJEKT Standardprojekt");
  await pickOption(page.getByLabel("KOST2 für neue Positionen", { exact: true }), "NORD Standort Nord");
  await page.getByRole("button", { name: "Positionen ohne Zuordnung vorbelegen", exact: true }).click();
  await pickOption(kost1(1), "ABWEICHEND Sonderleistung");
  await pickOption(kost2(1), "Ohne Kostenstelle");
  await page.getByLabel("Aus dem Artikelkatalog einfügen").fill("Beratung vom Katalog");
  await page.getByRole("option", { name: /Beratung vom Katalog/ }).click();
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Beratung vom Katalog");
  await expect(kost1(1)).toHaveText("ABWEICHEND Sonderleistung");
  await expect(kost2(1)).toHaveText("Ohne Kostenstelle");
  await pickOption(kost1(1), "PROJEKT Standardprojekt");
  await pickOption(kost2(1), "NORD Standort Nord");

  await page.getByRole("button", { name: "Position hinzufügen", exact: true }).click();
  await bezeichnungFeld(page, 2).fill("Einrichtung");
  await page.getByLabel(/Einzelpreis (netto|brutto) Position 2/).fill("40,00");
  await expect(kost1(2)).toHaveText("PROJEKT Standardprojekt");
  await pickOption(kost1(2), "ABWEICHEND Sonderleistung");
  await pickOption(kost2(2), "Ohne Kostenstelle");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}$/);

  await page.reload();
  await warteAufHydrierung(page);
  await abschnitt.click();
  await expect(kost1(1)).toHaveText("PROJEKT Standardprojekt");
  await expect(kost2(1)).toHaveText("NORD Standort Nord");
  await expect(kost1(2)).toHaveText("ABWEICHEND Sonderleistung");
  await expect(kost2(2)).toHaveText("Ohne Kostenstelle");
  await page.getByRole("button", { name: "Position hinzufügen", exact: true }).click();
  await expect(kost1(3)).toHaveText("PROJEKT Standardprojekt");
  await expect(kost2(3)).toHaveText("NORD Standort Nord");
});
