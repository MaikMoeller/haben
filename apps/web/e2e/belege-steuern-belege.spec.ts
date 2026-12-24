import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Locator, type Page, type Route, test } from "@playwright/test";
import { testClient } from "../src/server/test-db-client.ts";
import { abzugEinspielen } from "./abzug.ts";
import {
  aufBrutto,
  bezahlungWaehlen,
  bruttoFeld,
  nettoEintragen,
  nettoFeld,
  positionHinzufuegen,
  positionsKarte,
  satzFeld,
  steuerLautBeleg,
  summenWert,
  umsatzsteuerFeld,
  umsatzsteuerWaehlen,
} from "./beleg-positionen.ts";
import { receiptJpeg } from "./belegbild.ts";
import { day, YEAR } from "./daten.ts";
import { type Durchlauf, databaseUrlFuer } from "./durchlaeufe.ts";
import { belegLoeschen, belegMenue, bestaetigen, durchlaufSeite, ohneAxeVerstoesse, ueberSchnellsuche, weitereAngabenOeffnen } from "./einrichtung.ts";
import { eingabeNachAktion, fokusNachFehlschlag, gesperrtBisNeuGeladen, kurzNacheinanderSpeichern } from "./felder-sperre.ts";
import { waehleKategorie } from "./kategorie.ts";
import { LAPTOP, sichtbar } from "./kopfzeile.ts";
import { pickTaxRate } from "./pick-tax-rate.ts";
import { gehe, mitServerAufrufen, warteAufHydrierung, warteAufSeite } from "./warten.ts";

/**
 * Abschnitt von belege-steuern (#1742) mit eigenem Server und eigener Datenbank, parallel zu den anderen Abschnitten:
 * Belege erfassen und prüfen: Fehler beim Speichern, Beleg wechseln, § 13b und Brutto, die Abschnitte unter den
 * Positionen, das Verlassen eines Belegs mit Änderungen und nicht abziehbare Ausgaben in der EÜR. Kategorie, Privatanteil
 * und Dauerbelege stehen in belege-steuern-kategorien.spec.ts. Beginnt mit dem Abzug nach Einrichtung und Steuerdaten in
 * belege-steuern.spec.ts (e2e/abzug.ts).
 */

const DURCHLAUF = "belege-steuern-belege" satisfies Durchlauf;

test.describe.configure({ mode: "serial" });

let page: Page;
let pageErrors: string[] = [];

test.beforeAll(async ({ browser }) => {
  ({ page, pageErrors } = await durchlaufSeite(browser, await abzugEinspielen("belege-steuern", DURCHLAUF)));
});

test.afterAll(async () => {
  await page.context().close();
});

const go = (path: string) => gehe(page, path);

test("Beleg prüfen: Ein Fehler beim Speichern rollt unter den stehenden Kopf in den Blick (#356)", async ({ browser }) => {
  const vorher = page.viewportSize();
  await page.setViewportSize(LAPTOP);
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "meldung.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Funknetz Mobil GmbH") }]);
  await expect(page.getByText("meldung.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /meldung\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  await page.getByLabel("Lieferant", { exact: true }).fill("Funknetz Mobil GmbH");
  await page.getByLabel("Rechnungsnummer").fill("MF-0816");
  await page.getByLabel("Belegdatum").fill(day(-9));
  await waehleKategorie(page.getByLabel("Kategorie"), "telefon");
  await nettoEintragen(page, "38,57");
  // Unten auf der Seite: Gespeichert wird im stehenden Kopf, die Meldung steht über dem Formular (#1975)
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeGreaterThan(200);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const abbrechen = (route: Route) => (route.request().method() === "POST" ? route.abort() : route.continue());
  await page.route(/_serverFn/, abbrechen);
  await page.locator(".page-head").getByRole("button", { name: "Speichern" }).click();
  await sichtbar(page.locator("#beleg-form .banner-danger"));
  await page.unroute(/_serverFn/, abbrechen);
  // Der Beleg gehört nur diesem Test: die folgenden zählen die offenen Belege
  await belegLoeschen(page);
  await page.waitForURL(/\/belege(\?.*)?$/);
  if (vorher) await page.setViewportSize(vorher);
});

test("Beleg wechseln: J/K, Pfeiltasten und Wischen springen zum Nachbarn, ungespeicherte Änderungen fragen erst nach", async ({ browser }) => {
  await go("/belege");
  // Verschiedene Bilder, sonst legt Haben den zweiten Beleg nicht doppelt ab
  for (const [name, titel] of [
    ["wechsel-1.jpg", "Funknetz Mobil GmbH"],
    ["wechsel-2.jpg", "Bürobedarf Nord GmbH"],
  ] as const) {
    await page.locator("input[type=file][multiple]").setInputFiles([{ name, mimeType: "image/jpeg", buffer: await receiptJpeg(browser, titel) }]);
    await expect(page.getByText(`${name}: abgelegt.`)).toBeVisible();
  }
  // Ohne Belegdatum steht der zuletzt hochgeladene oben in der Liste
  await page
    .getByRole("link", { name: /wechsel-2\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  const datei = page.locator(".page-head .eyebrow");
  const position = page.getByRole("group", { name: "Zwischen Belegen wechseln" }).locator(".small");
  const ueberschrift = page.locator(".page-head h1");
  await expect(datei).toContainText("wechsel-2.jpg");
  await expect(position).toHaveText(/^1 von /);
  for (const [taste, ziel] of [
    ["j", "wechsel-1.jpg"],
    ["k", "wechsel-2.jpg"],
    ["ArrowRight", "wechsel-1.jpg"],
    ["ArrowLeft", "wechsel-2.jpg"],
  ] as const) {
    await ueberschrift.click();
    await page.keyboard.press(taste);
    await expect(datei).toContainText(ziel);
  }
  await expect(position).toHaveText(/^1 von /);

  // Am Handy: nach links wischen zum nächsten, nach rechts zum vorigen Beleg
  const wischen = (dx: number) =>
    ueberschrift.evaluate((el, dx) => {
      const punkt = (x: number) => new Touch({ identifier: 1, target: el, clientX: x, clientY: 200 });
      el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [punkt(200)] }));
      el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [punkt(200 + dx)] }));
    }, dx);
  await wischen(-120);
  await expect(datei).toContainText("wechsel-1.jpg");
  await expect(position).toHaveText(/^2 von /);
  await wischen(120);
  await expect(datei).toContainText("wechsel-2.jpg");

  // Im Eingabefeld bleibt „j“ ein Buchstabe; danach fragt der Wechsel erst nach (Abbrechen: „Beleg wechseln mit Änderungen“)
  const nummer = page.getByLabel("Rechnungsnummer");
  await nummer.press("j");
  await expect(nummer).toHaveValue("j");
  await expect(datei).toContainText("wechsel-2.jpg");
  // Esc führt zur Liste, erst nach der Rückfrage
  await ueberschrift.click();
  await page.keyboard.press("Escape");
  await bestaetigen(page, "Ohne Speichern wechseln");
  await page.waitForURL(/\/belege(\?.*)?$/);

  // Die Belege gehören nur diesem Test: die folgenden zählen die offenen Belege. Nach dem Löschen geht es zum nächsten offenen
  await page
    .getByRole("link", { name: /wechsel-2\.jpg/ })
    .first()
    .click();
  for (const ziel of ["wechsel-2.jpg", "wechsel-1.jpg"]) {
    await expect(datei).toContainText(ziel);
    await belegLoeschen(page);
  }
  await page.waitForURL(/\/belege(\?.*)?$/);
});

test("Beleg mit § 13b: Steuer selbst berechnet, gezahlt wird netto", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "cloud.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Cloud EMEA Ltd") }]);
  await expect(page.getByText("cloud.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /cloud\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  const steuer13b = () => summenWert(page, /von dir geschuldet/);
  // USt-IdNr. liegt in „Steuer und Währung“, die Überschrift zeigt sie auch zugeklappt
  await weitereAngabenOeffnen(page);
  await page.getByLabel(/^USt-IdNr\. des Lieferanten/).fill("IE6388047V");
  await expect(page.locator("details:has(> summary > #steuer-und-waehrung) > summary")).toContainText("USt-IdNr. IE6388047V");
  await nettoEintragen(page, "100");
  await expect(steuerLautBeleg(page, "19")).toBeEditable();
  await steuerLautBeleg(page, "19").fill("0");
  await expect(page.getByText(/meist Reverse Charge \(§ 13b\)/)).toBeVisible();
  await umsatzsteuerWaehlen(page, "eu");
  // Die Steuer rechnet Haben aus dem Netto, ein Feld „laut Beleg“ gibt es dafür nicht; gezahlt wird netto (#1975)
  await expect(steuer13b()).toHaveText(/^19,00\s€$/);
  await expect(steuerLautBeleg(page, "19")).toHaveCount(0);
  await expect(positionsKarte(page).getByRole("group", { name: "Beträge der Positionen" })).toHaveCount(0);
  // Die Kennzahlen stehen unter „Details“, der Hinweis am Feld nennt sie nicht
  await expect(page.getByText(/Kz 46/)).toBeHidden();
  await page.getByText("Details zur Voranmeldung", { exact: true }).click();
  await expect(page.getByText(/Netto in Kz 46, Steuer in Kz 47, Vorsteuer in Kz 67/)).toBeVisible();
  await expect(page.getByText("Zu zahlen (netto)")).toBeVisible();
  await nettoEintragen(page, "200");
  await expect(steuer13b()).toHaveText(/^38,00\s€$/);
  await pickTaxRate(satzFeld(page), "7");
  await expect(steuer13b()).toHaveText(/^14,00\s€$/);
  await umsatzsteuerWaehlen(page, "drittland");
  await expect(steuerLautBeleg(page, "7")).toHaveCount(0);
  const gespeichert = page.waitForResponse((r) => r.url().includes("/_serverFn/") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  expect((await gespeichert).ok()).toBe(true);
  await expect(page.getByRole("button", { name: "Speichern", exact: true })).toBeDisabled();
  // Altbestand: Die bisherige Maske erlaubte, selbst geschuldete Steuer manuell auf 0 zu setzen. Erst wenn die Seite
  // nach dem Speichern nichts mehr schreibt, und neu geladen erst, wenn die 0 gelesen wird: Sonst lädt das Formular
  // noch die alte Steuer und gilt nicht als ungespeichert (Wackler in der CI, #2305)
  await warteAufSeite(page);
  const id = page.url().split("/").pop()!;
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  try {
    await sql`update document_amounts set tax = 0 where document_id = ${id}`;
    await expect.poll(async () => (await sql`select tax from document_amounts where document_id = ${id}`).map((r) => r.tax)).toEqual([0]);
  } finally {
    await sql.end();
  }
  await page.reload();
  await warteAufHydrierung(page);
  await expect(steuer13b()).toHaveText(/^14,00\s€$/);
  // Die Korrektur ist ungespeichert, damit auch „Buchen“ sie zuerst persistiert.
  await expect(page.getByRole("button", { name: "Speichern", exact: true })).toBeEnabled();
  const korrigiert = page.waitForResponse((r) => r.url().includes("/_serverFn/") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  expect((await korrigiert).ok()).toBe(true);
  await expect(page.getByRole("button", { name: "Speichern", exact: true })).toBeDisabled();
  await page.reload();
  await warteAufHydrierung(page);
  await expect(steuer13b()).toHaveText(/^14,00\s€$/);
  // Auch gespeicherte Positionen müssen bei einer Änderung weiter automatisch rechnen.
  await nettoEintragen(page, "300");
  await expect(steuer13b()).toHaveText(/^21,00\s€$/);
  // Zurück zum normalen Beleg: Die Steuer laut Beleg lässt sich wieder eintragen und bleibt bei einem anderen Netto stehen
  await umsatzsteuerWaehlen(page, "");
  await expect(steuerLautBeleg(page, "7")).toBeEditable();
  await steuerLautBeleg(page, "7").fill("20,99");
  await nettoEintragen(page, "400");
  await expect(steuerLautBeleg(page, "7")).toHaveValue("20,99");
  // Nicht buchen: der Beleg würde die folgenden Auswertungen verändern
  await belegMenue(page, "Löschen");
  // Esc bricht nur die Rückfrage ab und bleibt beim Beleg
  const url = page.url();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".page-head").getByRole("button", { name: "Weitere Aktionen" })).toBeVisible();
  expect(page.url()).toBe(url);
  await belegLoeschen(page);
  await page.waitForURL(/\/belege(\?.*)?$/);
});

/** Beträge je Satz in Cent */
type Satz = [taxRate: number, net: number, tax: number];

/** Abrechnung über einen Zeitraum, deren Beträge Haben bis v0.19.1 falsch gespeichert hat: gilt als geändert, Speichern rechnet neu */
async function alteAbrechnung(browser: Browser, eingeben: () => Promise<void>, merker: Record<string, number | number[] | null>, alt: Satz[], neu: Satz[]) {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .first()
    .setInputFiles([{ name: "nebenkosten.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Beispiel Hausverwaltung") }]);
  await expect(page.getByText("nebenkosten.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /nebenkosten\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  await eingeben();
  const speichern = page.getByRole("button", { name: "Speichern", exact: true });
  const speichernUndWarten = async () => {
    const antwort = page.waitForResponse((r) => r.url().includes("/_serverFn/") && r.request().method() === "POST");
    await speichern.click();
    expect((await antwort).ok()).toBe(true);
    await expect(speichern).toBeDisabled();
  };
  await speichernUndWarten();
  // Den Merker der Abrechnung setzt nur die Auslesung. Erst schreiben, wenn die Seite nichts mehr schickt (wie bei § 13b oben)
  await warteAufSeite(page);
  const id = page.url().split("/").pop()!;
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  const betraege = async () =>
    (await sql`select tax_rate, net::int, tax::int from document_amounts where document_id = ${id} order by tax_rate desc`).map((r) => [
      r.tax_rate,
      r.net,
      r.tax,
    ]);
  try {
    await sql`update documents set abrechnung = ${sql.json(merker)} where id = ${id}`;
    for (const [satz, net, tax] of alt) await sql`update document_amounts set net = ${net}, tax = ${tax} where document_id = ${id} and tax_rate = ${satz}`;
    await page.reload();
    await warteAufHydrierung(page);
    // Ungespeichert, damit auch „Buchen“ die neuen Beträge zuerst speichert
    await expect(speichern).toBeEnabled();
    await speichernUndWarten();
    await expect.poll(betraege).toEqual(neu);
    await page.reload();
    await warteAufHydrierung(page);
    await expect(speichern).toBeDisabled();
  } finally {
    await sql.end();
  }
  // Nicht buchen: der Beleg würde die folgenden Auswertungen verändern
  await belegLoeschen(page);
  await page.waitForURL(/\/belege(\?.*)?$/);
}

test("Abrechnung mit Minus-Position: ein Entwurf mit alter Aufteilung gilt als geändert und rechnet beim Speichern neu (#3005)", async ({ browser }) => {
  const eingeben = async () => {
    await nettoEintragen(page, "100");
    await positionHinzufuegen(page);
    await nettoEintragen(page, "-20", 2);
    await positionHinzufuegen(page);
    await nettoEintragen(page, "80", 3);
    await pickTaxRate(satzFeld(page, 3), "7");
  };
  // Die Gutschrift über 20,00 € zählte wie weitere Kosten
  await alteAbrechnung(
    browser,
    eingeben,
    { aufwand: 18_080, zahlungen: [8_080], saldo: 10_000, kostensumme: 18_080, betrag: 10_000 },
    [
      [1900, 5_042, 958],
      [700, 3_738, 262],
    ],
    [
      [1900, 4_202, 798],
      [700, 4_673, 327],
    ],
  );
});

test("Abrechnung nach § 13b ohne Saldo: ein Entwurf mit herausgerechneter Steuer gilt als geändert und rechnet beim Speichern neu (#3005)", async ({
  browser,
}) => {
  const eingeben = async () => {
    await umsatzsteuerWaehlen(page, "eu");
    await nettoEintragen(page, "115,44");
  };
  const merker = { aufwand: 11_544, zahlungen: [], saldo: null, kostensumme: 11_544, betrag: 11_544 };
  await alteAbrechnung(browser, eingeben, merker, [[1900, 9_701, 1_843]], [[1900, 11_544, 2_193]]);
});

test("Beleg mit Bruttobetrag: Netto und Steuer vorgerechnet, Satzwechsel behält das Brutto (#917)", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "tankstelle.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Tankstelle Nord") }]);
  await expect(page.getByText("tankstelle.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /tankstelle\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  await bruttoFeld(page).fill("119,00");
  await expect(summenWert(page, /^Netto 19/)).toHaveText(/^100,00\s€$/);
  await expect(summenWert(page, /^USt 19/)).toHaveText(/^19,00\s€$/);
  // Anderer Satz: das Brutto bleibt, Netto und Steuer ändern sich
  await pickTaxRate(satzFeld(page), "7");
  await expect(bruttoFeld(page)).toHaveValue("119,00");
  await expect(summenWert(page, /^Netto 7/)).toHaveText(/^111,21\s€$/);
  await expect(summenWert(page, /^USt 7/)).toHaveText(/^7,79\s€$/);
  // Steuer laut Rechnung von Hand: das Gesamt folgt
  await steuerLautBeleg(page, "7").fill("7,78");
  await expect(summenWert(page, /^Gesamt/)).toHaveText(/^118,99\s€$/);
  // Bei § 13b zahlt man netto: Die Beträge stehen netto, umschalten lässt sich nicht
  await umsatzsteuerWaehlen(page, "eu");
  await expect(bruttoFeld(page)).toHaveCount(0);
  await expect(nettoFeld(page)).toHaveValue("111,21");
  await umsatzsteuerWaehlen(page, "");
  // Wieder brutto: aus dem Netto und der Steuer des Satzes, 111,21 € und 7,78 €
  await aufBrutto(page);
  await expect(bruttoFeld(page)).toHaveValue("118,99");
  // 0 % gibt es bei § 13b nicht: Haben stellt die Position auf 19 % und beim Abwählen wieder auf 0 %
  await pickTaxRate(satzFeld(page), "0");
  await umsatzsteuerWaehlen(page, "eu");
  await expect(satzFeld(page)).toHaveValue(/^19\s%$/);
  await umsatzsteuerWaehlen(page, "");
  await expect(satzFeld(page)).toHaveValue(/^0\s%$/);
  await expect(summenWert(page, /^Gesamt/)).toHaveText(/^118,99\s€$/);
  // Direkt aus Brutto an und ab: 11,93 € bleiben 11,93 €, obwohl 19 % auf 10,03 € netto 1,91 € statt 1,90 € ergeben
  await aufBrutto(page);
  await pickTaxRate(satzFeld(page), "19");
  await bruttoFeld(page).fill("11,93");
  await umsatzsteuerWaehlen(page, "eu");
  await expect(summenWert(page, /von dir geschuldet/)).toHaveText(/^1,91\s€$/);
  await umsatzsteuerWaehlen(page, "");
  await expect(nettoFeld(page)).toHaveValue("10,03");
  await expect(summenWert(page, /^Gesamt/)).toHaveText(/^11,93\s€$/);
  // Nicht buchen: die folgenden Tests zählen die Belege und Auswertungen
  await belegLoeschen(page);
  await page.waitForURL(/\/belege(\?.*)?$/);
});

test("Beleg prüfen: Seltenes ist eingeklappt, zeigt Gesetztes in der Überschrift und klappt bei einem Fehler auf (#1253)", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "weitere.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Schreibwaren Lindenhof e. K.") }]);
  await expect(page.getByText("weitere.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /weitere\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  const bereich = page.locator("details:has(> summary > #steuer-und-waehrung)");
  const ueberschrift = bereich.locator(":scope > summary");

  // Zu: die Felder sind nicht zu sehen, die Überschrift nennt die Währung
  await expect(bereich).toHaveJSProperty("open", false);
  await expect(ueberschrift).toHaveText("Steuer und WährungEUR");
  await expect(page.getByLabel(/^USt-IdNr\. des Lieferanten/)).toBeHidden();
  // Fälligkeit und Leistung stehen in den Belegdaten (#1975)
  await expect(page.getByLabel("Fällig am")).toBeVisible();

  // Was gesetzt ist, steht auch zugeklappt in der Überschrift
  await weitereAngabenOeffnen(page);
  await page.getByLabel(/^USt-IdNr\. des Lieferanten/).fill("DE123456789");
  await ueberschrift.click();
  await expect(bereich).toHaveJSProperty("open", false);
  await expect(ueberschrift).toContainText("USt-IdNr. DE123456789");

  // Die Notiz hat ihren eigenen Abschnitt (#355): zu, zugeklappt mit ihrer ersten Zeile im Titel
  const notiz = page.locator("details:has(> summary > #beleg-notiz)");
  await expect(notiz).toHaveJSProperty("open", false);
  await notiz.locator(":scope > summary").click();
  await page.getByRole("textbox", { name: "Notiz", exact: true }).fill("Für das Projekt Lindenhof\nzweite Zeile");
  await notiz.locator(":scope > summary").click();
  await expect(notiz).toHaveJSProperty("open", false);
  await expect(notiz.locator(":scope > summary")).toHaveText("NotizFür das Projekt Lindenhof");

  // Pflicht: Der Erwerb braucht die USt-IdNr. des Lieferanten aus der EU, das Feld liegt dann offen
  await umsatzsteuerWaehlen(page, "ig_erwerb");
  await expect(bereich).toHaveJSProperty("open", true);
  await expect(page.getByLabel(/^USt-IdNr\. des Lieferanten/)).toBeVisible();
  await umsatzsteuerWaehlen(page, "");

  // Fehler: Ein zugeklappter Bereich verschluckt ihn nicht, „Buchen“ klappt auf und setzt den Fokus aufs Feld
  await page.getByLabel("Währung", { exact: true }).fill("EU");
  await ueberschrift.click();
  await expect(bereich).toHaveJSProperty("open", false);
  await page.locator(".page-head").getByRole("button", { name: "Buchen", exact: true }).click();
  await expect(bereich).toHaveJSProperty("open", true);
  await expect(page.getByLabel("Währung", { exact: true })).toBeFocused();
  await expect(page.getByLabel("Währung", { exact: true })).toHaveAccessibleDescription(/drei Buchstaben/);

  // Barrierefrei mit aufgeklapptem Bereich, Fehlermeldung und den Details zur Umsatzsteuer, am Desktop und am Handy
  await umsatzsteuerWaehlen(page, "eu");
  await page.getByText("Details zur Voranmeldung", { exact: true }).click();
  const vorher = page.viewportSize();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    // Ganz unten wie in ohneAxeVerstoesse: Was je nach Lage halb unter Seitenkopf oder Aktionsleiste liegt, meldet axe sonst
    // als zu kleines Ziel
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
    expect(
      violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
      `Beleg mit „Steuer und Währung“ bei ${width} px`,
    ).toEqual([]);
  }
  if (vorher) await page.setViewportSize(vorher);

  // Der Beleg gehört nur diesem Test: die folgenden zählen die offenen Belege. Gibt es noch einen offenen, geht es dort weiter
  const belegUrl = page.url();
  await belegLoeschen(page);
  await expect(page).not.toHaveURL(belegUrl);
});

test("Beleg prüfen: Der Hinweis „Vor dem Buchen“ bleibt bei Änderungen stehen (#1253)", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "hinweis.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Druckhaus Elbe GmbH") }]);
  await expect(page.getByText("hinweis.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /hinweis\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  const hinweis = page.locator("#beleg-form .banner").filter({ hasText: "Vor dem Buchen:" });
  await expect(hinweis).toContainText("Lieferant fehlt");
  await expect(hinweis).not.toContainText("Stand der letzten Speicherung");
  // Eine Änderung nimmt den Hinweis nicht weg; er sagt, dass er den letzten gespeicherten Stand meint
  await page.getByLabel("Rechnungsnummer").fill("DE-2026-17");
  await expect(hinweis).toContainText("Lieferant fehlt");
  await expect(hinweis).toContainText("Stand der letzten Speicherung.");
  // Nach dem Speichern gilt er wieder für den Beleg, wie er jetzt ist
  await page.getByLabel("Lieferant", { exact: true }).fill("Druckhaus Elbe GmbH");
  const gespeichert = page.waitForResponse((r) => r.url().includes("/_serverFn/") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  expect((await gespeichert).ok()).toBe(true);
  await expect(hinweis).not.toContainText("Lieferant fehlt");
  await expect(hinweis).not.toContainText("Stand der letzten Speicherung");
  // Der Beleg gehört nur diesem Test: die folgenden zählen die offenen Belege. Gibt es noch einen offenen, geht es dort weiter
  const belegUrl = page.url();
  await belegLoeschen(page);
  await expect(page).not.toHaveURL(belegUrl);
});

test("Beleg prüfen: Ein Leistungsende vor dem Beginn setzt den Fokus aufs Feld in den Belegdaten (#1253)", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "zeitraum-fehler.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Schreibwaren Rosengasse e. K.") }]);
  await expect(page.getByText("zeitraum-fehler.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /zeitraum-fehler\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  // Der Leistungszeitraum endet vor seinem Beginn: Speichern setzt den Fokus aufs Feld, „Steuer und Währung“ bleibt zu
  await page.getByLabel("Leistung von").fill(day(-5));
  await page.getByLabel("Leistung bis").fill(day(-20));
  await page.getByLabel("Rechnungsnummer").fill("RG-4711");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByLabel("Leistung bis")).toBeFocused();
  await expect(page.getByLabel("Leistung bis")).toHaveAccessibleDescription(/Ende der Leistung liegt vor dem Beginn/);

  // Der Beleg gehört nur diesem Test: die folgenden zählen die offenen Belege. Gibt es noch einen offenen, geht es dort weiter
  const belegUrl = page.url();
  await belegLoeschen(page);
  await expect(page).not.toHaveURL(belegUrl);
});

test("Beleg prüfen: Ein Fehler des Servers zu einem Feld in „Steuer und Währung“ klappt den Bereich auf (#1253)", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "erwerb-server.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Papeterie Bordeaux SARL") }]);
  await expect(page.getByText("erwerb-server.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /erwerb-server\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  const bereich = page.locator("details:has(> summary > #steuer-und-waehrung)");
  const ustId = page.getByLabel(/^USt-IdNr\. des Lieferanten/);
  // Gespeicherter Erwerb, dem nur eine gültige USt-IdNr. fehlt: „FR1234“ hat nach dem Länderkennzeichen zu wenig Zeichen
  await page.getByLabel("Lieferant", { exact: true }).fill("Papeterie Bordeaux SARL");
  await page.getByLabel("Belegdatum").fill(day(-5));
  await waehleKategorie(page.getByLabel("Kategorie"), "buero");
  await nettoEintragen(page, "100,00");
  await weitereAngabenOeffnen(page);
  await ustId.fill("FR1234");
  await umsatzsteuerWaehlen(page, "ig_erwerb");
  const gespeichert = page.waitForResponse((r) => r.url().includes("/_serverFn/") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  expect((await gespeichert).ok()).toBe(true);
  await expect(page.getByRole("button", { name: "Speichern", exact: true })).toBeDisabled();

  // Der Hinweis „Vor dem Buchen“ nennt die USt-IdNr.: Das Feld liegt offen
  await expect(page.locator("#beleg-form .banner").filter({ hasText: "Vor dem Buchen:" })).toContainText("FR1234");
  await expect(bereich).toHaveJSProperty("open", true);
  await expect(ustId).toBeVisible();

  // Zugeklappt lehnt der Server das Buchen ab: Seine Meldung klappt den Bereich wieder auf
  await bereich.locator(":scope > summary").click();
  await expect(bereich).toHaveJSProperty("open", false);
  await page.locator(".page-head").getByRole("button", { name: "Buchen", exact: true }).click();
  await bestaetigen(page, "Buchen");
  await expect(page.locator("#beleg-form").getByText(/Noch nicht bereit: .*FR1234/)).toBeVisible();
  await expect(bereich).toHaveJSProperty("open", true);
  await expect(ustId).toBeVisible();

  // Der Beleg gehört nur diesem Test: die folgenden zählen die offenen Belege. Gibt es noch einen offenen, geht es dort weiter
  const belegUrl = page.url();
  await belegLoeschen(page);
  await expect(page).not.toHaveURL(belegUrl);
});

/**
 * Im Browser: wartet, bis jedes schon angestoßene toggle-Ereignis eines `<details>` gemeldet ist. Der Browser reiht es als
 * Aufgabe der Quelle „DOM manipulation“ ein (HTML-Standard, „queue a details toggle event task“); das einer Sonde, die erst
 * danach aufklappt, kommt aus derselben Quelle und damit nach allen früheren
 */
async function toggleAbwarten(): Promise<void> {
  const sonde = document.createElement("details");
  document.body.append(sonde);
  await new Promise((resolve) => {
    sonde.addEventListener("toggle", resolve, { once: true });
    sonde.open = true;
  });
  sonde.remove();
}

test("Beleg prüfen: Zuklappen und Wahl im selben Bild lassen „Steuer und Währung“ offen (#1253)", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "gleichzeitig.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Papeterie Nantes SARL") }]);
  await expect(page.getByText("gleichzeitig.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /gleichzeitig\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  const bereich = page.locator("details:has(> summary > #steuer-und-waehrung)");
  await weitereAngabenOeffnen(page);
  await page.getByLabel(/^USt-IdNr\. des Lieferanten/).fill("FR1234");
  // Das Ereignis des Aufklappens ist durch: der Zustand der Seite ist „offen“
  await page.evaluate(toggleAbwarten);
  // Der Browser meldet das Zuklappen erst mit einem späteren toggle-Ereignis: Wer im selben Bild den Erwerb wählt, braucht
  // das Feld offen. Jedes toggle-Ereignis des Bereichs hält fest, ob er danach offen ist. Die Liste der Umsatzsteuer ist
  // vorher offen, damit Zuklappen und Wahl im selben Bild geschehen
  await umsatzsteuerFeld(page).click();
  await page.evaluate(() => {
    const details = document.querySelector<HTMLDetailsElement>("details:has(> summary > #steuer-und-waehrung)")!;
    const offen: boolean[] = [];
    (window as unknown as { toggleOffen: boolean[] }).toggleOffen = offen;
    details.addEventListener("toggle", () => offen.push(details.open));
    const erwerb = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent?.startsWith("§ 1a, Erwerb aus der EU"))!;
    details.querySelector("summary")!.click();
    erwerb.click();
  });
  await page.evaluate(toggleAbwarten);
  // Kein Ereignis hat ihn zugeklappt, und er steht offen
  expect(await page.evaluate(() => (window as unknown as { toggleOffen: boolean[] }).toggleOffen)).not.toContain(false);
  await expect(bereich).toHaveJSProperty("open", true);
  // Mit der Tastatur: Enter klappt zu, Leertaste auf
  await bereich.locator(":scope > summary").focus();
  await page.keyboard.press("Enter");
  await expect(bereich).toHaveJSProperty("open", false);
  await page.keyboard.press("Space");
  await expect(bereich).toHaveJSProperty("open", true);

  // Der Beleg gehört nur diesem Test: die folgenden zählen die offenen Belege. Gibt es noch einen offenen, geht es dort weiter
  const belegUrl = page.url();
  await belegLoeschen(page);
  await expect(page).not.toHaveURL(belegUrl);
});

// Verlassen des Belegs (#2763): Die Tests legen eigene Belege an und räumen sie auf, die folgenden zählen offene Belege
const verlassenFrage = () => page.getByRole("dialog", { name: "Ohne Speichern verlassen?" });
const wechselFrage = () => page.getByRole("dialog", { name: "Ohne Speichern wechseln?" });
const navigationsLink = (name: string) => page.getByRole("link", { name, exact: true }).first();

/** Legt je Name einen Beleg ab (verschiedene Bilder, sonst gilt der zweite als doppelt) und gibt die Adressen in dieser Reihenfolge zurück */
async function belegeAblegen(browser: Browser, namen: string[]): Promise<string[]> {
  await go("/belege");
  for (const name of namen) {
    await page.locator("input[type=file][multiple]").setInputFiles([{ name, mimeType: "image/jpeg", buffer: await receiptJpeg(browser, `Verlassen ${name}`) }]);
    await expect(page.getByText(`${name}: abgelegt.`)).toBeVisible();
  }
  const adressen: string[] = [];
  for (const name of namen) {
    const href = await page
      .getByRole("link", { name: new RegExp(name.replace(".", "\\.")) })
      .first()
      .getAttribute("href");
    adressen.push(href!);
  }
  return adressen;
}

/** Den Beleg öffnen, bis hydriert, und die Rechnungsnummer ändern: ab hier hat das Formular ungespeicherte Änderungen */
async function belegAendern(adresse: string, nummer: string) {
  await go(adresse);
  await page.locator("#beleg-form").waitFor();
  await page.getByLabel("Rechnungsnummer").fill(nummer);
}

test("Beleg verlassen: Navigation, Zurück und Schnellsuche fragen mit Änderungen nach, ohne nicht, nach dem Speichern nicht mehr (#2763)", async ({
  browser,
}) => {
  // Am Desktop: Am Handy stünde die Navigation hinter „Menü“
  await page.setViewportSize({ width: 1440, height: 900 });
  const [adresse] = await belegeAblegen(browser, ["verlassen-nav.jpg"]);

  // Ohne Änderungen: kein Dialog
  await go(adresse!);
  await page.locator("#beleg-form").waitFor();
  await navigationsLink("Kontakte").click();
  await page.waitForURL(/\/kontakte$/);
  await expect(verlassenFrage()).toHaveCount(0);

  // Mit Änderungen über die Navigation: Abbrechen bleibt, die Eingabe steht noch; Bestätigen verlässt
  await belegAendern(adresse!, "VER-1");
  await navigationsLink("Kontakte").click();
  await expect(verlassenFrage()).toBeVisible();
  await expect(verlassenFrage()).toContainText("ungespeicherte Änderungen");
  await expect(wechselFrage()).toHaveCount(0);
  await verlassenFrage().getByRole("button", { name: "Abbrechen" }).click();
  await expect(verlassenFrage()).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${adresse}$`));
  await expect(page.getByLabel("Rechnungsnummer")).toHaveValue("VER-1");
  await navigationsLink("Kontakte").click();
  await bestaetigen(page, "Ohne Speichern verlassen");
  await page.waitForURL(/\/kontakte$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Zurück im Browser: ein Schritt im Verlauf, von der Liste zum Beleg und wieder zurück
  await go("/belege");
  await page.locator(`a[href="${adresse}"]`).click();
  await page.waitForURL(new RegExp(`${adresse}$`));
  await page.locator("#beleg-form").waitFor();
  await warteAufSeite(page);
  await page.getByLabel("Rechnungsnummer").fill("VER-2");
  await page.goBack();
  await expect(verlassenFrage()).toBeVisible();
  await verlassenFrage().getByRole("button", { name: "Abbrechen" }).click();
  await expect(page).toHaveURL(new RegExp(`${adresse}$`));
  await expect(page.getByLabel("Rechnungsnummer")).toHaveValue("VER-2");

  // Schnellsuche: eine Rückfrage, Bestätigen führt zum Ziel
  await ueberSchnellsuche(page, "Kontakte", /^Kontakte/);
  await expect(verlassenFrage()).toHaveCount(1);
  await bestaetigen(page, "Ohne Speichern verlassen");
  await page.waitForURL(/\/kontakte$/);

  // Gespeichert: keine Rückfrage, eine weitere Änderung fragt wieder
  await belegAendern(adresse!, "VER-3");
  const kopf = page.locator(".page-head");
  // Der Knopf ist schon während des Speicherns gesperrt: Ohne die Antwort abzuwarten, fragt der Klick danach unter Last nach
  await mitServerAufrufen(page, () => kopf.getByRole("button", { name: "Speichern" }).click());
  await expect(kopf.getByRole("button", { name: "Speichern" })).toBeDisabled();
  await warteAufSeite(page);
  await navigationsLink("Kontakte").click();
  await page.waitForURL(/\/kontakte$/);
  await expect(verlassenFrage()).toHaveCount(0);
  await belegAendern(adresse!, "VER-4");
  await navigationsLink("Kontakte").click();
  await expect(verlassenFrage()).toBeVisible();
  await verlassenFrage().getByRole("button", { name: "Abbrechen" }).click();

  // Der Beleg gehört nur diesem Test: die folgenden zählen die offenen Belege. Gibt es noch einen offenen, geht es dort weiter
  const belegUrl = page.url();
  await belegLoeschen(page);
  await expect(page).not.toHaveURL(belegUrl);
  await expect(verlassenFrage()).toHaveCount(0);
});

test("Beleg wechseln mit Änderungen: eine Rückfrage „Ohne Speichern wechseln?“, nie zusätzlich „verlassen“ (#2763)", async ({ browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Ohne Belegdatum steht der zuletzt abgelegte oben in der Liste: Er hat einen Nächsten, aber keinen Vorigen
  const [erster, zweiter] = await belegeAblegen(browser, ["wechseln-a.jpg", "wechseln-b.jpg"]);
  const blaettern = page.getByRole("group", { name: "Zwischen Belegen wechseln" });
  const ueberschrift = page.locator(".page-head h1");
  await belegAendern(zweiter!, "WE-1");
  await expect(blaettern.locator(".small")).toHaveText(/^1 von /);
  const adresse = new URL(page.url()).pathname;

  // Knopf, Taste und Esc: jedes Mal nur die Rückfrage zum Wechseln, Abbrechen bleibt auf dem Beleg
  for (const aktion of [
    () => blaettern.getByRole("button", { name: "Nächster" }).click(),
    async () => {
      await ueberschrift.click();
      await page.keyboard.press("j");
    },
    async () => {
      await ueberschrift.click();
      await page.keyboard.press("Escape");
    },
  ]) {
    await aktion();
    await expect(wechselFrage()).toBeVisible();
    await expect(verlassenFrage()).toHaveCount(0);
    await wechselFrage().getByRole("button", { name: "Abbrechen" }).click();
    await expect(wechselFrage()).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${adresse}$`));
    await expect(page.getByLabel("Rechnungsnummer")).toHaveValue("WE-1");
  }

  // Bestätigen wechselt, ohne dass danach eine zweite Rückfrage aufgeht
  await ueberschrift.click();
  await page.keyboard.press("j");
  await bestaetigen(page, "Ohne Speichern wechseln");
  await page.waitForURL(new RegExp(`${erster}$`));
  await warteAufSeite(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByLabel("Rechnungsnummer")).not.toHaveValue("WE-1");

  // Aufräumen: beide Belege löschen
  await belegLoeschen(page);
  await gehe(page, zweiter!);
  await belegLoeschen(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Beleg buchen und löschen mit Änderungen: „Buchen und weiter“, „Buchen“ und „Löschen“ verlassen ohne Rückfrage (#2763)", async ({ browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Der zuletzt abgelegte steht oben und hat einen nächsten offenen Beleg
  const [, oberster] = await belegeAblegen(browser, ["buchen-a.jpg", "buchen-b.jpg"]);
  const kopf = page.locator(".page-head");

  // Ungespeichert gebucht: „Buchen und weiter“ speichert, bucht und geht zum nächsten offenen Beleg
  await belegAendern(oberster!, "BU-1");
  await page.getByLabel("Lieferant", { exact: true }).fill("Verlassen Buchen GmbH");
  await page.getByLabel("Belegdatum").fill(day(-2));
  await waehleKategorie(page.getByLabel("Kategorie Position 1"), "buero");
  await nettoEintragen(page, "10,00");
  const gebucht = page.url();
  await kopf.getByRole("button", { name: "Buchen", exact: true }).click();
  await bestaetigen(page, "Buchen und weiter");
  await page.waitForURL((url) => url.toString() !== gebucht && /belege\/[0-9a-f-]{36}$/.test(url.pathname));
  await warteAufSeite(page);
  await expect(verlassenFrage()).toHaveCount(0);
  await expect(wechselFrage()).toHaveCount(0);

  // Gelöscht mit Änderungen: weiter zum nächsten Beleg oder zur Liste, ohne Rückfrage
  await page.getByLabel("Rechnungsnummer").fill("BU-2");
  const belegUrl = page.url();
  await belegLoeschen(page);
  await expect(page).not.toHaveURL(belegUrl);
  await expect(verlassenFrage()).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

// Die vier Tests zu #1824 teilen sich einen Beleg und stehen am Ende: Der letzte bucht ihn, die Tests davor zählen offene Belege
test("Beleg prüfen: Eingaben direkt nach dem Speichern bleiben erhalten (#1824)", async ({ browser }) => {
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "sperre.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Papierhaus Sperre GmbH") }]);
  await expect(page.getByText("sperre.jpg: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /sperre\.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await page.locator("#beleg-form").waitFor();
  const nummer = page.getByLabel("Rechnungsnummer");
  await page.getByLabel("Lieferant", { exact: true }).fill("Papierhaus Sperre GmbH");
  await nummer.fill("PS-0001");
  await eingabeNachAktion(page, {
    aktion: page.locator(".page-head").getByRole("button", { name: "Speichern" }),
    feld: nummer,
    text: "Gleich danach getippt",
    // Vor dem ersten Speichern heißt die Seite „Neuer Beleg“
    neuGeladen: page.getByRole("heading", { name: "Papierhaus Sperre GmbH", level: 1 }),
  });
});

test("Beleg prüfen: Kurz nacheinander gespeichert, baut sich das Formular jedes Mal neu auf (#1824)", async () => {
  // Der Beleg aus dem Test davor
  await kurzNacheinanderSpeichern({
    feld: page.getByLabel("Rechnungsnummer"),
    speichern: page.locator(".page-head").getByRole("button", { name: "Speichern" }),
    texte: ["PS-eins", "PS-zwei", "PS-drei"],
  });
});

test("Beleg prüfen: Speichern schlägt fehl, der Fokus steht danach wieder im Feld (#1824)", async () => {
  // Der Beleg aus den Tests davor; Enter speichert nur mit Änderungen, sonst ist „Speichern“ gesperrt
  const nummer = page.getByLabel("Rechnungsnummer");
  await nummer.fill("PS-Fehler");
  await fokusNachFehlschlag(page, nummer);
});

test("Beleg prüfen: Nach dem Buchen werden die Felder bis zum Neuaufbau nicht frei (#1824)", async () => {
  // Der Beleg aus den Tests davor; auf ihm bleiben, damit die Seite ihn neu lädt statt zum nächsten zu wechseln
  await page.getByLabel("Belegdatum").fill(day(-2));
  await waehleKategorie(page.getByLabel("Kategorie"), "buero");
  await nettoEintragen(page, "42,00");
  await page.locator(".page-head").getByRole("button", { name: "Buchen", exact: true }).click();
  await gesperrtBisNeuGeladen(page, {
    aktion: page.getByRole("dialog").getByRole("button", { name: "Buchen", exact: true }),
    feld: page.getByLabel("Rechnungsnummer"),
    neuGeladen: page.getByText(/Gebucht .*festgeschrieben/),
  });
});

test("EÜR: nicht abziehbare Bewirtung und Geschenke stehen nachrichtlich unter dem Ergebnis, Gewinn und Summen bleiben (#3114)", async ({ browser }) => {
  const euer = () => page.getByRole("table", { name: `Einnahmen-Überschuss-Rechnung ${YEAR}` });
  const nachrichtlichBewirtung = () => euer().getByRole("row", { name: /Nachrichtlich: Nicht abziehbare Bewirtungsaufwendungen \(30 %\)/ });
  const nachrichtlichGeschenke = () => euer().getByRole("row", { name: /Nachrichtlich: Nicht abziehbare Geschenke \(über 50 € je Empfänger und Jahr\)/ });
  const cents = async (zeile: Locator) => {
    const text = (await zeile.getByRole("cell").textContent()) ?? "";
    return Math.round(Number(text.replace(/[^\d,-]/g, "").replace(",", ".")) * 100);
  };
  const gewinn = () => euer().getByRole("row", { name: /^(Gewinn|Verlust) / });
  const summeAusgaben = () => euer().getByRole("row", { name: /^Summe Betriebsausgaben / });

  // Ohne solche Belege keine der Zeilen
  await go(`/auswertungen?jahr=${YEAR}`);
  await expect(euer()).toBeVisible();
  await expect(nachrichtlichBewirtung()).toHaveCount(0);
  await expect(nachrichtlichGeschenke()).toHaveCount(0);
  const gewinnVorher = await cents(gewinn());
  const ausgabenVorher = await cents(summeAusgaben());

  const buchen = async (datei: string, lieferant: string, nummer: string, kategorie: "bewirtung" | "geschenkeNichtAbziehbar", betrag: () => Promise<void>) => {
    await go("/belege");
    await page.locator("input[type=file][multiple]").setInputFiles([{ name: datei, mimeType: "image/jpeg", buffer: await receiptJpeg(browser, lieferant) }]);
    await expect(page.getByText(`${datei}: abgelegt.`)).toBeVisible();
    await page.getByRole("link", { name: datei }).first().click();
    await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
    await page.locator("#beleg-form").waitFor();
    await page.getByLabel("Lieferant", { exact: true }).fill(lieferant);
    await page.getByLabel("Rechnungsnummer").fill(nummer);
    await page.getByLabel("Belegdatum").fill(day(-4));
    await waehleKategorie(page.getByLabel("Kategorie"), kategorie);
    await betrag();
    await bezahlungWaehlen(page, "privat");
    await page.locator(".page-head").getByRole("button", { name: "Buchen", exact: true }).click();
    await bestaetigen(page, "Buchen");
    await expect(page.getByText(/Gebucht .*festgeschrieben/)).toBeVisible();
  };
  // Bewirtung 200,00 € netto: 140,00 € sind abziehbar, 60,00 € erscheinen nachrichtlich
  await buchen("eur-bewirtung.jpg", "Restaurant Seeblick", "RS-3114", "bewirtung", () => nettoEintragen(page, "200,00"));
  // Präsentkorb 119,00 € brutto über der Freigrenze: nicht abziehbar, mit der Vorsteuer (§ 4 Abs. 5 Satz 1 Nr. 1 EStG)
  await buchen("eur-geschenk.jpg", "Feinkost Hafenstraße", "FH-3114", "geschenkeNichtAbziehbar", async () => {
    await aufBrutto(page);
    await bruttoFeld(page).fill("119,00");
  });

  await go(`/auswertungen?jahr=${YEAR}`);
  await expect(nachrichtlichBewirtung()).toContainText("60,00");
  await expect(nachrichtlichGeschenke()).toContainText("119,00");
  // Unter dem Ergebnis, in der Reihenfolge der CSV: Bewirtung, Geschenke (vor einer Gewerbesteuer)
  const zeilen = euer().locator("tbody").last().getByRole("row");
  await expect(zeilen.nth(0)).toHaveClass(/euer-result/);
  await expect(zeilen.nth(1)).toContainText("Bewirtungsaufwendungen");
  await expect(zeilen.nth(2)).toContainText("Geschenke");
  // Betriebsausgaben: 140,00 € abziehbare Bewirtung und 38,00 € Vorsteuer.
  expect(await cents(summeAusgaben())).toBe(ausgabenVorher + 17_800);
  expect(await cents(gewinn())).toBe(gewinnVorher - 17_800);
  // Ein Jahr ohne solche Belege zeigt sie nicht
  await go(`/auswertungen?jahr=${YEAR - 1}`);
  await expect(page.getByRole("table", { name: `Einnahmen-Überschuss-Rechnung ${YEAR - 1}` })).toBeVisible();
  await expect(page.getByRole("row", { name: /Nachrichtlich: Nicht abziehbare/ })).toHaveCount(0);
});

test("Seiten mit den Daten dieses Abschnitts ohne axe-Verstöße", async () => {
  await ohneAxeVerstoesse(page, ["/belege"]);
});

test("Keine Fehler im Browser", async () => {
  expect(pageErrors).toEqual([]);
});
