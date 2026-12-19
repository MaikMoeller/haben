import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { axeVerstoesse, einrichten, kontrasteInThemes, landWaehlen, neuenKontaktOeffnen, trefferliste } from "./einrichtung.ts";
import { HANDY } from "./kopfzeile.ts";
import { gehe, warteAufSeite } from "./warten.ts";

/**
 * Ort zur deutschen PLZ vorgeschlagen (#2393): Im Kontaktformular nennt das Ortsfeld die Orte zur PLZ, gewählt wird per
 * Klick oder Tastatur, ein getippter Ort bleibt stehen, andere Länder bleiben wie zuvor. Ohne Aufruf nach außen: Jede
 * Anfrage, die nicht an den eigenen Server geht, blockiert und zählt der Test, und er verlangt, dass keine abläuft.
 */

// Ein Konto für alle Tests, einmal eingerichtet und angemeldet: Mehrere Anmeldungen hintereinander drosselt der Server (429)
const SITZUNG = "test-results/kontakte-ort-sitzung.json";
// Leere Sitzung anlegen, damit der erste Kontext lesen kann; beforeAll schreibt die echte hinein
mkdirSync("test-results", { recursive: true });
writeFileSync(SITZUNG, JSON.stringify({ cookies: [], origins: [] }));
test.use({ storageState: SITZUNG });
test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  // Eingerichtet wird am Desktop, auch wenn nur die Tests am Handy laufen: Dort zeigen die Einstellungen erst die Bereiche
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });
  const page = await context.newPage();
  await einrichten(page);
  mkdirSync("test-results", { recursive: true });
  writeFileSync(SITZUNG, JSON.stringify(await context.storageState()));
  await context.close();
});

/** Alle Anfragen an fremde Hosts blockieren und zählen; der Test verlangt am Ende, dass keine abgelaufen ist */
async function fremdeAnfragenZaehlen(page: Page): Promise<string[]> {
  const fremde: string[] = [];
  await page.route(/^https?:\/\/(?!localhost)/, (route) => {
    fremde.push(route.request().url());
    return route.abort();
  });
  return fremde;
}

test("Ort zur PLZ vorschlagen, wählen und speichern, ohne nach außen zu fragen", async ({ page }) => {
  const fremde = await fremdeAnfragenZaehlen(page);
  await gehe(page, "/kontakte/neu");
  await expect(page.getByLabel("Name oder Firma")).toBeVisible();

  const plz = page.getByLabel("PLZ", { exact: true });
  const ort = page.getByRole("combobox", { name: "Ort", exact: true });
  await plz.fill("01945");
  await ort.click();
  const liste = trefferliste(page);
  // Mehrere Orte zu einer PLZ, hier aus GeoNames
  await expect(liste.getByRole("option", { name: "Grünewald" })).toBeVisible();
  await expect(liste.getByRole("option", { name: "Guteborn" })).toBeVisible();

  // Suchen und wählen
  await ort.fill("Guteborn");
  await liste.getByRole("option", { name: "Guteborn" }).click();
  await expect(ort).toHaveValue("Guteborn");

  await page.getByLabel("Name oder Firma").fill("Testwerk GmbH");
  await page.getByLabel("Straße und Hausnummer").fill("Waldweg 3");
  await page.getByRole("button", { name: "Kontakt anlegen" }).click();
  await expect(page.getByRole("heading", { name: "Versionen" })).toBeVisible();
  await expect(page.getByLabel("Ort", { exact: true })).toHaveValue("Guteborn");
  // Kein Aufruf nach außen, auch nicht beim Vorschlagen und Wählen
  expect(fremde).toEqual([]);
});

test("Ort per Tastatur wählen, freier Text bleibt, andere Länder bleiben wie zuvor", async ({ page }) => {
  const fremde = await fremdeAnfragenZaehlen(page);
  await gehe(page, "/kontakte/neu");
  const ort = page.getByRole("combobox", { name: "Ort", exact: true });
  await page.getByLabel("PLZ", { exact: true }).fill("01945");

  // Kein Pfeil wie bei „Land“: Die Orte sind Vorschläge, keine feste Auswahl
  expect(await ort.evaluate((feld) => getComputedStyle(feld).backgroundImage)).toBe("none");

  // Pfeile und Enter: der zweite Ort der Liste
  await ort.click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(ort).toHaveValue("Guteborn");

  // Ein getippter Ort, den die Liste nicht kennt, bleibt stehen
  await ort.fill("Klein Neudorf");
  await expect(ort).toHaveValue("Klein Neudorf");
  await page.keyboard.press("Escape");
  await expect(ort).toHaveValue("Klein Neudorf");

  // Ohne deutsches Land keine Vorschläge: das Feld ist ein gewöhnliches Eingabefeld, ohne Liste
  await landWaehlen(page, "CH");
  await expect(page.getByRole("combobox", { name: "Ort", exact: true })).toHaveCount(0);
  const feld = page.getByRole("textbox", { name: "Ort", exact: true });
  await expect(feld).toHaveValue("Klein Neudorf");
  await feld.fill("Zürich");
  await expect(feld).toHaveValue("Zürich");
  expect(fremde).toEqual([]);
});

test.describe("Handy", () => {
  test.use({ viewport: HANDY, hasTouch: true, isMobile: true });

  test("Handy: Ein im Blatt getippter Ort, den die Liste nicht kennt, bleibt im Feld", async ({ page }) => {
    await gehe(page, "/kontakte/neu");
    await page.getByLabel("PLZ", { exact: true }).fill("01945");
    const ort = page.getByRole("combobox", { name: "Ort", exact: true });
    const blatt = page.getByRole("dialog", { name: /^Ort/ });
    const eingabe = blatt.getByRole("combobox");

    // Das Blatt sagt, dass man einen Ort auch tippen darf, statt nur zum Suchen aufzufordern
    await ort.tap();
    await expect(blatt.getByRole("option", { name: "Guteborn" })).toBeVisible();
    await expect(eingabe).toHaveAttribute("placeholder", "Ort eingeben oder wählen");

    // Enter ohne Treffer schließt das Blatt, der Ort bleibt
    await eingabe.fill("Klein Neudorf");
    await eingabe.press("Enter");
    await expect(blatt).toHaveCount(0);
    await expect(ort).toHaveValue("Klein Neudorf");

    // Esc bricht ab, freier Text bleibt trotzdem
    await ort.tap();
    await eingabe.fill("Groß Neudorf");
    await eingabe.press("Escape");
    await expect(blatt).toHaveCount(0);
    await expect(ort).toHaveValue("Groß Neudorf");
  });
});

test("Nach einer geänderten PLZ schlägt das Ortsfeld die neuen Orte vor", async ({ page }) => {
  await gehe(page, "/kontakte/neu");
  const plz = page.getByLabel("PLZ", { exact: true });
  const ort = page.getByRole("combobox", { name: "Ort", exact: true });
  await plz.fill("01945");
  await ort.click();
  await trefferliste(page).getByRole("option", { name: "Guteborn" }).click();
  await expect(ort).toHaveValue("Guteborn");

  await plz.fill("80331");
  await ort.click();
  await trefferliste(page).getByRole("option", { name: "München" }).click();
  await expect(ort).toHaveValue("München");
});

test("Enter im Ortsfeld ohne sichtbare Liste schickt das Formular ab", async ({ page }) => {
  await gehe(page, "/kontakte/neu");
  await page.getByLabel("Name oder Firma").fill("Enterwerk GmbH");
  await page.getByLabel("Straße und Hausnummer").fill("Tastweg 2");
  await page.getByLabel("PLZ", { exact: true }).fill("01945");
  const ort = page.getByRole("combobox", { name: "Ort", exact: true });
  await ort.fill("Klein Neudorf");
  await expect(ort).toHaveValue("Klein Neudorf");
  await expect(trefferliste(page)).toHaveCount(0);
  await ort.press("Enter");
  await expect(page.getByRole("heading", { name: "Versionen" })).toBeVisible();
  await expect(page.getByLabel("Ort", { exact: true })).toHaveValue("Klein Neudorf");
});

test("Esc im Ortsfeld ohne sichtbare Liste schließt den Dialog des Editors", async ({ page }) => {
  // Mit Liste schließt Esc nur die Liste; ohne sichtbare Liste gehört Esc dem Dialog und darf nicht verschluckt werden
  await gehe(page, "/rechnungen/neu");
  await neuenKontaktOeffnen(page);
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("PLZ", { exact: true }).fill("01945");
  const ort = dialog.getByRole("combobox", { name: "Ort", exact: true });
  await ort.click();
  await expect(trefferliste(page).getByRole("option", { name: "Guteborn" })).toBeVisible();
  await ort.press("Escape");
  await expect(trefferliste(page)).toHaveCount(0);
  await expect(dialog).toBeVisible();

  await ort.fill("Klein Neudorf");
  await expect(trefferliste(page)).toHaveCount(0);
  await ort.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("Ein gewählter oder getippter Ort zählt als Änderung beim Verlassen (#2550)", async ({ page }) => {
  const rueckfrage = page.getByRole("dialog", { name: "Ohne Speichern verlassen?" });
  const rechnungen = page.getByRole("link", { name: "Rechnungen", exact: true }).first();
  await gehe(page, "/kontakte/neu");
  await page.getByLabel("Name oder Firma").fill("Verlassen Ort GmbH");
  await page.getByLabel("PLZ", { exact: true }).fill("01945");
  await page.getByRole("button", { name: "Kontakt anlegen" }).click();
  await expect(page.getByRole("heading", { name: "Versionen" })).toBeVisible();
  await warteAufSeite(page);

  // Gewählt: kein Tippen im Feld, nur der Vorschlag
  const ort = page.getByRole("combobox", { name: "Ort", exact: true });
  await ort.click();
  await trefferliste(page).getByRole("option", { name: "Grünewald" }).click();
  await expect(ort).toHaveValue("Grünewald");
  await rechnungen.click();
  await expect(rueckfrage).toBeVisible();
  await rueckfrage.getByRole("button", { name: "Abbrechen" }).click();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByText("Gespeichert.")).toBeVisible();

  // Getippt
  await ort.fill("Klein Neudorf");
  await rechnungen.click();
  await expect(rueckfrage).toBeVisible();
  await rueckfrage.getByRole("button", { name: "Abbrechen" }).click();
});

test("Ein Ort, der wieder auf dem gespeicherten steht, fragt beim Verlassen nicht nach (#2550)", async ({ page }) => {
  // Wie bei den übrigen Feldern: Eine Eingabe, die man auf den Ausgangswert zurücksetzt, ist keine Änderung
  const rueckfrage = page.getByRole("dialog", { name: "Ohne Speichern verlassen?" });
  await gehe(page, "/kontakte/neu");
  await page.getByLabel("Name oder Firma").fill("Zurück Ort GmbH");
  await page.getByLabel("PLZ", { exact: true }).fill("01945");
  const ort = page.getByRole("combobox", { name: "Ort", exact: true });
  await ort.fill("Guteborn");
  await page.getByRole("button", { name: "Kontakt anlegen" }).click();
  await expect(page.getByRole("heading", { name: "Versionen" })).toBeVisible();
  await warteAufSeite(page);
  const adresse = page.url();

  // Vertippt und gleich zurückgenommen
  await ort.click();
  await ort.press("End");
  await ort.press("x");
  await ort.press("Backspace");
  await expect(ort).toHaveValue("Guteborn");
  await page.getByRole("link", { name: "Rechnungen", exact: true }).first().click();
  await expect(page).toHaveURL(/\/rechnungen$/);
  await expect(rueckfrage).toHaveCount(0);

  // Denselben Ort noch einmal aus der Liste gewählt
  await gehe(page, adresse);
  await warteAufSeite(page);
  await ort.click();
  await trefferliste(page).getByRole("option", { name: "Guteborn" }).click();
  await expect(ort).toHaveValue("Guteborn");
  await page.getByRole("link", { name: "Rechnungen", exact: true }).first().click();
  await expect(page).toHaveURL(/\/rechnungen$/);
  await expect(rueckfrage).toHaveCount(0);
});

// axe am Desktop prüft barrierefreiheit.spec.ts, das waagrechte Scrollen am Handy handy-felder.spec.ts
test("Formular am schmalsten Handy und in allen Themes ohne axe-Verstöße", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await gehe(page, "/kontakte/neu");
  expect(await axeVerstoesse(page)).toEqual([]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await kontrasteInThemes(page, ["/kontakte/neu"]);
});
