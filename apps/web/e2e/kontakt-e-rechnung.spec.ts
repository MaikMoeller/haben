import { expect, type Page, test } from "@playwright/test";
import { buildEInvoice } from "@haben/dokumente";
import { sampleDocument } from "../../../packages/dokumente/src/samples.ts";
import { textPdf } from "../src/server/modules/belege/test-text-pdf.ts";
import { SESSION } from "./daten.ts";
import { axeVerstoesse, belegLoeschen, type Kontakt, kontaktAnlegen, lieferantWaehlen, weitereAngabenOeffnen } from "./einrichtung.ts";
import { gehe } from "./warten.ts";

/*
 * Hinweis „kann eine E-Rechnung nötig sein“ am Beleg (#4058, docs/belege.md#rechnungen-ohne-e-rechnung-ab-2027): Er folgt
 * Datum, Betrag und Lieferant im Formular, und der Vermerk am Lieferanten nimmt ihn für 2027 weg, ab 2028 nicht mehr. Eigener Lieferant und Beleg, am
 * Ende archiviert und gelöscht, weil die übrigen Tests von „mit-daten“ parallel laufen. Alle Stufen prüfen die Unit-Tests.
 */

test.use({ storageState: SESSION });

const LIEFERANT: Kontakt = { name: "ZZZ Büromöbel Beispiel KG", street: "Gewerbering 7", zip: "93053", city: "Regensburg" };
const DATEI = "zzz-bueromoebel.pdf";

/** Setzt den Vermerk auf der Seite des Kontakts; das Speichern ist erst mit der neuen Überschrift durch */
async function vermerken(page: Page, vermerk: string, ueberschrift: string) {
  await weitereAngabenOeffnen(page);
  await page.getByRole("combobox", { name: "E-Rechnung von diesem Lieferanten" }).selectOption({ label: vermerk });
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText(/Gespeichert/)).toBeVisible();
  await expect(page.locator("details.weitere-angaben > summary")).toContainText(ueberschrift);
}

test("Hinweis am Beleg ohne E-Rechnung ab 2027, bis der Lieferant einen Vermerk hat", async ({ page }) => {
  await kontaktAnlegen(page, LIEFERANT);
  const kontakt = page.url();
  await page.getByLabel("Lieferant", { exact: true }).check();
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText(/Gespeichert/)).toBeVisible();

  await gehe(page, "/belege");
  await page.locator("input[type=file][multiple]").setInputFiles([{ name: DATEI, mimeType: "application/pdf", buffer: Buffer.from(textPdf([DATEI])) }]);
  await expect(page.getByText(`${DATEI}: abgelegt.`)).toBeVisible();
  await page.getByRole("link", { name: new RegExp(DATEI) }).click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  const beleg = page.url();

  const hinweis = page.getByText(/kann eine E-Rechnung nötig sein/);
  const datum = page.getByLabel("Belegdatum");
  const brutto = page.getByLabel(/^Brutto/).first();
  await lieferantWaehlen(page, LIEFERANT.name);
  await brutto.fill("2.380,00");
  await datum.fill("31.12.2026");
  await expect(hinweis).toHaveCount(0);
  await datum.fill("15.03.2027");
  await expect(hinweis).toBeVisible();
  await expect(hinweis).toContainText("800.000 €");
  expect(await axeVerstoesse(page)).toEqual([]);
  await brutto.fill("250,00");
  await expect(hinweis).toHaveCount(0);
  await brutto.fill("2.380,00");
  await expect(hinweis).toBeVisible();
  // Gespeichert ist der Beleg, wenn der Knopf wieder gesperrt ist; eine Meldung gibt es hier nicht
  const speichern = page.getByRole("button", { name: "Speichern", exact: true });
  await speichern.click();
  await expect(speichern).toBeDisabled();
  await expect(page.getByText("Vor dem Buchen: Kategorie fehlt.")).toBeVisible();

  await gehe(page, kontakt);
  await vermerken(page, "darf 2027 noch Papier oder einfaches PDF schicken", "2027 noch ohne E-Rechnung");
  await gehe(page, beleg);
  await expect(datum).toHaveValue("15.03.2027");
  await expect(hinweis).toHaveCount(0);
  await datum.fill("20.01.2028");
  await expect(hinweis).toBeVisible();
  await expect(hinweis).not.toContainText("800.000 €");

  await gehe(page, kontakt);
  await vermerken(page, "Kleinunternehmer", "Lieferant ist Kleinunternehmer");
  await gehe(page, beleg);
  await datum.fill("20.01.2028");
  await expect(hinweis).toHaveCount(0);

  await gehe(page, beleg);
  await belegLoeschen(page);
  await gehe(page, kontakt);
  await page.getByRole("button", { name: "Archivieren" }).click();
  await expect(page.getByRole("button", { name: "Wiederherstellen" })).toBeVisible();
});

test("Kein Hinweis an einem ZUGFeRD-PDF ab 2027", async ({ page }) => {
  const name = "zzz-zugferd-2027.pdf";
  const { pdf } = await buildEInvoice(sampleDocument({ number: "ZZZ-ZUGFERD-2027" }));
  await gehe(page, "/belege");
  await page.locator("input[type=file][multiple]").setInputFiles([{ name, mimeType: "application/pdf", buffer: Buffer.from(pdf) }]);
  await expect(page.getByText(new RegExp(`${name}: `))).toBeVisible();
  await gehe(page, "/belege?status=pruefen&suche=ZZZ-ZUGFERD-2027");
  await page.getByRole("region", { name: "Belegliste" }).locator("a.table-row").click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  // Die Musterrechnung ist von 2026; ohne Leistungszeitraum zählt das Belegdatum, ihr Betrag liegt weit über 250 €
  await page.getByRole("textbox", { name: "Leistung von" }).fill("");
  await page.getByRole("textbox", { name: "Leistung bis" }).fill("");
  await page.getByRole("textbox", { name: "Belegdatum" }).fill("15.03.2027");
  await expect(page.getByText("Leer gilt das Belegdatum (15.03.2027).")).toBeVisible();
  await expect(page.getByText(/kann eine E-Rechnung nötig sein/)).toHaveCount(0);
  await gehe(page, page.url());
  await belegLoeschen(page);
});
