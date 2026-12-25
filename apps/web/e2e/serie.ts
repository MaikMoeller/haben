import type { Page } from "@playwright/test";
import { kopfAktion } from "./dauerbeleg.ts";
import { bestaetigen, kundeWaehlen } from "./einrichtung.ts";
import { pickOption } from "./pick-option.ts";
import { bezeichnungFeld } from "./positionen.ts";
import { gehe } from "./warten.ts";

/* Wiederkehrende Rechnungen anlegen und löschen, für Tests mit einer eigenen Vorlage neben dem Grundbestand */

interface Vorlage {
  name: string;
  /** Wie in der Auswahl, etwa „Rheinpixel GmbH · Köln“; ohne Angabe der erste Kunde */
  kunde?: string;
  /** Einzelpreis netto, etwa „240,00“ */
  preis: string;
  /** Wie in der Auswahl; ohne Angabe monatlich */
  intervall?: string;
  naechste: string;
  letzte?: string;
}

/** Legt die Vorlage an und gibt ihre Adresse zurück */
export async function vorlageAnlegen(page: Page, { name, kunde, preis, intervall, naechste, letzte }: Vorlage): Promise<string> {
  await gehe(page, "/rechnungen/wiederkehrend/neu");
  await page.getByLabel("Name der Vorlage", { exact: true }).fill(name);
  await kundeWaehlen(page, kunde);
  await page.getByLabel("Nächste Rechnung am").fill(naechste);
  if (intervall) await pickOption(page.getByLabel("Intervall", { exact: true }), intervall);
  if (letzte) await page.getByLabel("Letzte Rechnung bis (optional)", { exact: true }).fill(letzte);
  await bezeichnungFeld(page, 1).fill(name);
  await page.getByLabel("Einzelpreis netto Position 1 in Euro").fill(preis);
  await page.getByRole("button", { name: "Vorlage anlegen", exact: true }).click();
  await page.waitForURL(/\/rechnungen\/wiederkehrend\/[0-9a-f-]{36}$/);
  return page.url();
}

export async function vorlageLoeschen(page: Page, url: string): Promise<void> {
  await gehe(page, url);
  await kopfAktion(page, "Vorlage löschen");
  await bestaetigen(page, "Vorlage löschen");
  await page.waitForURL(/\/rechnungen\/wiederkehrend$/);
}
