import { expect, type Locator, test } from "@playwright/test";
import { textPdf } from "../src/server/modules/belege/test-text-pdf.ts";
import { SESSION } from "./daten.ts";
import { belegLoeschen } from "./einrichtung.ts";
import { LAPTOP } from "./kopfzeile.ts";
import { gehe, warteAufSeite } from "./warten.ts";

/** Wort aus der Vorschau in ein Belegfeld übernehmen (#2289). */

test.use({ storageState: SESSION, viewport: LAPTOP });
test.describe.configure({ mode: "serial" });

const NAME = "wort-aus-vorschau.pdf";
const PDF = textPdf(["Kontor Nord GmbH\nRechnung KN-4711"]);
let adresse = "";

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage({ storageState: SESSION });
  await gehe(page, "/belege");
  await page.locator("input[type=file][multiple]").setInputFiles([{ name: NAME, mimeType: "application/pdf", buffer: Buffer.from(PDF) }]);
  await expect(page.getByText(`${NAME}: abgelegt.`)).toBeVisible();
  await page.getByRole("link", { name: new RegExp(NAME) }).click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  adresse = new URL(page.url()).pathname;
  await page.close();
});

test.afterAll(async ({ browser }) => {
  if (!adresse) return;
  const page = await browser.newPage({ storageState: SESSION });
  await page.goto(adresse);
  await belegLoeschen(page);
  await page.waitForURL((url) => url.pathname !== adresse);
  await page.close();
});

test("Wort aus der Vorschau in den Lieferanten übernehmen; gebuchte Belege haben keine Auswahl", async ({ page }) => {
  await gehe(page, adresse);
  const wahl = page.getByLabel("Wort übernehmen in");
  await expect(wahl).toBeVisible();
  // Wie auf der alten Seitenansicht: oben die Leiste, darunter die Wahl, dann die Seiten (Habens Leiste über `createToolbar`)
  const lage = async (l: Locator) => (await l.boundingBox())!;
  const [leiste, zeile, seiten] = await Promise.all([
    lage(page.getByRole("group", { name: "Ansicht", exact: true })),
    lage(page.locator(".beleg-ansicht-wahl")),
    lage(page.getByRole("region", { name: "Seitenansicht" })),
  ]);
  expect(zeile.y).toBeGreaterThanOrEqual(leiste.y + leiste.height - 1);
  expect(seiten.y).toBeGreaterThanOrEqual(zeile.y + zeile.height - 1);
  await expect(page.locator(".beleg-ansicht-wahl")).toContainText("Wort übernehmen in");
  await wahl.click();
  await page.getByRole("option", { name: "Rechnungssteller", exact: true }).click();
  await page
    .locator(".pdf-text-word")
    // Die Textebene hängt die Lücke zum nächsten Wort an („Kontor “); übernommen wird nur das Wort
    .filter({ hasText: /^Kontor\s*$/ })
    .click();
  await expect(page.getByLabel("Lieferant", { exact: true })).toHaveValue("Kontor");
  await expect(page.locator(".beleg-wort-wahl [role=status]")).toHaveText("„Kontor“ steht in Rechnungssteller.");

  // Der Grundbestand bucht den Dauerbeleg mit PDF-Vertrag vor mit-daten-3.
  await gehe(page, "/belege?status=alle");
  await page.getByRole("link", { name: /Hafen Immobilien GmbH MV-2026-17/ }).click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  await expect(page.getByText(/Gebucht .*festgeschrieben/)).toBeVisible();
  await expect(page.locator(".pdf-text-word").filter({ hasText: "Mietvertrag" })).toBeVisible();
  await expect(page.getByLabel("Wort übernehmen in")).toHaveCount(0);
});
