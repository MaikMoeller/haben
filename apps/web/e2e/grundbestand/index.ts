import type { APIRequestContext, Browser } from "@playwright/test";
import { girokontoUndZahlungen, mobilfunkBelegBuchen } from "./bank.ts";
import { serverUmgebung } from "./server.ts";
import { lexwareUmzug } from "./umzug.ts";
import { auftragImArchiv, eigeneSeiteAnlegen, mieteAlsDauerbeleg, minijobAbrechnen, momentaufnahmeVorDreiWochen, ustVorauszahlung } from "./vorgaenge.ts";
import { mahnungErstellen, rechnungenFestschreiben } from "./rechnungen.ts";
import { firmaEinrichten, kontakteAnlegen, kontoAnlegen, kundennummerHinUndZurueck, mandatAnlegen } from "./stammdaten.ts";

/**
 * Der Grundbestand, den die Projekte „mit-daten“ lesen (playwright.config.ts), angelegt über die Server-Module statt über die
 * Oberfläche: dieselben Daten wie früher der Durchlauf app.spec.ts, in Sekunden statt Minuten. Nur das Konto entsteht über
 * Better Auth am laufenden Server, damit `request` danach angemeldet ist.
 */
export async function grundbestandAnlegen(request: APIRequestContext, browser: Browser): Promise<void> {
  serverUmgebung();
  const actor = await kontoAnlegen(request);
  await firmaEinrichten(actor);
  const kontakte = await kontakteAnlegen(actor);
  await kundennummerHinUndZurueck(actor, kontakte["Nordwerk Software GmbH"]!);
  await mandatAnlegen(actor, kontakte["Rheinpixel GmbH"]!);
  const rechnungen = await rechnungenFestschreiben(actor, kontakte);
  await mahnungErstellen(actor);
  const mobilfunk = await mobilfunkBelegBuchen(actor, browser, kontakte["Funknetz Mobil GmbH"]!);
  await girokontoUndZahlungen(actor, mobilfunk, rechnungen);
  await lexwareUmzug(actor);
  await auftragImArchiv(actor, browser);
  await eigeneSeiteAnlegen(actor);
  await minijobAbrechnen(actor);
  await mieteAlsDauerbeleg(actor);
  await ustVorauszahlung(actor);
  await momentaufnahmeVorDreiWochen();
  await (await import("../../src/server/db/index.ts")).closeDatabase();
}
