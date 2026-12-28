import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { SESSION } from "./daten.ts";
import { axeVerstoesse, INVOICES, type Kontakt, kontaktAnlegen } from "./einrichtung.ts";
import { gehe } from "./warten.ts";

/*
 * Übersicht offener Rechnungen am Kunden (#4060, docs/rechnungen-zahlung.md#offene-rechnungen-senden) mit dem Kunden aus dem
 * Grundbestand; nur lesend. Den Versand spielt rechnungen-abrechnung.spec.ts durch, Beträge und Protokoll prüfen die
 * Postgres-Tests (rechnungen/offene-rechnungen.test.ts).
 */

test.use({ storageState: SESSION });

// Nur seine Rechnung ist im Grundbestand noch offen, die beiden anderen sind bezahlt (grundbestand/bank.ts)
const RECHNUNG = INVOICES[2]!;
const KUNDE = RECHNUNG.customer.split(" · ")[0]!;
const PDF = /^Offene-Rechnungen-\d{4}-\d{2}-\d{2}-.+\.pdf$/;

async function seiteOeffnen(page: Page) {
  await gehe(page, "/kontakte");
  await page.getByRole("link", { name: KUNDE }).first().click();
  await page.getByRole("link", { name: "Offene Rechnungen senden" }).click();
  await page.waitForURL(/\/kontakte\/[0-9a-f-]{36}\/offene-rechnungen$/);
  await expect(page.getByRole("heading", { level: 1, name: "Offene Rechnungen" })).toBeVisible();
}

for (const [geraet, viewport] of [
  ["Desktop", { width: 1280, height: 900 }],
  ["Handy", { width: 375, height: 812 }],
] as const) {
  test(`Offene Rechnungen eines Kunden ansehen und als PDF herunterladen (${geraet})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await seiteOeffnen(page);
    const offen = page.getByRole("region", { name: "Offen", exact: true });
    await expect(offen.getByRole("link", { name: /^Rechnung \d{4}-\d{3}$/ })).toHaveCount(1);
    await expect(offen).toContainText(`Summe${RECHNUNG.gross}`);
    await expect(page.getByRole("region", { name: "Per E-Mail" })).toContainText("Mahnstufe, Buchungen und Rechnungen ändern sich nicht");
    expect(await axeVerstoesse(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Herunterladen" }).click();
    const datei = await download;
    expect(datei.suggestedFilename()).toMatch(PDF);
    expect(readFileSync(await datei.path(), "latin1").slice(0, 5)).toBe("%PDF-");
  });
}

test("Ohne offene Rechnung gibt es keinen Knopf am Kunden und kein Blatt", async ({ page, request }) => {
  const kontakt: Kontakt = { name: "ZZZ Ohne Offenes GmbH", street: "Gewerbering 9", zip: "93053", city: "Regensburg" };
  await kontaktAnlegen(page, kontakt);
  const adresse = new URL(page.url()).pathname;
  await expect(page.getByRole("link", { name: "Offene Rechnungen senden" })).toHaveCount(0);
  await gehe(page, `${adresse}/offene-rechnungen`);
  await expect(page.getByText(`Für ${kontakt.name} ist keine Rechnung offen.`)).toBeVisible();
  await expect(page.getByRole("link", { name: "Herunterladen" })).toHaveCount(0);
  const antwort = await request.get(adresse.replace("/kontakte/", "/api/offene-rechnungen/"));
  expect(antwort.status()).toBe(404);
  await gehe(page, adresse);
  await page.getByRole("button", { name: "Archivieren" }).click();
  await expect(page.getByRole("button", { name: "Wiederherstellen" })).toBeVisible();
});
