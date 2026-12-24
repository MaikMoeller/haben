import { expect, type Page } from "@playwright/test";
import { axeVerstoesse } from "./einrichtung.ts";
import { gehe } from "./warten.ts";

/** Ein erfundenes Original aus einem anderen Programm, gerendert als PDF ohne eingebettete E-Rechnung */
export async function fremdesPdf(page: Page, nummer: string): Promise<Buffer> {
  const seite = await page.context().newPage();
  await seite.setContent(
    `<html><body style="font-family: sans-serif"><h1>Rechnung ${nummer}</h1><p>Webdesign Meier, Nürnberg</p><p>Netto 4.000,00 €, USt 19 % 760,00 €</p></body></html>`,
  );
  const pdf = await seite.pdf({ format: "A4" });
  await seite.close();
  return pdf;
}

export async function formularOeffnen(page: Page): Promise<void> {
  await gehe(page, "/rechnungen");
  await page.getByRole("button", { name: "Ausgangsrechnung hochladen" }).click();
  await expect(page.getByRole("heading", { name: "Ausgangsrechnung hochladen" })).toBeVisible();
}

export async function datei(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page.locator("input[type=file]").setInputFiles({ name, mimeType: "application/pdf", buffer });
  await expect(page.getByRole("form", { name: "Angaben zur Rechnung" })).toBeVisible();
}

/** Den Knopf im Formular drücken, ohne die Rückfrage zu beantworten; gibt den Dialog zurück */
export async function rueckfrage(page: Page, knopf = "Übernehmen") {
  await page.getByRole("button", { name: knopf, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Übernehmen samt der Rückfrage davor (#3293) */
export async function uebernehmen(page: Page, knopf = "Übernehmen"): Promise<void> {
  await (await rueckfrage(page, knopf)).getByRole("button", { name: knopf, exact: true }).click();
}

/** Die Karte „Ausgangsrechnung hochladen“ und eine offene Rückfrage */
const HOCHLADEN = "section[aria-labelledby=fremdrechnung-heading], dialog[open]";

/**
 * axe im gerade sichtbaren Zustand, hell am Desktop und dunkel am Handy (#3293). Geprüft werden Karte und Rückfrage,
 * nicht die Liste darunter. Mehr Läufe hoben fremdrechnung in der CI über die Grenze der Dauer (e2e/dauern.ts).
 */
export async function axeInAllenAnsichten(page: Page, zustand: string): Promise<void> {
  const vorher = page.viewportSize()!;
  for (const [colorScheme, size] of [
    ["light", vorher],
    ["dark", { width: 375, height: 812 }],
  ] as const) {
    // Ohne Übergänge: Sonst misst axe mitten im Farbwechsel
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.setViewportSize(size);
    // Ans Ende der Karte: Was gerade halb unter der Leiste mit „Beleg“ liegt, meldete axe als zu kleines Ziel
    await page
      .locator(HOCHLADEN)
      .first()
      .evaluate((karte) => karte.scrollIntoView({ block: "end" }));
    expect.soft(await axeVerstoesse(page, undefined, HOCHLADEN), `${zustand}, ${colorScheme}, ${size.width}px`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
  await page.setViewportSize(vorher);
}
