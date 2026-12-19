import { TAX_TREATMENTS } from "@haben/core";
import { expect, type Page, test } from "@playwright/test";
import { day, SESSION } from "./daten.ts";
import { kopfAktion } from "./dauerbeleg.ts";
import { editorAbschnittKopf, editorAbschnittOeffnen, editorAbschnittOffen, editorAbschnittZuklappen } from "./editor-abschnitte.ts";
import { bestaetigen, kundeWaehlen } from "./einrichtung.ts";
import { pickOption } from "./pick-option.ts";
import { bezeichnungFeld } from "./positionen.ts";
import { gehe } from "./warten.ts";

/*
 * Der Editor der Serie (#3054, #2457, #355): Oben stehen die Karten „Vorlagedaten“ (Name, Kunde) und „Termine“ (nächste
 * Rechnung, Intervall, Ende, Leistungszeitraum), unter den Positionen die eingeklappten Abschnitte „Zahlung“, „Steuer“,
 * „E-Rechnung“ und „Am Termin“ (DESIGN.md, Beleg-Editoren). Wie im Rechnungseditor (rechnungen-abrechnung.spec.ts) stehen alle zu,
 * auch mit Gesetztem: Die Überschrift nennt den Wert, nur ein Fehler klappt auf. Eigenständig mit der Sitzung aus
 * dem Grundbestand, damit kein serieller Durchlauf gestört wird; jede Vorlage hier wird am Ende gelöscht.
 */

test.use({ storageState: SESSION });

const SERIE_ABSCHNITTE = ["Zahlung", "Steuer", "E-Rechnung", "Am Termin"];
const ANLEGEN = "Vorlage anlegen";

const zuklappen = (page: Page, name: string) => editorAbschnittZuklappen(page, name);
const kurz = (page: Page, name: string) => editorAbschnittKopf(page, name).locator(".form-section-kurz");

/** Name, Kunde und eine Position, damit nur ausfällt, was ein Test selbst verstellt */
async function vorlageAusfuellen(page: Page, name: string): Promise<void> {
  await page.getByLabel("Name der Vorlage", { exact: true }).fill(name);
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Wartung Serienabschnitte");
  await page.getByLabel("Einzelpreis netto Position 1 in Euro").fill("100,00");
}

async function vorlageLoeschen(page: Page, url: string): Promise<void> {
  await gehe(page, url);
  await kopfAktion(page, "Vorlage löschen");
  await bestaetigen(page, "Vorlage löschen");
  await page.waitForURL(/\/rechnungen\/wiederkehrend$/);
}

test("Serie: was eine Vorgabe hat, steht eingeklappt unter den Positionen, die Überschriften nennen das Gesetzte (#3054, #2457)", async ({ page }) => {
  await gehe(page, "/rechnungen/wiederkehrend/neu");
  // Alle vier Abschnitte starten zu; die Überschrift nennt die Vorgaben der Vorlage: Überweisung und das Zahlungsziel aus den
  // Firmendaten, die Steuerbehandlung, das Standardformat, Entwurf (zahlungKurz, steuerKurz, FORMAT_KURZ, terminKurz)
  for (const name of SERIE_ABSCHNITTE) await editorAbschnittOffen(page, name, false);
  await expect(kurz(page, "Zahlung")).toHaveText(/^Überweisung, \d+ Tage$/);
  await expect(kurz(page, "Steuer")).toHaveText(TAX_TREATMENTS.regulaer.kurz);
  await expect(kurz(page, "E-Rechnung")).toHaveText("ZUGFeRD");
  await expect(kurz(page, "Am Termin")).toHaveText("Als Entwurf anlegen");

  // Oben bleibt, was jede Serie braucht, auch Ende und Leistungszeitraum in der Karte „Termine“
  await expect(page.getByLabel("Name der Vorlage", { exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Kunde", exact: true })).toBeVisible();
  for (const feld of ["Nächste Rechnung am", "Intervall", "Letzte Rechnung bis (optional)", "Leistungszeitraum"]) {
    await expect(page.getByLabel(feld), feld).toBeVisible();
  }
  // Zu steht, was eine Vorgabe hat
  for (const feld of ["Zahlungsziel in Tagen", "Zahlungsart", "Umsatzsteuer", "E-Rechnungsformat", "Neue Rechnung"]) {
    await expect(page.getByLabel(feld, { exact: true }), feld).toBeHidden();
  }

  await vorlageAusfuellen(page, "Serie Abschnitte Werte");
  let url: string | null = null;
  try {
    // Gesetztes steht in der Überschrift, auch zugeklappt
    await editorAbschnittOeffnen(page, "Zahlung");
    await page.getByLabel("Zahlungsziel in Tagen", { exact: true }).fill("30");
    await expect(kurz(page, "Zahlung")).toHaveText("Überweisung, 30 Tage");
    await zuklappen(page, "Zahlung");
    await editorAbschnittOeffnen(page, "Am Termin");
    await pickOption(page.getByLabel("Neue Rechnung", { exact: true }), "Sofort festschreiben");
    await page.getByLabel("Vorlage aktiv", { exact: true }).uncheck();
    await expect(kurz(page, "Am Termin")).toHaveText("Sofort festschreiben, inaktiv");
    await zuklappen(page, "Am Termin");
    await expect(kurz(page, "Zahlung")).toHaveText("Überweisung, 30 Tage");
    await expect(kurz(page, "Am Termin")).toHaveText("Sofort festschreiben, inaktiv");

    // Zugeklappt Gesetztes geht beim Speichern mit; danach stehen die Abschnitte wieder zu, die Überschrift nennt es
    await page.getByRole("button", { name: ANLEGEN, exact: true }).click();
    await page.waitForURL(/\/rechnungen\/wiederkehrend\/[0-9a-f-]{36}$/);
    url = page.url();
    await gehe(page, url);
    for (const name of SERIE_ABSCHNITTE) await editorAbschnittOffen(page, name, false);
    await expect(kurz(page, "Zahlung")).toHaveText("Überweisung, 30 Tage");
    await expect(kurz(page, "Steuer")).toHaveText(TAX_TREATMENTS.regulaer.kurz);
    await expect(kurz(page, "E-Rechnung")).toHaveText("ZUGFeRD");
    await expect(kurz(page, "Am Termin")).toHaveText("Sofort festschreiben, inaktiv");
    // Aufgeklappt stehen die Werte in den Feldern
    await expect((await editorAbschnittOeffnen(page, "Zahlung")).getByLabel("Zahlungsziel in Tagen", { exact: true })).toHaveValue("30");
    const termin = await editorAbschnittOeffnen(page, "Am Termin");
    await expect(termin.getByLabel("Neue Rechnung", { exact: true })).toContainText("Sofort festschreiben");
    await expect(termin.getByLabel("Vorlage aktiv", { exact: true })).not.toBeChecked();
  } finally {
    if (url) await vorlageLoeschen(page, url);
  }
});

test("Serie: ein Fehler im zugeklappten Abschnitt klappt ihn auf und setzt den Fokus, ein Fehler in „Termine“ klappt nichts auf (#3054, #2457)", async ({
  page,
}) => {
  // Fehler vom Server fehlen mit Absicht: Was der Server an den Feldern der Abschnitte (RECURRING_FELDER) meldet, prüft der
  // Browser schon vorher mit denselben Regeln (Zahlungsziel, Fälligkeit, Befreiungshinweis, maxLength am Hinweis), und über die
  // Oberfläche lässt sich kein Wert senden, den nur der Server ablehnt. Die Namen, die der Server an den Feldern nennt, prüft
  // der Komponententest RECURRING_FELDER in RecurringAbschnitte.test.ts.
  const anlegen = page.getByRole("button", { name: ANLEGEN, exact: true });
  await gehe(page, "/rechnungen/wiederkehrend/neu");
  await vorlageAusfuellen(page, "Serie Abschnitte Fehler");

  // Prüfung im Browser: Zahlungsziel außerhalb von 0 bis 120 Tagen
  await editorAbschnittOeffnen(page, "Zahlung");
  const zahlungsziel = page.getByLabel("Zahlungsziel in Tagen", { exact: true });
  await zahlungsziel.fill("121");
  await zuklappen(page, "Zahlung");
  await anlegen.click();
  await editorAbschnittOffen(page, "Zahlung", true);
  await expect(zahlungsziel).toBeFocused();
  await expect(zahlungsziel).toHaveAccessibleDescription(/von 0 bis 120/);
  await expect(page).toHaveURL(/\/rechnungen\/wiederkehrend\/neu$/);
  await zahlungsziel.fill("14");
  await zuklappen(page, "Zahlung");

  // Steuerfrei ohne Befreiungshinweis
  await editorAbschnittOeffnen(page, "Steuer");
  const umsatzsteuer = page.getByLabel("Umsatzsteuer", { exact: true });
  await pickOption(umsatzsteuer, TAX_TREATMENTS.steuerfrei_vorsteuer.label);
  const hinweis = page.getByLabel("Hinweis zur Steuerbefreiung", { exact: true });
  await expect(hinweis).toHaveValue("");
  await zuklappen(page, "Steuer");
  await anlegen.click();
  await editorAbschnittOffen(page, "Steuer", true);
  await expect(hinweis).toBeFocused();
  await expect(hinweis).toHaveAccessibleDescription(/Trag die Befreiungsvorschrift ein/);
  await expect(page).toHaveURL(/\/rechnungen\/wiederkehrend\/neu$/);
  await pickOption(umsatzsteuer, TAX_TREATMENTS.regulaer.label);
  await zuklappen(page, "Steuer");

  // Letzte Rechnung vor der nächsten: Die Felder stehen in „Termine“ oben, kein Abschnitt klappt dafür auf
  await page.getByLabel("Nächste Rechnung am").fill(day(10));
  const ende = page.getByLabel("Letzte Rechnung bis (optional)", { exact: true });
  await ende.fill(day(5));
  await anlegen.click();
  await expect(ende).toBeFocused();
  await expect(ende).toHaveAccessibleDescription(/Letzte Rechnung darf nicht vor der nächsten liegen/);
  for (const name of SERIE_ABSCHNITTE) await editorAbschnittOffen(page, name, false);
  await expect(page).toHaveURL(/\/rechnungen\/wiederkehrend\/neu$/);
});

test("Serie: KOST1 und KOST2 je Position speichern, öffnen und getrennt leeren (#2521)", async ({ page }) => {
  await gehe(page, "/einstellungen?bereich=konten");
  const kostenstellen = page.getByRole("region", { name: "Kostenstellen", exact: true });
  const neu = kostenstellen.getByRole("form", { name: "Neue Kostenstelle" });
  const dimension = neu.getByRole("combobox", { name: "DATEV-Feld" });
  const kennung = "SERIE2521";
  let url: string | null = null;
  try {
    for (const [feld, name] of [
      ["KOST1", "Projekt"],
      ["KOST2", "Standort"],
    ] as const) {
      await pickOption(dimension, feld);
      await neu.getByLabel("Kennung").fill(kennung);
      await neu.getByLabel("Name", { exact: true }).fill(name);
      await neu.getByRole("button", { name: "Kostenstelle anlegen" }).click();
      await expect(kostenstellen.getByText(`${feld} · ${kennung}`, { exact: true })).toBeVisible();
    }

    await gehe(page, "/rechnungen/wiederkehrend/neu");
    await vorlageAusfuellen(page, "Serie Kostenstellen");
    await expect(page.getByRole("heading", { name: "Kostenstellen je Position", exact: true })).toBeVisible();
    await editorAbschnittOeffnen(page, "Kostenstellen je Position");
    const projekt = page.getByRole("combobox", { name: "KOST1 Position 1", exact: true });
    const standort = page.getByRole("combobox", { name: "KOST2 Position 1", exact: true });
    await pickOption(projekt, `${kennung} Projekt`);
    await pickOption(standort, `${kennung} Standort`);
    await page.getByRole("button", { name: ANLEGEN, exact: true }).click();
    await page.waitForURL(/\/rechnungen\/wiederkehrend\/[0-9a-f-]{36}$/);
    url = page.url();

    await gehe(page, url);
    await editorAbschnittOeffnen(page, "Kostenstellen je Position");
    await expect(projekt).toHaveText(`${kennung} Projekt`);
    await expect(standort).toHaveText(`${kennung} Standort`);
    await pickOption(standort, "Ohne Kostenstelle");
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await expect(page.getByText("Gespeichert.", { exact: true })).toBeVisible();

    await gehe(page, url);
    await editorAbschnittOeffnen(page, "Kostenstellen je Position");
    await expect(projekt).toHaveText(`${kennung} Projekt`);
    await expect(standort).toHaveText("Ohne Kostenstelle");
  } finally {
    if (url) await vorlageLoeschen(page, url);
    await gehe(page, "/einstellungen?bereich=konten");
    for (const feld of ["KOST1", "KOST2"]) {
      const archivieren = kostenstellen.getByRole("button", { name: `Kostenstelle ${feld} ${kennung} archivieren`, exact: true });
      if (await archivieren.isVisible()) await archivieren.click();
    }
  }
});
