import { readFileSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { addDays } from "@haben/core";
import { formatDate } from "../src/lib/format.ts";
import { currentDay, currentYear, SESSION } from "./daten.ts";
import { axeVerstoesse, bestaetigen, enterFreeText, faktenZeigen } from "./einrichtung.ts";
import { HANDY } from "./kopfzeile.ts";
import { pickOption } from "./pick-option.ts";
import { fokusAuf, gehe } from "./warten.ts";

/*
 * Fahrtenbuch (#1092): Fahrzeug anlegen, Kilometerstand und Fahrten eintragen, Lücke füllen, stornieren, als CSV laden, den
 * Privatanteil buchen, Fahrten aus CSV übernehmen (#4635). Nur diese Datei legt Fahrzeuge an; löschen lassen sie sich
 * nicht, eine Wiederholung nimmt deshalb ein weiteres. Alle Angaben sind erfunden.
 */

test.use({ storageState: SESSION });
// Der zweite Test braucht das Fahrzeug aus dem ersten
test.describe.configure({ mode: "serial" });

const HEUTE = currentDay();
const BEGINN = addDays(HEUTE, -20);
/** Von–bis statt „Ganzes Jahr“: Im Januar läge der Beginn sonst im Vorjahr */
const SEITE = `/fahrtenbuch?zeitraum=frei&von=${BEGINN}&bis=${HEUTE}`;

const eintraege = (page: Page) => page.getByRole("region", { name: /^Einträge / });
const zeile = (page: Page, text: string) => eintraege(page).getByRole("row").filter({ hasText: text });
const fahrtDialog = (page: Page) => page.getByRole("dialog", { name: /^Fahrt mit .* eintragen$/ });
const eintragen = (dialog: Locator) => dialog.getByRole("button", { name: "Eintragen", exact: true }).click();
const anteil = (page: Page) => page.locator(".card", { hasText: "Betrieblicher Anteil" }).locator(".kpi-value");

async function fahrzeugAnlegen(page: Page, name: string, art: "Privates Fahrzeug" | "Betriebliches Fahrzeug" = "Privates Fahrzeug") {
  const knopf = page.locator(".page-head").getByRole("button", { name: "Fahrzeug anlegen" });
  const erstes = await knopf.isVisible();
  if (erstes) await knopf.click();
  else {
    await page.getByRole("button", { name: "Weitere Aktionen zum Fahrzeug" }).click();
    await page.getByRole("menuitem", { name: "Weiteres Fahrzeug anlegen" }).click();
  }
  const dialog = page.getByRole("dialog", { name: "Fahrzeug anlegen" });
  await dialog.getByRole("button", { name: "Anlegen" }).click();
  await expect(dialog.getByText("Trag das Kennzeichen ein.")).toBeVisible();
  await expect(dialog.getByText("Wähl, ob das Fahrzeug privat oder betrieblich ist.")).toBeVisible();
  await dialog.getByLabel("Bezeichnung").fill(name);
  await dialog.getByLabel("Kennzeichen").fill("XX-HB 123");
  await dialog.getByRole("radio", { name: art }).check();
  await dialog.getByRole("button", { name: "Anlegen" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
  // Den Knopf für das erste Fahrzeug gibt es danach nicht mehr, der Knopf mit dem Menü bleibt
  await fokusAuf(
    page,
    erstes ? page.getByRole("status").filter({ hasText: `${name} angelegt.` }) : page.getByRole("button", { name: "Weitere Aktionen zum Fahrzeug" }),
  );
}

test("Fahrtenbuch: Fahrten eintragen, Lücke füllen, stornieren und als CSV laden", async ({ page }, testInfo) => {
  await gehe(page, SEITE);
  await fahrzeugAnlegen(page, `E2E Kombi ${testInfo.retry + 1}`);
  const neu = page.getByRole("button", { name: "Fahrt eintragen" }).first();

  await eintraege(page).getByRole("button", { name: "Fahrt eintragen" }).click();
  let dialog = fahrtDialog(page);
  await pickOption(dialog.getByRole("combobox", { name: "Art", exact: true }), "Nur Kilometerstand");
  await dialog.getByRole("textbox", { name: "Datum" }).fill(formatDate(BEGINN));
  await dialog.getByLabel("Kilometerstand", { exact: true }).fill("10000");
  await expect(dialog.getByRole("button", { name: "Eintragen", exact: true })).toHaveAccessibleDescription(/„Spät erfasst“/);
  await eintragen(dialog);
  await expect(dialog).toHaveCount(0);
  await expect(zeile(page, "Kilometerstand").filter({ hasText: "10.000" })).toContainText("Spät erfasst");
  // Der Knopf aus der leeren Liste ist weg
  await fokusAuf(page, page.getByRole("status").filter({ hasText: "Kilometerstand eingetragen." }));

  // Betriebliche Fahrt: erst die Pflichtangaben, dann der Hinweis auf 20 km ohne Aufzeichnung
  await neu.click();
  dialog = fahrtDialog(page);
  await expect(dialog.getByLabel("Kilometerstand zu Beginn")).toHaveValue("10.000");
  await eintragen(dialog);
  await expect(dialog.getByText("Trag das Ziel ein.")).toBeVisible();
  await fokusAuf(page, dialog.getByLabel("Kilometerstand am Ende"));
  await dialog.getByLabel("Kilometerstand zu Beginn").fill("10.020");
  await dialog.getByLabel("Kilometerstand am Ende").fill("10.100");
  await dialog.getByLabel("Ziel").fill("Hauptstraße 1, Musterstadt");
  await dialog.getByLabel("Zweck").fill("Workshop");
  await enterFreeText(dialog.getByRole("combobox", { name: /^Geschäftspartner/ }), "Muster & Partner");
  await expect(dialog.getByRole("button", { name: "Eintragen", exact: true })).toHaveAccessibleDescription(/fehlen 20\s+km/);
  expect(await axeVerstoesse(page, undefined, "dialog[open]")).toEqual([]);
  await eintragen(dialog);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Betriebliche Fahrt eingetragen.")).toBeVisible();
  await fokusAuf(page, neu);
  await expect(anteil(page)).toHaveText("80\u00a0%");
  expect(await axeVerstoesse(page)).toEqual([]);

  // Überschneidung: Der Server lehnt ab, die Eingaben bleiben stehen
  await neu.click();
  dialog = fahrtDialog(page);
  await pickOption(dialog.getByRole("combobox", { name: "Art", exact: true }), "Privatfahrt");
  await dialog.getByLabel("Kilometerstand zu Beginn").fill("10.090");
  await dialog.getByLabel("Kilometerstand am Ende").fill("10.120");
  await eintragen(dialog);
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByLabel("Kilometerstand am Ende")).toHaveValue("10.120");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();

  await zeile(page, "Ohne Aufzeichnung")
    .getByRole("button", { name: /als privat eintragen$/ })
    .click();
  dialog = fahrtDialog(page);
  await expect(dialog.getByLabel("Kilometerstand am Ende")).toHaveValue("10.020");
  await eintragen(dialog);
  await expect(dialog).toHaveCount(0);
  await expect(zeile(page, "Ohne Aufzeichnung")).toHaveCount(0);
  // Der Knopf an der Lücke ist weg, nach dem Storno auch der an der Fahrt: Der Fokus steht auf der Meldung
  await fokusAuf(page, page.getByRole("status").filter({ hasText: "Privatfahrt eingetragen." }));
  await expect(zeile(page, "Privatfahrt")).toContainText("20\u00a0km");
  await expect(anteil(page)).toHaveText("80\u00a0%");

  const fahrt = zeile(page, "Hauptstraße 1, Musterstadt");
  await fahrt.getByRole("button", { name: /stornieren$/ }).click();
  await faktenZeigen(page, "Datum", "Eintrag", "Kilometerstand");
  await bestaetigen(page, "Stornieren");
  await expect(fahrt.getByText("Storniert", { exact: true })).toBeVisible();
  await expect(fahrt.getByRole("button")).toHaveCount(0);
  await fokusAuf(page, page.getByRole("status").filter({ hasText: "Eintrag storniert." }));
  await expect(anteil(page)).toHaveText("0\u00a0%");

  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "CSV", exact: true }).click();
  const datei = await download;
  expect(datei.suggestedFilename()).toMatch(/^Fahrtenbuch-XX-HB-123-.*\.csv$/);
  const csv = readFileSync(await datei.path(), "utf8");
  // Storniert: ohne Kilometer, dafür mit dem Tag des Stornos
  expect(csv).toContain(`Betriebliche Fahrt;Hauptstraße 1, Musterstadt;;Workshop;Muster & Partner;10020;10100;;${HEUTE};nein;${HEUTE};`);
});

test("Fahrtenbuch am Handy: Liste und Dialog ohne waagrechtes Scrollen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await gehe(page, SEITE);
  const passt = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  expect(await passt()).toBe(true);
  await page.getByRole("button", { name: "Fahrt eintragen" }).first().click();
  await expect(fahrtDialog(page)).toBeVisible();
  expect(await fahrtDialog(page).evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  expect(await axeVerstoesse(page)).toEqual([]);
});

test("Fahrtenbuch: Privatanteil berechnen, buchen und stornieren", async ({ page }, testInfo) => {
  // Zwei Jahre zurück: Die Auswertungen der anderen Dateien vergleichen höchstens mit dem Vorjahr
  const jahr = currentYear() - 2;
  await gehe(page, `/fahrtenbuch?jahr=${jahr}&zeitraum=jahr`);
  await fahrzeugAnlegen(page, `E2E Transporter ${testInfo.retry + 1}`, "Betriebliches Fahrzeug");
  const karte = page.getByRole("region", { name: `Privatanteil ${jahr}` });
  const buchen = karte.getByRole("button", { name: "Privatanteil buchen" });
  await expect(karte).toContainText("wenn darin private Kilometer stehen");
  await expect(buchen).toHaveCount(0);

  for (const { art, von, bis } of [
    { art: "Betriebliche Fahrt", von: "1.000", bis: "1.800" },
    { art: "Privatfahrt", von: "1.800", bis: "2.000" },
  ]) {
    await page.getByRole("button", { name: "Fahrt eintragen" }).first().click();
    const dialog = fahrtDialog(page);
    await pickOption(dialog.getByRole("combobox", { name: "Art", exact: true }), art);
    await dialog.getByRole("textbox", { name: "Datum zu Beginn" }).fill(`10.05.${jahr}`);
    await dialog.getByRole("textbox", { name: "Datum am Ende" }).fill(`10.05.${jahr}`);
    await dialog.getByLabel("Kilometerstand zu Beginn").fill(von);
    await dialog.getByLabel("Kilometerstand am Ende").fill(bis);
    if (art === "Betriebliche Fahrt") {
      await dialog.getByLabel("Ziel").fill("Hauptstraße 1, Musterstadt");
      await dialog.getByLabel("Zweck").fill("Workshop");
      await enterFreeText(dialog.getByRole("combobox", { name: /^Geschäftspartner/ }), "Muster & Partner");
    }
    await eintragen(dialog);
    await expect(dialog).toHaveCount(0);
  }

  await buchen.click();
  const dialog = page.getByRole("dialog", { name: /^Privatanteil für .* buchen$/ });
  const berechnen = dialog.getByRole("button", { name: "Berechnen" });
  await dialog.getByLabel("Laufende Kosten mit Vorsteuer, netto (€)").fill("viel");
  await berechnen.click();
  await expect(dialog.getByText("Trag die Kosten als positiven Betrag ein")).toBeVisible();
  await expect(dialog.getByText("Trag ein, woher die Kosten stammen.")).toBeVisible();
  await fokusAuf(page, dialog.getByLabel("Laufende Kosten mit Vorsteuer, netto (€)"));
  expect(await axeVerstoesse(page, undefined, "dialog[open]")).toEqual([]);

  await dialog.getByLabel("Laufende Kosten mit Vorsteuer, netto (€)").fill("1.000");
  await dialog.getByLabel("Laufende Kosten ohne Vorsteuer (€)").fill("250,50");
  await dialog.getByLabel("Herkunft der Kosten").fill("Konten Kfz-Kosten und Kfz-Versicherung");
  await berechnen.click();
  // 200 von 1.000 km sind privat, also ein Fünftel
  const rueckfrage = page.getByRole("dialog", { name: /buchen\?$/ });
  await faktenZeigen(page, "Zeitraum", "Private Kilometer", "Entnahme", "Bemessungsgrundlage", "Umsatzsteuer 19 %", "Wird gebucht");
  await expect(rueckfrage.locator("dd")).toContainText([
    "",
    "200\u00a0km von 1.000\u00a0km",
    "250,10\u00a0€",
    "200,00\u00a0€",
    "38,00\u00a0€",
    "288,10\u00a0€",
  ]);
  await rueckfrage.getByRole("button", { name: "Abbrechen" }).click();
  await fokusAuf(page, berechnen);
  await expect(karte.getByRole("table")).toHaveCount(0);

  await berechnen.click();
  await bestaetigen(page, "Buchen");
  await expect(dialog).toHaveCount(0);
  const zeileGebucht = karte.getByRole("row").filter({ hasText: "Konten Kfz-Kosten" });
  await expect(zeileGebucht).toContainText("250,10\u00a0€");
  await fokusAuf(page, buchen);
  expect(await axeVerstoesse(page)).toEqual([]);

  await zeileGebucht.getByRole("button", { name: /stornieren$/ }).click();
  await expect(page.getByRole("dialog", { name: /^Privatanteil für .* stornieren\?$/ })).toBeVisible();
  await faktenZeigen(page, "Zeitraum", "Private Kilometer", "Entnahme", "Umsatzsteuer", "Gebucht");
  await bestaetigen(page, "Stornieren");
  await expect(zeileGebucht.getByText("Storniert", { exact: true })).toBeVisible();
  await fokusAuf(page, page.getByRole("status").filter({ hasText: /^Privatanteil für .* storniert\.$/ }));
});

async function csvVorschau(page: Page, ...zeilen: string[]) {
  const buffer = Buffer.from(["Datum;km von;km bis;Fahrtart;Ziel;Zweck", ...zeilen].join("\r\n"));
  await page.getByLabel("CSV-Datei").setInputFiles({ name: "fahrten.csv", mimeType: "text/csv", buffer });
  await page.getByRole("button", { name: "Vorschau", exact: true }).click();
}

test("Fahrtenbuch: Fahrten aus CSV übernehmen, beim zweiten Mal nur die neuen", async ({ page }, testInfo) => {
  const name = `E2E Import ${testInfo.retry + 1}`;
  await gehe(page, SEITE);
  await fahrzeugAnlegen(page, name);
  await page.getByRole("button", { name: "Aktionen für das Fahrtenbuch" }).click();
  await page.getByRole("menuitem", { name: "CSV importieren", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Was importieren" }).getByRole("link", { name: "Fahrten", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const fahrzeug = new URL(page.url()).searchParams.get("fahrzeug");

  const tag = formatDate(HEUTE);
  const fahrten = [`${tag};20000;20040;Geschäftlich;Musterstadt;Workshop`, `${tag};20040;20060;Privat;;`, `${tag};20060;20060;Privat;;`];
  const vorschau = page.getByRole("region", { name: "Vorschau" });

  // Ohne Kennzeichen in der Datei gilt das Fahrzeug, von dem aus der Import geöffnet ist
  await csvVorschau(page, ...fahrten, `${tag};20060;20100;Geschäftlich;Musterstadt;`);
  await expect(page.getByRole("combobox", { name: "Fahrzeug", exact: true })).toContainText(`${name} (XX-HB 123)`);
  await expect(vorschau.getByRole("status")).toContainText("2 neu, 0 Dubletten, 1 ohne Eintrag, 1 mit Fehlern.");
  await expect(vorschau.getByRole("row").filter({ hasText: "Zweck fehlt" })).toContainText("Fehler");
  expect(await axeVerstoesse(page)).toEqual([]);
  await vorschau.getByRole("button", { name: "2 Fahrten übernehmen" }).click();
  await fokusAuf(page, page.getByRole("status").filter({ hasText: "2 Fahrten übernommen, 1 Zeile ohne Eintrag und 1 fehlerhafte Zeile übersprungen." }));

  await csvVorschau(page, ...fahrten, `${tag};20060;20100;Geschäftlich;Musterstadt;Abnahme`);
  await expect(vorschau.getByRole("row").filter({ hasText: `Gibt es schon (Fahrzeug ${name})` })).toHaveCount(2);
  await vorschau.getByRole("button", { name: "1 Fahrt übernehmen" }).click();
  await expect(page.getByText("1 Fahrt übernommen, 2 Dubletten und 1 Zeile ohne Eintrag übersprungen.")).toBeVisible();

  await gehe(page, `${SEITE}&fahrzeug=${fahrzeug}`);
  await expect(eintraege(page).getByRole("row").filter({ hasText: "Musterstadt" })).toHaveCount(2);
  await expect(zeile(page, "Privatfahrt")).toHaveCount(1);
  await expect(anteil(page)).toHaveText("80\u00a0%");
});

test("Fahrtenbuch: Das beim CSV-Import gewählte Fahrzeug gilt auch für die nächste Datei", async ({ page }, testInfo) => {
  const [vorgeschlagen, gewaehlt] = [`E2E Vorschlag ${testInfo.retry + 1}`, `E2E Wahl ${testInfo.retry + 1}`];
  await gehe(page, SEITE);
  await fahrzeugAnlegen(page, gewaehlt);
  await fahrzeugAnlegen(page, vorgeschlagen);
  await page.getByRole("button", { name: "Aktionen für das Fahrtenbuch" }).click();
  await page.getByRole("menuitem", { name: "CSV importieren", exact: true }).click();
  const feld = page.getByRole("combobox", { name: "Fahrzeug", exact: true });
  const vorschau = page.getByRole("region", { name: "Vorschau" });
  const tag = formatDate(HEUTE);

  await csvVorschau(page, `${tag};500;;Privat;;`);
  await expect(feld).toContainText(vorgeschlagen);
  // Die Vorschau rechnet neu und sperrt das Feld solange; danach ist der Fokus wieder dort, am Handy auch nach dem Blatt
  const desktop = page.viewportSize()!;
  for (const [groesse, wahl] of [
    [HANDY, gewaehlt],
    [desktop, vorgeschlagen],
    [desktop, gewaehlt],
  ] as const) {
    await page.setViewportSize(groesse);
    await pickOption(feld, `${wahl} (XX-HB 123)`);
    await expect(feld).toContainText(wahl);
    await expect(feld).toBeFocused();
  }

  // Scheitert die Vorschau, bleibt es beim Fahrzeug, das noch dasteht
  await page.route("**/_serverFn/**", (route) => route.abort(), { times: 1 });
  await feld.click();
  await page.getByRole("option", { name: vorgeschlagen }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(feld).toContainText(gewaehlt);

  await csvVorschau(page, `${tag};500;520;Privat;;`);
  await expect(vorschau.getByRole("status")).toContainText("1 neu");
  await expect(feld).toContainText(gewaehlt);
  const zurueck = page.locator(".eyebrow").getByRole("link", { name: "Fahrtenbuch" });
  await expect(zurueck).toHaveAttribute("href", (await vorschau.getByRole("link", { name: "Zum Fahrtenbuch" }).getAttribute("href"))!);
  await zurueck.click();
  await expect(page.getByRole("heading", { name: gewaehlt, level: 2 })).toBeVisible();
});
