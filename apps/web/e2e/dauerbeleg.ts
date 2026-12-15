import type { Locator, Page } from "@playwright/test";
import { pickOption } from "./pick-option.ts";

/*
 * Das Formular des Dauerbelegs (#355): Karten „Vorlagedaten“ (mit der Vertragsnummer), „Termine“ und „Positionen“,
 * darunter eingeklappt „USt-IdNr. des Lieferanten“ und „Notiz“ (editorAbschnittOeffnen). Jede Position nennt ihre Felder
 * mit der Nummer: „Netto Position 1“, „Steuersatz Position 1“; der Steuersatz ist eine Auswahl (pickOption). Ohne
 * Steuerausweis heißt der Betrag „Betrag“, der Satz steht fest auf 0 % (satzFest).
 */

export type Nachweis = "Gesondert ausgewiesen" | "Kleinbetragsrechnung" | "Nicht ausgewiesen";

/** Was das Dokument zur Umsatzsteuer sagt, in der Karte „Vorlagedaten“ */
export const nachweisFeld = (page: Page): Locator => page.getByRole("combobox", { name: "Umsatzsteuer im Dokument", exact: true });

export const nachweisWaehlen = (page: Page, wahl: Nachweis): Promise<void> => pickOption(nachweisFeld(page), wahl);

/** Steuersatz einer Position; zeigt den Satz als Text, etwa „19 %“ */
export const satzFeld = (page: Page, position: number): Locator => page.getByRole("combobox", { name: `Steuersatz Position ${position}`, exact: true });

/** Ohne Steuerausweis: der Satz nur zum Lesen, „0 %“ */
export const satzFest = (page: Page, position: number): Locator => page.getByRole("textbox", { name: `Steuersatz Position ${position}`, exact: true });

export const satzWaehlen = (page: Page, position: number, satz: "19 %" | "7 %" | "0 %"): Promise<void> => pickOption(satzFeld(page, position), satz);

/** Netto, Umsatzsteuer oder Brutto einer Position, ohne Steuerausweis der Betrag */
export const betragFeld = (page: Page, art: "Netto" | "Umsatzsteuer" | "Brutto" | "Betrag", position: number): Locator =>
  page.getByRole("textbox", { name: `${art} Position ${position} in Euro`, exact: true });

/** Die Summen je Beleg unter den Positionen: Netto, Umsatzsteuer (mit Ausweis), Gesamt je Beleg */
export const summen = (page: Page): Locator => page.locator(".dauerbeleg-summen");

/** Pausieren, Fortsetzen, Beenden oder Vorlage löschen: im ⋯ des Kopfs, am Handy in der Leiste unten */
export async function kopfAktion(page: Page, name: "Pausieren" | "Fortsetzen" | "Beenden" | "Vorlage löschen"): Promise<void> {
  await page.locator(".page-head, .action-bar").getByRole("button", { name: "Weitere Aktionen" }).filter({ visible: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
