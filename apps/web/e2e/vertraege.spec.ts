import { addDays } from "@haben/core";
import { expect, type Locator, test } from "@playwright/test";
import { currentDay, SESSION } from "./daten.ts";
import { editorAbschnittOeffnen } from "./editor-abschnitte.ts";
import { axeVerstoesse } from "./einrichtung.ts";
import { HANDY } from "./kopfzeile.ts";
import { pickOption } from "./pick-option.ts";
import { vorlageAnlegen, vorlageLoeschen } from "./serie.ts";
import { gehe, mitServerAufrufen, warteAufSeite } from "./warten.ts";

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
/** Von heute aus, nicht mit day(): Termine und Fristen rechnet Haben ab heute, day(60) wäre Mitte Februar schon vorbei */
const inTagen = (tage: number) => addDays(currentDay(), tage);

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
  const url = await vorlageAnlegen(page, { name, preis: "240,00", intervall: "jährlich", naechste: inTagen(20), letzte: inTagen(60) });
  try {
    await gehe(page, "/auswertungen/vertraege");
    const einnahmen = page.getByRole("region", { name: "Feste Einnahmen" });
    // Oben, vor allem ohne nahes Ende
    const zeile = einnahmen.locator("tbody tr").first();
    await expect(zeile).toContainText(name);
    await expect(zeile.getByRole("cell", { name: "240,00 €", exact: true })).toBeVisible();
    await expect(zeile.getByRole("cell", { name: "20,00 €", exact: true })).toBeVisible();
    await expect(zeile.locator(".status-label")).toHaveText("Endet bald");
    await expect(zeile.locator(".status-detail")).toHaveText(`am ${datum(inTagen(60))}`);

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

test("Kündigung im Nachhinein abgerechneter Verträge (#4643): die Rechnung über den letzten Zeitraum kommt noch", async ({ page }) => {
  const ende = `${Number(inTagen(0).slice(0, 4)) + 1}-06-30`;
  const letzterTag = ende.replace("06-30", "07-01");
  const url = await vorlageAnlegen(page, { name: "Wartung im Nachhinein", preis: "89,00", intervall: "jährlich", naechste: letzterTag });
  try {
    await pickOption(page.getByLabel("Leistungszeitraum", { exact: true }), "Vergangener Zeitraum");
    const laufzeit = await editorAbschnittOeffnen(page, "Laufzeit und Kündigung");
    await laufzeit.getByLabel("Mindestlaufzeit bis (optional)", { exact: true }).fill(ende);
    await laufzeit.getByLabel("Kündigungsfrist (optional)", { exact: true }).fill("3");
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Speichern", exact: true }).click());
    const karte = page.getByRole("region", { name: "Kündigung", exact: true });
    await karte.getByRole("button", { name: "Abhaken", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: `Kündigung zum ${datum(ende)} abhaken?` });
    const haken = dialog.getByLabel(`Letzte Rechnung bis ${datum(letzterTag)} eintragen`, { exact: true });
    await expect(haken).toHaveAccessibleDescription(new RegExp(`Die letzte Rechnung am ${datum(letzterTag)} gilt für .* bis ${datum(ende)}\\.`));
    await haken.check();
    await mitServerAufrufen(page, () => dialog.getByRole("button", { name: "Abhaken", exact: true }).click());
    await expect(karte).toHaveCount(0);
    await expect(page.getByLabel("Letzte Rechnung bis (optional)", { exact: true })).toHaveValue(datum(letzterTag));
  } finally {
    await vorlageLoeschen(page, url);
  }
});

test("Laufzeit und Kündigung (#4050): an der Vorlage eintragen, unter Fristen getrennt sehen, abhaken und das Ende eintragen", async ({ page }) => {
  const name = "Wartung mit Laufzeit";
  const [ende, kuendigenBis] = [datum(inTagen(60)), datum(inTagen(46))];
  const url = await vorlageAnlegen(page, { name, preis: "89,00", naechste: inTagen(20) });
  try {
    const laufzeit = await editorAbschnittOeffnen(page, "Laufzeit und Kündigung");
    await laufzeit.getByLabel("Mindestlaufzeit bis (optional)", { exact: true }).fill(inTagen(60));
    // Ohne Kündigungsfrist speichert die Vorlage nicht, der Fehler steht am Feld
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await expect(laufzeit.getByLabel("Kündigungsfrist (optional)", { exact: true })).toHaveAccessibleDescription(/Kündigungsfrist fehlt/);
    await laufzeit.getByLabel("Kündigungsfrist (optional)", { exact: true }).fill("2");
    await pickOption(laufzeit.getByLabel("Einheit der Kündigungsfrist", { exact: true }), "Wochen");
    await laufzeit.getByLabel("Verlängert sich um Monate (optional)", { exact: true }).fill("12");
    await expect(laufzeit).toContainText(`Letzter Kündigungstag ${kuendigenBis}, Vertragsende ${ende}.`);
    await mitServerAufrufen(page, () => page.getByRole("button", { name: "Speichern", exact: true }).click());
    const karte = page.getByRole("region", { name: "Kündigung", exact: true });
    await expect(karte).toContainText(`Kündigen bis ${kuendigenBis}`);

    await gehe(page, "/auswertungen/vertraege");
    await expect(page.getByRole("row", { name: new RegExp(name) })).toContainText(`Kündigen bis ${kuendigenBis}`);

    // Unter Fristen in eigener Karte, nicht zwischen den Steuerfristen
    await gehe(page, "/fristen");
    const zeile = page.getByRole("region", { name: "Vertragsfristen" }).getByRole("row", { name: new RegExp(name) });
    await expect(zeile).toContainText(kuendigenBis);
    await expect(zeile).toContainText(ende);
    await expect(page.locator(".fristen-table").first()).not.toContainText(name);
    await page.setViewportSize(HANDY);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    expect(await axeVerstoesse(page)).toEqual([]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await zeile.getByRole("link", { name }).click();
    await expect(page).toHaveURL(url);
    await warteAufSeite(page);

    const abhaken = async (endeEintragen: boolean) => {
      await karte.getByRole("button", { name: "Abhaken", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: `Kündigung zum ${ende} abhaken?` });
      const haken = dialog.getByLabel(`Letzte Rechnung bis ${ende} eintragen`, { exact: true });
      await expect(haken).not.toBeChecked();
      if (endeEintragen) await haken.check();
      expect(await axeVerstoesse(page)).toEqual([]);
      await mitServerAufrufen(page, () => dialog.getByRole("button", { name: "Abhaken", exact: true }).click());
    };
    const letzte = page.getByLabel("Letzte Rechnung bis (optional)", { exact: true });
    await abhaken(false);
    await expect(karte).toContainText("Abgehakt");
    await expect(letzte).toHaveValue("");
    await mitServerAufrufen(page, () => karte.getByRole("button", { name: "Wieder öffnen", exact: true }).click());
    await abhaken(true);
    // Der Vertrag endet jetzt mit der Laufzeit: Es gibt nichts mehr zu kündigen
    await expect(karte).toHaveCount(0);
    await expect(letzte).toHaveValue(ende);
    await gehe(page, "/fristen");
    await expect(page.locator("main")).not.toContainText(name);
  } finally {
    await vorlageLoeschen(page, url);
  }
});
