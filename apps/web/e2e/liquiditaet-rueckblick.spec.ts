import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { day, SESSION } from "./daten.ts";
import { axeVerstoesse } from "./einrichtung.ts";
import { HANDY } from "./kopfzeile.ts";
import { gehe } from "./warten.ts";

/*
 * Rückblick der Liquiditätsvorschau (#2539) mit der Momentaufnahme aus dem Grundbestand: von der Vorschau öffnen, je Monat
 * vergleichen, Link und unbekannte Aufnahme, Export als CSV und PDF, Handy, hell und dunkel. Den Zustand ohne Aufnahme prüft
 * LiquiditaetRueckblick.test.ts.
 */

test.use({ storageState: SESSION });

const SEITE = "/auswertungen/liquiditaet/rueckblick";
const AUFNAHME = day(-21);
const VERGLEICH = { name: "Vorhergesagter und tatsächlicher Kontostand" };

test("Liquidität: Rückblick aus der Vorschau öffnen, Stände und Gründe vergleichen, je Monat umschalten", async ({ page }) => {
  await gehe(page, "/auswertungen/liquiditaet");
  await page.locator(".page-head").getByRole("link", { name: "Rückblick" }).click();
  await expect(page).toHaveURL(/\/auswertungen\/liquiditaet\/rueckblick$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Rückblick");
  await expect(page.getByLabel("Vorschau vom")).toHaveValue(AUFNAHME);

  const tabelle = page.getByRole("table", VERGLEICH);
  await expect(tabelle.getByRole("columnheader", { name: "Woche" })).toBeVisible();
  // Noch nicht bekannte Wochen erst auf Wunsch
  await expect(tabelle.getByText("noch nicht bekannt")).toHaveCount(0);
  await page.getByRole("button", { name: /weitere Wochen zeigen$/ }).click();
  await expect(tabelle.getByText("noch nicht bekannt").first()).toBeVisible();
  // Kurve mit beiden Verläufen und Legende, nicht nur in Farbe unterschieden
  await expect(page.getByRole("list", { name: "Legende" }).getByRole("listitem")).toHaveText(["Tatsächlich", "Vorhergesagt"]);
  await expect(page.getByRole("heading", { name: /^Woher die Abweichung bis .* kommt$/ })).toBeVisible();
  await expect(page.getByRole("table", { name: /^Abweichung je Gruppe bis / }).getByRole("rowheader", { name: "Rechnungen" })).toBeVisible();

  const raster = page.getByLabel("Vergleich je", { exact: true });
  await raster.focus();
  await raster.selectOption("monat");
  await expect(page).toHaveURL(/raster=monat$/);
  await expect(tabelle.getByRole("columnheader", { name: "Monat" })).toBeVisible();
  await expect(raster).toBeFocused();
  await expect(page.getByRole("status").filter({ hasText: "Vergleich je Monat" })).toHaveCount(1);
});

test("Liquidität: Rückblick-Export als CSV und PDF mit Aufnahme und Raster (#2539)", async ({ page }) => {
  await gehe(page, `${SEITE}?aufnahme=${AUFNAHME}&raster=monat`);
  const kopf = page.locator(".page-head");
  for (const format of ["csv", "pdf"] as const) {
    const link = kopf.getByRole("link", { name: format.toUpperCase(), exact: true });
    await expect(link).toHaveAttribute("href", `/api/auswertungen/liquiditaet-rueckblick/${format}?aufnahme=${AUFNAHME}&raster=monat`);
    const download = page.waitForEvent("download");
    await link.click();
    const datei = await download;
    expect(datei.suggestedFilename()).toBe(`Liquidität-Rückblick-${AUFNAHME}-Mustermann-IT-Max-Mustermann.${format}`);
    const inhalt = await readFile((await datei.path())!);
    if (format === "csv") {
      expect(inhalt.toString("utf8")).toContain("Vergleich je;Monat");
      expect(inhalt.toString("utf8")).toContain("Vergleich je Monat");
    } else expect(inhalt.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  }
});

test("Liquidität: eine Aufnahme, die es nicht gibt, nennt der Rückblick und zeigt eine andere", async ({ page }) => {
  await gehe(page, `${SEITE}?aufnahme=2020-01-06`);
  await expect(page.getByText("Eine Aufnahme vom 06.01.2020 gibt es nicht")).toBeVisible();
  await expect(page.getByLabel("Vorschau vom")).toHaveValue(AUFNAHME);
});

test("Liquidität am Handy: der Rückblick steht ganz im Bild, jeder Betrag unter seinem Namen", async ({ page }) => {
  await page.setViewportSize(HANDY);
  await gehe(page, SEITE);
  const tabelle = page.getByRole("table", VERGLEICH);
  expect(await tabelle.evaluate((t) => t.scrollWidth - t.clientWidth)).toBeLessThanOrEqual(1);
  const zelle = tabelle.locator("td[data-label=Abweichung]").first();
  expect(await zelle.evaluate((td) => getComputedStyle(td, "::before").content)).toBe('"Abweichung"');
  const box = await zelle.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(HANDY.width);
  // CSV und PDF stehen zusammen in einer Zeile, nicht eins neben den Feldern und eins allein darunter (#2539)
  const kopf = page.locator(".page-head");
  const oben = async (name: string) => (await kopf.getByRole("link", { name, exact: true }).boundingBox())!.y;
  expect(await oben("CSV")).toBe(await oben("PDF"));
});

for (const modus of ["hell", "dunkel"]) {
  test(`Rückblick der Liquidität ohne Verstöße gegen die Barrierefreiheit (${modus})`, async ({ page }) => {
    await page.addInitScript((m) => localStorage.setItem("haben-modus", m), modus);
    await gehe(page, SEITE);
    await expect(page.locator(".line-vergleich")).toHaveCount(1);
    expect(await axeVerstoesse(page)).toEqual([]);
  });
}
