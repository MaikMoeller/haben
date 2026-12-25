import { expect, type Locator, test } from "@playwright/test";
import { day, SESSION } from "./daten.ts";
import { editorAbschnittOeffnen } from "./editor-abschnitte.ts";
import { axeVerstoesse } from "./einrichtung.ts";
import { HANDY } from "./kopfzeile.ts";
import { vorlageAnlegen, vorlageLoeschen } from "./serie.ts";
import { gehe, mitServerAufrufen } from "./warten.ts";

/*
 * Auswertungen › Verträge (#3887): der Dauerbeleg Miete aus dem Grundbestand und eine eigene wiederkehrende Rechnung, die
 * bald endet, bis zur Vorlage und wieder weg, wenn sie inaktiv ist; dazu die Ansicht am Handy. Andere Dateien legen nebenher
 * Vorlagen an, deshalb stehen hier keine Summen: Die prüfen packages/core/src/vertraege.test.ts und
 * auswertungen/vertraege.test.ts, den Filter nach Markenprofil markenprofile.spec.ts.
 */

test.use({ storageState: SESSION });

/** Freier Platz zwischen dem Text des nächsten Termins und dem Ende daneben, in px */
const abstandTerminEnde = (zeile: Locator) =>
  zeile.evaluate((tr) => {
    const text = document.createRange();
    text.selectNodeContents(tr.querySelector(".vertrag-naechster")!);
    return tr.querySelector(".vertrag-ende")!.getBoundingClientRect().left - text.getBoundingClientRect().right;
  });

const datum = (iso: string) => iso.split("-").reverse().join(".");

test("Verträge: über die Auswertungen öffnen, Fixkosten bis zum Dauerbeleg", async ({ page }) => {
  await gehe(page, "/auswertungen");
  await page.locator(".page-head").getByRole("link", { name: "Verträge" }).click();
  await expect(page).toHaveURL(/\/auswertungen\/vertraege$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Verträge");
  for (const kennzahl of ["Feste Einnahmen je Monat", "Feste Ausgaben je Monat", "Differenz je Monat"]) {
    await expect(page.locator(".card", { hasText: kennzahl }), kennzahl).toContainText(/€ im Jahr/);
  }
  const ausgaben = page.getByRole("region", { name: "Feste Ausgaben" });
  const miete = ausgaben.getByRole("row", { name: /Büromiete Hafenstraße/ });
  await expect(miete).toContainText("Hafen Immobilien GmbH");
  await expect(miete.getByRole("cell", { name: "monatlich", exact: true })).toBeVisible();
  // Netto: Die 95 € Vorsteuer aus 595 € kommen zurück
  await expect(miete.getByRole("cell", { name: "500,00 €", exact: true })).toHaveCount(2);
  await miete.getByRole("link", { name: "Büromiete Hafenstraße" }).click();
  await expect(page).toHaveURL(/\/dauerbelege\/[0-9a-f-]{36}$/);
});

test("Verträge: eine jährliche Rechnung zählt mit einem Zwölftel, steht vor dem Ende oben und inaktiv nicht mehr da", async ({ page }) => {
  const name = "Hosting mit Ende";
  const url = await vorlageAnlegen(page, { name, preis: "240,00", intervall: "jährlich", naechste: day(20), letzte: day(60) });
  try {
    await gehe(page, "/auswertungen/vertraege");
    const einnahmen = page.getByRole("region", { name: "Feste Einnahmen" });
    // Oben, vor allem ohne nahes Ende
    const zeile = einnahmen.locator("tbody tr").first();
    await expect(zeile).toContainText(name);
    await expect(zeile.getByRole("cell", { name: "240,00 €", exact: true })).toBeVisible();
    await expect(zeile.getByRole("cell", { name: "20,00 €", exact: true })).toBeVisible();
    await expect(zeile.locator(".status-label")).toHaveText("Endet bald");
    await expect(zeile.locator(".status-detail")).toHaveText(`am ${datum(day(60))}`);

    await page.setViewportSize(HANDY);
    await expect(zeile.locator(".vertrag-monat")).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    expect(await axeVerstoesse(page)).toEqual([]);
    // Auf dem schmalsten Handy stoßen Termin und Ende nicht aneinander
    await page.setViewportSize({ width: 320, height: 700 });
    expect(await abstandTerminEnde(zeile)).toBeGreaterThanOrEqual(8);
    await page.setViewportSize({ width: 1280, height: 900 });

    await zeile.getByRole("link", { name }).click();
    await expect(page).toHaveURL(url);
    const amTermin = await editorAbschnittOeffnen(page, "Am Termin");
    await amTermin.getByLabel("Vorlage aktiv", { exact: true }).uncheck();
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Speichern", exact: true }).click());
    await gehe(page, "/auswertungen/vertraege");
    await expect(page.getByRole("region", { name: "Feste Einnahmen" })).not.toContainText(name);
  } finally {
    await vorlageLoeschen(page, url);
  }
});
