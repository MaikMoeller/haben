import { expect, type Locator, type Page, test } from "@playwright/test";
import { SESSION } from "./daten.ts";
import { editorAbschnittKopf, editorAbschnittOeffnen, referenzFeld } from "./editor-abschnitte.ts";
import { axeVerstoesse, bestaetigen, editorMenue, type Kontakt, kontaktAnlegen, kundeWaehlen, weitereAngabenOeffnen } from "./einrichtung.ts";
import { optionList, pickOption } from "./pick-option.ts";
import { bezeichnungFeld } from "./positionen.ts";
import { gehe } from "./warten.ts";

/*
 * Referenznummern nach EN 16931 (#688, docs/rechnungen-angaben.md#referenznummern): Bestellung und Vertrag stehen am Kontakt als
 * Vorgabe, der neue Beleg (auch die Auftragsbestätigung) und die neue Vorlage übernehmen sie, jede Art hat eine Zeile und
 * kommt einmal vor. Ein eigener Kunde, am Ende archiviert, und kein Entwurf bleibt, weil die übrigen Tests von „mit-daten“ parallel laufen. PDF, E-Rechnung,
 * Folgebelege und Serienläufe prüfen die Unit-Tests (referenzen.test.ts).
 */

test.use({ storageState: SESSION });
test.describe.configure({ mode: "serial" });

const KUNDE: Kontakt = { name: "ZZZ Referenzen Anlagenbau GmbH", street: "Werkstraße 8", zip: "28195", city: "Bremen" };
const KUNDE_IM_FELD = `${KUNDE.name} · ${KUNDE.city}`;
const BESTELLUNG = "Bestellung (vom Käufer)";
const BEZUG = "Bestellung und Lieferung";

async function archivieren(page: Page) {
  await gehe(page, "/kontakte");
  const link = page.getByRole("link", { name: new RegExp(KUNDE.name) });
  if ((await link.count()) === 0) return;
  await link.first().click();
  await page.getByRole("button", { name: "Archivieren" }).click();
  await expect(page.getByRole("button", { name: "Wiederherstellen" })).toBeVisible();
}

const arten = (bereich: Locator) => bereich.getByLabel(/^Art der Referenz in Zeile \d$/);
// Genau dieser Name: Die offene Liste heißt „… (optional) Einträge“
const kennung = (bereich: Locator) => bereich.getByLabel("Was die Nummer bezeichnet (optional)", { exact: true });
const hinzufuegen = (bereich: Locator) => bereich.getByRole("button", { name: "Referenz hinzufügen", exact: true });

test("Bestellung und Vertrag stehen am Kontakt und kommen in die neue Rechnung, eine eigene Nummer bleibt", async ({ page }) => {
  await kontaktAnlegen(page, KUNDE);
  await weitereAngabenOeffnen(page);
  await page.getByLabel("Bestellnummer des Kunden").fill("B-RAHMEN");
  await page.getByLabel("Vertragsnummer").fill("RV-2026-7");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText(/Gespeichert/)).toBeVisible();

  await gehe(page, "/rechnungen/neu");
  const bezug = await editorAbschnittOeffnen(page, BEZUG);
  // Ohne Referenz eine Zeile für die Bestellung statt neun Felder
  await expect(arten(bezug)).toHaveCount(1);
  await expect(referenzFeld(bezug, BESTELLUNG)).toHaveValue("");
  await expect(bezug.getByRole("button", { name: `${BESTELLUNG} entfernen` })).toHaveCount(0);

  await kundeWaehlen(page, KUNDE_IM_FELD);
  await expect(referenzFeld(bezug, BESTELLUNG)).toHaveValue("B-RAHMEN");
  await expect(referenzFeld(bezug, "Vertrag")).toHaveValue("RV-2026-7");
  await expect(editorAbschnittKopf(page, BEZUG)).toContainText("Bestellnr. B-RAHMEN, Vertrag RV-2026-7");

  // Ein Abruf trägt seine eigene Nummer; sie bleibt beim Kundenwechsel, der Vertrag geht mit dem Kunden
  await referenzFeld(bezug, BESTELLUNG).fill("Abruf 17");
  await kundeWaehlen(page, "Rheinpixel GmbH · Köln");
  await expect(referenzFeld(bezug, BESTELLUNG)).toHaveValue("Abruf 17");
  await expect(referenzFeld(bezug, "Vertrag")).toHaveValue("");
});

test("Referenzen hinzufügen, Art wechseln und entfernen; gespeichert stehen sie wieder da", async ({ page }) => {
  await gehe(page, "/rechnungen/neu");
  await kundeWaehlen(page, KUNDE_IM_FELD);
  const bezug = await editorAbschnittOeffnen(page, BEZUG);
  await hinzufuegen(bezug).click();
  // Die neue Zeile beginnt mit der nächsten freien Art und hat den Fokus
  const neu = arten(bezug).nth(2);
  await expect(neu).toBeFocused();
  await expect(neu).toContainText("Projekt");
  await referenzFeld(bezug, "Projekt").fill("DE0001234567");

  // Jede Art nur einmal: Was schon eine Zeile hat, ist in der Liste ausgegraut und nennt den Grund
  await neu.click();
  const vertrag = (await optionList(neu)).getByRole("option", { name: "Vertrag", exact: true });
  await expect(vertrag).toHaveAttribute("aria-disabled", "true");
  await expect(vertrag).toHaveAccessibleDescription(/BT-12.*Steht schon in einer anderen Zeile\./);
  await page.keyboard.press("Escape");

  // Mit der Art wandert die Nummer; das Abrechnungsobjekt fragt dazu, was sie bezeichnet
  await pickOption(neu, "Abrechnungsobjekt");
  await expect(referenzFeld(bezug, "Abrechnungsobjekt")).toHaveValue("DE0001234567");
  await expect(referenzFeld(bezug, "Projekt")).toHaveCount(0);
  await pickOption(kennung(bezug), "Zählpunkt");
  expect(await axeVerstoesse(page, undefined, ".referenzen")).toEqual([]);

  await bezug.getByRole("button", { name: `${BESTELLUNG} entfernen` }).click();
  await expect(arten(bezug)).toHaveCount(2);
  await expect(bezug.getByRole("button", { name: "Vertrag entfernen" })).toBeFocused();

  await bezeichnungFeld(page, 1).fill("Wartung der Zähleranlage");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("80,00");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  const url = page.url();
  try {
    await gehe(page, url);
    await expect(editorAbschnittKopf(page, BEZUG)).toContainText("Vertrag RV-2026-7, Abrechnungsobjekt DE0001234567");
    const gespeichert = await editorAbschnittOeffnen(page, BEZUG);
    await expect(arten(gespeichert)).toHaveCount(2);
    await expect(referenzFeld(gespeichert, "Abrechnungsobjekt")).toHaveValue("DE0001234567");
    await expect(kennung(gespeichert)).toContainText("Zählpunkt");
  } finally {
    await editorMenue(page, "Entwurf löschen");
    await bestaetigen(page, "Entwurf löschen");
    await expect(page).toHaveURL(/\/rechnungen(?:\?.*)?$/);
  }
});

test("Am Handy stehen Art und Nummer untereinander, nichts läuft über den Rand", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await gehe(page, "/angebote/neu");
  const bezug = await editorAbschnittOeffnen(page, BEZUG);
  await hinzufuegen(bezug).click();
  await referenzFeld(bezug, "Vertrag").fill("RAHMENVERTRAG-0000000000000000000000000001");
  const [art, nummer] = await Promise.all([arten(bezug).nth(1).boundingBox(), referenzFeld(bezug, "Vertrag").boundingBox()]);
  expect(nummer!.y).toBeGreaterThan(art!.y + art!.height);
  const rand = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(rand).toBe(0);
  expect(await axeVerstoesse(page, undefined, ".referenzen")).toEqual([]);
});

test("Auftragsbestätigung: offen ohne Aufklappen, mit der Vorgabe des Kunden; eine eigene Nummer bleibt beim Kundenwechsel (#4708)", async ({ page }) => {
  await gehe(page, "/auftragsbestaetigungen/neu");
  const bezug = page.getByRole("region", { name: "Referenznummern", exact: true });
  await expect(referenzFeld(bezug, BESTELLUNG)).toHaveValue("");
  await kundeWaehlen(page, KUNDE_IM_FELD);
  await expect(referenzFeld(bezug, BESTELLUNG)).toHaveValue("B-RAHMEN");
  await expect(referenzFeld(bezug, "Vertrag")).toHaveValue("RV-2026-7");
  await expect(bezug).toContainText("beim Rahmenvertrag die des Abrufs");
  await hinzufuegen(bezug).click();
  await expect(bezug).toContainText("Projektnummer oder Kommission");
  await referenzFeld(bezug, BESTELLUNG).fill("Abruf 17");
  await kundeWaehlen(page, "Rheinpixel GmbH · Köln");
  await expect(referenzFeld(bezug, BESTELLUNG)).toHaveValue("Abruf 17");
  await expect(referenzFeld(bezug, "Vertrag")).toHaveValue("");
  expect(await axeVerstoesse(page)).toEqual([]);
});

test("Eine neue Vorlage beginnt mit Bestellung und Vertrag des Kunden", async ({ page }) => {
  await gehe(page, "/rechnungen/wiederkehrend/neu");
  await kundeWaehlen(page, KUNDE_IM_FELD);
  await expect(editorAbschnittKopf(page, "Referenznummern")).toContainText("Bestellnr. B-RAHMEN, Vertrag RV-2026-7");
  const bezug = await editorAbschnittOeffnen(page, "Referenznummern");
  await expect(referenzFeld(bezug, BESTELLUNG)).toHaveValue("B-RAHMEN");
  await expect(referenzFeld(bezug, "Vertrag")).toHaveValue("RV-2026-7");
  await archivieren(page);
});

test.afterAll(async ({ browser }) => {
  // Falls ein Test vor dem Archivieren abbrach
  const page = await browser.newPage({ storageState: SESSION });
  await archivieren(page);
  await page.close();
});
