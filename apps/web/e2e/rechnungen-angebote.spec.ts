import { expect, type Locator, type Page, test } from "@playwright/test";
import postgres from "postgres";
import { textPdf } from "../src/server/modules/belege/test-text-pdf.ts";
import { currentDay, day, firstLink, YEAR } from "./daten.ts";
import { type Durchlauf, databaseUrlFuer } from "./durchlaeufe.ts";
import { kopfUnterkante, sichtbar, statusBleibtSichtbar } from "./kopfzeile.ts";
import { axeVerstoesse, bestaetigen, durchlaufSeite, gehe, kundeWaehlen, ohneAxeVerstoesse, rechnungFestschreiben, ueberSchnellsuche } from "./einrichtung.ts";
import { abzugEinspielen } from "./abzug.ts";
import { optionList, pickOption } from "./pick-option.ts";
import { sondergebietePruefen, sondergebietsLeistungsortPruefen } from "./sondergebiete.ts";
import { eingabeNachAktion, fokusNachFehlschlag, kurzNacheinanderSpeichern } from "./felder-sperre.ts";
import { bezeichnungFeld, alleBezeichnungsfelder } from "./positionen.ts";

/**
 * Abschnitt von rechnungen (#1742) mit eigenem Server und eigener Datenbank, parallel zu den anderen Abschnitten:
 * Angebote bis zur Abschlags- und Schlussrechnung, Versand per E-Mail mit Anhängen, Leistungen und ihre Abrechnung,
 * Verrechnung, „Bereits bezahlt“, Festschreiben nach dem Speichern, gesperrte Felder beim Speichern (auch der
 * wiederkehrenden Rechnung), Artikel-API, Kopieren und Zeiteinträge auf der Kontaktseite und umsatzsteuerliche
 * Sondergebiete.
 * Beginnt mit dem Abzug nach der Einrichtung mit drei Kunden und einer festgeschriebenen Rechnung in rechnungen.spec.ts
 * (e2e/abzug.ts).
 */

const DURCHLAUF = "rechnungen-angebote" satisfies Durchlauf;

test.describe.configure({ mode: "serial" });

let page: Page;
let pageErrors: string[] = [];

test.beforeAll(async ({ browser }) => {
  ({ page, pageErrors } = await durchlaufSeite(browser, await abzugEinspielen("rechnungen", DURCHLAUF)));
});

test.afterAll(async () => {
  await page.context().close();
});

const go = (path: string) => gehe(page, path);

test("Angebot festschreiben, annehmen und abrechnen", async () => {
  await go("/angebote/neu");
  await expect(page.getByRole("heading", { name: /^Angebot AN-\d{4}-001$/, level: 1 })).toBeVisible();
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Workshop Softwarearchitektur");
  await page.getByRole("button", { name: "Beschreibung ergänzen zu Position 1" }).click();
  await page.getByLabel("Beschreibung zu Position 1 (optional)").fill("Agenda nach Abstimmung\nzwei Tage vor Ort");
  await page.getByLabel("Menge Position 1").fill("16");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("110");
  // Bestellnummer des Kunden (BT-13) als eigenes Feld; geht in die Rechnung aus dem Angebot über (#389)
  await page.getByLabel("Bestellnummer (optional)").fill("4500012345");
  // Abweichende Lieferanschrift (#913): steht in der Vorschau und geht in die Rechnung aus dem Angebot über
  await page.getByLabel("Nur für diesen Beleg", { exact: true }).check();
  await page.getByLabel("Empfänger", { exact: true }).fill("Nordwerk Software GmbH, Lager Süd");
  await page.getByLabel("Straße und Hausnummer").fill("Lagerweg 7");
  await page.getByLabel("PLZ", { exact: true }).fill("80331");
  await page.getByLabel("Ort", { exact: true }).fill("München");
  await expect(page.getByLabel("Vorschau des Angebots")).toContainText("Lieferanschrift");
  await expect(page.getByLabel("Vorschau des Angebots")).toContainText("Dieses Angebot gilt bis zum");
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  await page.waitForURL(/angebote\/[0-9a-f-]{36}$/);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  const antwort = page.getByRole("region", { name: /Antwort des Kunden/ });
  await expect(antwort).toContainText("Offen", { timeout: 30_000 });
  await expect(page.getByText("2.094,40\u00a0€").first()).toBeVisible();

  // Abschlag aus dem Angebot: Rechnungsart und Angebot vorbelegt, den Betrag trägt man selbst ein; danach wieder verwerfen
  const angebotUrl = page.url();
  await antwort.getByRole("button", { name: "Abschlagsrechnung erstellen" }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByLabel("Rechnungsart")).toHaveValue("abschlag");
  await expect(page.getByRole("combobox", { name: /^Angebot\b/ }).locator("option:checked")).toHaveText(/^Angebot AN-\d{4}-001 vom/);
  await expect(bezeichnungFeld(page, 1)).toHaveValue(/^Abschlag gemäß Angebot AN-\d{4}-001 vom/);
  await page.getByRole("button", { name: "Entwurf löschen" }).click();
  await bestaetigen(page, "Entwurf löschen");
  await page.waitForURL(/\/rechnungen$/);
  await page.goto(angebotUrl);
  await page.waitForLoadState("networkidle");

  await antwort.getByRole("button", { name: "Rechnung erstellen", exact: true }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Workshop Softwarearchitektur");
  // Der Text zur Position geht aus dem Angebot in die Rechnung über
  await expect(page.getByLabel("Beschreibung zu Position 1 (optional)")).toHaveValue("Agenda nach Abstimmung\nzwei Tage vor Ort");
  await expect(page.getByLabel(/Hinweis auf der Rechnung/)).toHaveValue(/^Gemäß unserem Angebot AN-\d{4}-001 vom/);
  // Bestellnummer aus dem Angebot, als eigene Auftragsnummer (BT-14) dessen Nummer
  await expect(page.getByLabel("Bestellnummer (optional)")).toHaveValue("4500012345");
  await expect(page.getByLabel("Eigene Auftragsnummer (optional)")).toHaveValue(/^AN-\d{4}-001$/);
  await expect(page.getByLabel("Nur für diesen Beleg", { exact: true })).toBeChecked();
  await expect(page.getByLabel("Empfänger", { exact: true })).toHaveValue("Nordwerk Software GmbH, Lager Süd");
  // Den Entwurf wieder verwerfen; das Angebot lässt sich danach erneut abrechnen
  await page.getByRole("button", { name: "Entwurf löschen" }).click();
  await bestaetigen(page, "Entwurf löschen");
  await page.waitForURL(/\/rechnungen$/);
  await go("/angebote");
  await expect(page.getByRole("link", { name: /AN-\d{4}-001/ })).toContainText("Angenommen");

  // Zum angenommenen Angebot: Auftragsbestätigung als PDF; Lieferscheine entstehen an der festgeschriebenen Bestätigung (#2479)
  await page.getByRole("link", { name: /AN-\d{4}-001/ }).click();
  await page.waitForURL(/angebote\/[0-9a-f-]{36}$/);
  const response = await page.request.get((await page.getByRole("link", { name: "Auftragsbestätigung (PDF)" }).getAttribute("href"))!);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("application/pdf");

  await page.getByRole("link", { name: "Bestätigung festschreiben" }).click();
  await expect(page.getByText(/^Aus Angebot AN-/)).toBeVisible();
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await page.waitForURL(/\/auftragsbestaetigungen(?:\?|$)/);
  await expect(page.getByText(/^AB-\d{4}-001$/)).toBeVisible();

  // Am Angebot stehen die festgeschriebenen Bestätigungen; eine weitere ist erlaubt (später Teilmengen), der Dialog warnt
  await page.goto(angebotUrl);
  await page.waitForLoadState("networkidle");
  // Der Eintrag führt auf die Seite der Bestätigung (#2479), dort liegt das gespeicherte PDF
  const bestaetigungen = page.getByRole("region", { name: "Auftragsbestätigungen zu diesem Angebot" });
  await bestaetigungen.getByRole("link", { name: /^Auftragsbestätigung AB-\d{4}-001$/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Auftragsbestätigung AB-\d{4}-001$/ })).toBeVisible();
  const pdf = await page.getByRole("link", { name: "PDF herunterladen" }).getAttribute("href");
  expect((await page.request.get(pdf!)).headers()["content-type"]).toBe("application/pdf");
  await page.goto(angebotUrl);
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: "Bestätigung festschreiben" }).click();
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await expect(page.getByRole("dialog")).toContainText(
    /Zu diesem Angebot gibt es schon die Auftragsbestätigung AB-\d{4}-001\. Festschreiben legt eine weitere an\./,
  );
  await bestaetigen(page, "Abbrechen");
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("Auftrag direkt bestätigen und das gespeicherte PDF abrufen", async () => {
  await go("/auftragsbestaetigungen");
  for (const counter of [2, 3]) {
    await page.getByRole("link", { name: "Neue Auftragsbestätigung" }).click();
    await kundeWaehlen(page);
    await page.getByLabel("Bestellnummer (optional)").fill(`TEST-AUFTRAG-${counter}`);
    await bezeichnungFeld(page, 1).fill("Bausatz Beta");
    await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("25");
    await page.getByRole("button", { name: "Festschreiben" }).click();
    await bestaetigen(page, "Festschreiben");
    await page.waitForURL(/\/auftragsbestaetigungen(?:\?|$)/);
    const row = page.getByRole("row").filter({ hasText: new RegExp(`AB-\\d{4}-00${counter}`) });
    const file = row.getByRole("link", { name: /PDF herunterladen/ });
    const response = await page.request.get((await file.getAttribute("href"))!);
    expect(response.ok()).toBe(true);
    expect((await response.body()).subarray(0, 5).toString()).toBe("%PDF-");
  }
});

test("Lieferscheine zur Auftragsbestätigung: eigene Nummer, Restmenge, Übermenge als Hinweis (#2479)", async () => {
  // axe an Bestätigung, Entwurf und festgeschriebenem Lieferschein, am Desktop und am Handy
  test.slow();
  await go("/auftragsbestaetigungen");
  await page.getByRole("link", { name: /^AB-\d{4}-001$/ }).click();
  await page.waitForURL(/auftragsbestaetigungen\/[0-9a-f-]{36}$/);
  const bestaetigung = new URL(page.url()).pathname;
  const karte = page.getByRole("region", { name: "Lieferscheine" });
  await expect(karte).toContainText("Noch kein Lieferschein");
  await karte.getByRole("button", { name: "Lieferschein anlegen" }).click();
  await page.waitForURL(/lieferscheine\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1, name: "Lieferscheinentwurf" })).toBeVisible();
  // Vorgeschlagen ist die ganze offene Menge
  const menge = page.getByLabel("Diese Lieferung Position 1");
  await expect(menge).toHaveValue("16");
  // Die Mengentabelle bleibt in ihrer Karte, auch neben dem PDF am Desktop
  const tabelle = (await page.getByRole("table", { name: "Mengen je Position" }).boundingBox())!;
  const formular = (await page.getByRole("form", { name: "Lieferscheinentwurf" }).boundingBox())!;
  expect(tabelle.x + tabelle.width).toBeLessThanOrEqual(formular.x + formular.width);
  await menge.fill("10");
  // Text je Position wie über die REST-API (#2433): erst auf Klick, mehrzeilig, die Zeilen bleiben nach dem Speichern
  await page.getByRole("button", { name: "Zusatztext zu Position 1" }).click();
  await page.getByLabel("Zusatztext zu Position 1 (optional)").fill("S/N 1001\nS/N 1002");
  // Abweichende Lieferanschrift; neben dem PDF bricht sie nach der Breite des Formulars um, der Ort bleibt bedienbar
  await page.getByLabel("Nur für diesen Beleg", { exact: true }).check();
  const entwurf = page.getByRole("form", { name: "Lieferscheinentwurf" });
  await entwurf.getByLabel("Empfänger", { exact: true }).fill("Baustelle Nord");
  await entwurf.getByLabel("Straße und Hausnummer").fill("Feldweg 1");
  await entwurf.getByLabel("PLZ", { exact: true }).fill("24103");
  await entwurf.getByLabel("Ort", { exact: true }).fill("Kiel");
  expect((await entwurf.getByLabel("Ort", { exact: true }).boundingBox())!.width).toBeGreaterThan(120);
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  await expect(page.getByText("Entwurf gespeichert.")).toBeVisible();
  await gehe(page, new URL(page.url()).pathname);
  await expect(page.getByLabel("Zusatztext zu Position 1 (optional)")).toHaveValue("S/N 1001\nS/N 1002");
  await expect(entwurf.getByLabel("Ort", { exact: true })).toHaveValue("Kiel");
  await page.getByRole("button", { name: "Festschreiben" }).click();
  // Die Rückfrage nennt die Mengen, die danach als geliefert zählen
  await expect(page.getByRole("dialog")).toContainText("10\u00a0");
  await bestaetigen(page, "Festschreiben");
  const titel = page.getByRole("heading", { level: 1, name: /^Lieferschein LS-\d{4}-001$/ });
  await expect(titel).toBeVisible({ timeout: 30_000 });
  await expect(titel).toBeFocused();
  const pdf = await page.request.get((await page.getByRole("link", { name: "PDF herunterladen" }).getAttribute("href"))!);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  const festgeschrieben = new URL(page.url()).pathname;

  // Mit dem festgeschriebenen Lieferschein bleibt die Annahme des Angebots
  await page.getByRole("link", { name: /^Auftragsbestätigung AB-/ }).click();
  await page.getByRole("link", { name: "Zum Angebot" }).click();
  await page.waitForURL(/angebote\/[0-9a-f-]{36}$/);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("region", { name: "Lieferscheine" })).toContainText(/Lieferschein LS-\d{4}-001/);
  const antwort = page.getByRole("region", { name: /Antwort des Kunden/ });
  await expect(antwort).toContainText(/Bleibt angenommen: Lieferschein LS-\d{4}-001 ist festgeschrieben/);
  await expect(antwort.getByRole("button", { name: "Antwort zurücknehmen" })).toHaveCount(0);

  // Der nächste schlägt den Rest vor; mehr als offen ist ein Hinweis, keine Sperre
  await gehe(page, bestaetigung);
  await karte.getByRole("button", { name: "Lieferschein anlegen" }).click();
  await page.waitForURL(/lieferscheine\/[0-9a-f-]{36}$/);
  await expect(menge).toHaveValue("6");
  await menge.fill("7");
  await expect(page.getByRole("status").filter({ hasText: "Mehr als offen" })).toContainText("offen sind 6 ");
  await ohneAxeVerstoesse(page, [bestaetigung, festgeschrieben, new URL(page.url()).pathname]);
  await page.getByRole("button", { name: "Entwurf löschen" }).click();
  await bestaetigen(page, "Entwurf löschen");
  await page.waitForURL(new RegExp(`${bestaetigung}$`));
  await expect(karte.getByRole("link")).toHaveCount(1);
});

test("Angebot am Handy: Status bleibt beim Scrollen neben dem Titel sichtbar (#356)", async () => {
  const angebot = await firstLink(page, "/angebote", /^\/angebote\/[0-9a-f-]{36}$/);
  expect(angebot).not.toBeNull();
  await statusBleibtSichtbar(page, angebot as string);
});

test("Angebot mit Rabatt, Wahlpositionen und Zahlungsplan: Abschlag per Klick aus dem Plan", async () => {
  await go("/angebote/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Website Relaunch");
  await page.getByLabel("Einzelpreis netto Position 1 in Euro", { exact: true }).fill("10000");
  await page.getByRole("button", { name: "Rabatt hinzufügen zu Position 1" }).click();
  await page.getByLabel("Rabatt Position 1, Prozent oder Betrag").fill("10 %");
  await page.getByRole("button", { name: "Alternative hinzufügen zu Position 1" }).click();
  await bezeichnungFeld(page, "1a").fill("Website Relaunch mit Shop");
  await page.getByLabel("Einzelpreis netto Position 1a in Euro", { exact: true }).fill("12000");
  await optionalePositionHinzufuegen();
  await bezeichnungFeld(page, 2).fill("Schulung");
  await page.getByLabel("Einzelpreis netto Position 2 in Euro", { exact: true }).fill("1000");
  await page.getByLabel("Gesamtrabatt (optional)").fill("500");
  const vorschau = page.getByLabel("Vorschau des Angebots");
  // 10.000 € − 10 % = 9.000 €, Gesamtrabatt 500 € → 8.500 € netto, 10.115 € brutto; Alternative und Schulung zählen nicht
  // Alternative mit der Nummer ihrer Hauptposition, der Hinweis unter dem Betrag (#358)
  await expect(vorschau).toContainText("1a");
  await expect(vorschau).toContainText("Alternative zu Pos. 1");
  await expect(vorschau).toContainText("nicht in der Angebotssumme");
  await expect(vorschau).toContainText("abzüglich 10 % Rabatt (1.000,00 €)");
  await expect(vorschau).toContainText("10.115,00 €");

  const plan = page.getByRole("region", { name: "Zahlungsplan" });
  await plan.getByLabel("Vorlage übernehmen").selectOption("30/40/30");
  await expect(plan.getByText("2.550,00 € netto · 3.034,50 € brutto").first()).toBeVisible();
  await expect(plan.getByText("3.400,00 € netto · 4.046,00 € brutto")).toBeVisible();
  await expect(vorschau.locator('[data-teil="hinweise"]')).toContainText("2. Abschlag");
  await plan.getByLabel("Zahlungsplan auch in der Auftragsbestätigung").check();
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  await page.waitForURL(/angebote\/[0-9a-f-]{36}$/);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByRole("region", { name: /Antwort des Kunden/ })).toContainText("Offen", { timeout: 30_000 });

  // Auswahl des Kunden: Variante mit Shop und die Schulung
  const auswahl = page.getByRole("region", { name: "Auswahl des Kunden" });
  await auswahl.getByLabel(/Pos\. 1a Website Relaunch mit Shop/).check();
  await auswahl.getByLabel(/Pos\. 2 Schulung/).check();

  const zahlungsplan = page.getByRole("region", { name: "Zahlungsplan" });
  await expect(zahlungsplan).toContainText("Abgerechnet 0,00 € von 10.115,00 €");
  await zahlungsplan.getByRole("button", { name: "Abschlagsrechnung erstellen: Zahlung 1" }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByLabel("Rechnungsart")).toHaveValue("abschlag");
  // 30 % des Auftrags nach der Auswahl: 12.000 € + 1.000 € − 500 € = 12.500 € netto → 3.750 €
  await expect(bezeichnungFeld(page, 1)).toHaveValue(/^1\. Anzahlung 30 % gemäß Angebot AN-\d{4}-002 vom/);
  await expect(page.getByLabel("Einzelpreis netto Position 1 in Euro", { exact: true })).toHaveValue("3.750,00");
  await page.goBack();
  await page.waitForLoadState("networkidle");
  await expect(zahlungsplan).toContainText("Entwurf");
  await expect(zahlungsplan).toContainText("Abgerechnet 0,00 € von 14.875,00 €");
  const response = await page.request.get((await page.getByRole("link", { name: "Auftragsbestätigung (PDF)" }).getAttribute("href"))!);
  expect(response.status()).toBe(200);

  // Den Abschlag wieder verwerfen, damit Buchungen und Konten der übrigen Schritte unverändert bleiben
  await zahlungsplan.getByRole("link", { name: "Abschlagsrechnung (Entwurf)" }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "Entwurf löschen" }).click();
  await bestaetigen(page, "Entwurf löschen");
  await page.waitForURL(/\/rechnungen$/);
});

test("Rechnung mit Positions- und Gesamtrabatt in der Vorschau", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Beratung");
  await page.getByLabel("Menge Position 1").fill("10");
  await page.getByLabel("Einzelpreis netto Position 1 in Euro", { exact: true }).fill("100");
  await page.getByRole("button", { name: "Rabatt hinzufügen zu Position 1" }).click();
  await page.getByLabel("Rabatt Position 1, Prozent oder Betrag").fill("50");
  await page.getByLabel("Gesamtrabatt (optional)").fill("10 %");
  const vorschau = page.getByLabel("Vorschau der Rechnung");
  // 1.000 € − 50 € = 950 €, abzüglich 10 % = 855 € netto, 1.017,45 € brutto
  await expect(vorschau).toContainText("abzüglich 50,00 € Rabatt");
  await expect(vorschau).toContainText("Gesamtrabatt 10 %");
  await expect(vorschau).toContainText("1.017,45 €");
  await page.getByLabel("Gesamtrabatt (optional)").fill("2000");
  await expect(page.getByText("Der Gesamtrabatt ist höher als die Summe der Positionen")).toBeVisible();
  // „Entwurf speichern“ speichert nicht, sondern setzt den Fokus auf den Rabatt (DESIGN.md, Gesperrte Knöpfe)
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  await expect(page.getByLabel("Gesamtrabatt (optional)")).toBeFocused();
  await expect(page).toHaveURL(/\/rechnungen\/neu$/);
});

/** Bezeichnungen der Positionen von oben nach unten */
async function reihenfolge(): Promise<string[]> {
  return page.getByLabel(alleBezeichnungsfelder).evaluateAll((felder) => felder.map((f) => (f as HTMLInputElement).value));
}

/** Griff am Knopf fassen und mit der Maus bis unter das Ziel ziehen (dnd-kit startet erst nach 4 px Weg) */
async function ziehen(griff: string, ziel: string): Promise<void> {
  // Die Maus erreicht nur, was im Fenster steht; ohne das hinge das Ziehen an der Höhe der Zeilen darüber
  await page.getByRole("button", { name: griff }).scrollIntoViewIfNeeded();
  const von = (await page.getByRole("button", { name: griff }).boundingBox())!;
  const nach = (await page.getByRole("button", { name: ziel }).boundingBox())!;
  await page.mouse.move(von.x + von.width / 2, von.y + von.height / 2);
  await page.mouse.down();
  await page.mouse.move(von.x + von.width / 2, von.y + von.height / 2 + 10, { steps: 3 });
  await page.mouse.move(nach.x + nach.width / 2, nach.y + nach.height / 2 + 40, { steps: 15 });
  await page.mouse.up();
}

/** Im Angebot: optionale Position über den Pfeil an „Position hinzufügen“ (#358) */
async function optionalePositionHinzufuegen() {
  await page.getByRole("button", { name: "Weitere Arten von Positionen" }).click();
  await page.getByRole("menuitem", { name: "Optionale Position hinzufügen" }).click();
}

const positionen = () => page.locator('section[aria-labelledby="lines-heading"]');

test("Angebot: Alternative und optionale Position anlegen, umstellen und Hauptposition löschen (#358)", async () => {
  await go("/angebote/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Website");
  await page.getByLabel("Einzelpreis netto Position 1 in Euro", { exact: true }).fill("4800");
  await page.getByRole("button", { name: "Alternative hinzufügen zu Position 1" }).click();
  await bezeichnungFeld(page, "1a").fill("Website mit Shop");
  await page.getByRole("button", { name: "Alternative hinzufügen zu Position 1" }).click();
  await bezeichnungFeld(page, "1b").fill("Website mit Blog");
  await page.getByRole("button", { name: "Position hinzufügen", exact: true }).click();
  await bezeichnungFeld(page, 2).fill("Hosting");
  await page.getByLabel("Einzelpreis netto Position 2 in Euro", { exact: true }).fill("300");
  // Die zweite Alternative steht hinter der ersten, beide unter ihrer Hauptposition und mit deren Nummer
  await expect(positionen().getByText("Alternative zu Pos. 1")).toHaveCount(2);
  await expect(positionen().getByText("nicht in der Angebotssumme")).toHaveCount(2);

  // 1a in die Summe, hinter die Gruppe: 1b bleibt Alternative zu Pos. 1 und heißt jetzt 1a
  await page.getByRole("button", { name: "Mehr zu Position 1a", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Als eigene Position, mit 1b als Alternative" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Als eigene Position hinter Pos. 1" }).click();
  await expect(bezeichnungFeld(page, "1a")).toHaveValue("Website mit Blog");
  await expect(bezeichnungFeld(page, 2)).toHaveValue("Website mit Shop");
  // Die Zeile ist neu eingehängt, der Fokus steht wieder auf ihrem Menü
  await expect(page.getByRole("button", { name: "Mehr zu Position 2", exact: true })).toBeFocused();

  // 1a in die Summe, an ihrer Stelle: die folgende 1b gehört dann zu ihr
  await page.getByRole("button", { name: "Alternative hinzufügen zu Position 1" }).click();
  await bezeichnungFeld(page, "1b").fill("Website mit App");
  await page.getByRole("button", { name: "Mehr zu Position 1a", exact: true }).click();
  await page.getByRole("menuitem", { name: "Als eigene Position, mit 1b als Alternative" }).click();
  await expect(bezeichnungFeld(page, 2)).toHaveValue("Website mit Blog");
  await expect(bezeichnungFeld(page, "2a")).toHaveValue("Website mit App");
  await expect(positionen().getByText("Alternative zu Pos. 2")).toHaveCount(1);

  // Optional anbieten, bis nur Pos. 2 zählt: dort fehlt „Als optional anbieten“
  for (const nummer of ["1", "3", "4"]) {
    await page.getByRole("button", { name: `Mehr zu Position ${nummer}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Als optional anbieten" }).click();
  }
  await expect(positionen().getByText("Optional", { exact: true })).toHaveCount(3);
  await page.getByRole("button", { name: "Mehr zu Position 2", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Als optional anbieten" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Hauptposition löschen: ihre Alternative rückt nach; danach fehlt „Entfernen“ an der einzigen Position, die zählt
  await page.getByRole("button", { name: "Position 2 entfernen" }).click();
  await expect(bezeichnungFeld(page, 2)).toHaveValue("Website mit App");
  await expect(positionen().getByText(/Alternative zu Pos/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Position 2 entfernen" })).toHaveCount(0);
  await expect(positionen().getByRole("alert")).toHaveCount(0);

  // axe am Editor mit Alternativen und optionalen Positionen, am Desktop und am Handy; die leere Seite prüft barrierefreiheit.spec.ts
  await page.getByRole("button", { name: "Alternative hinzufügen zu Position 2" }).click();
  const vorher = page.viewportSize()!;
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 320, height: 720 },
  ]) {
    await page.setViewportSize(viewport);
    // Ganz unten steht die Aktionsleiste am Handy an ihrem Platz und deckt kein Feld halb zu; sonst hinge target-size davon
    // ab, welche Zeile beim Fokus gerade an ihrer Kante steht
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    expect(await axeVerstoesse(page), `${viewport.width} px`).toEqual([]);
  }
  await page.setViewportSize(vorher);
});

test("Angebot: Beschreibung und Rabatt per Knopf, Einzelpreis netto/brutto im Kopf, Angebotssumme mit Hinweis (#358)", async () => {
  await go("/angebote/neu");
  await kundeWaehlen(page);
  const titel = bezeichnungFeld(page, 1);
  await expect(titel).toHaveAttribute("placeholder", "Position 1");
  // Leere Beschreibung und leerer Rabatt stehen als Knopf da; der Knopf legt den Fokus in das neue Feld
  const beschreibung = page.getByLabel("Beschreibung zu Position 1 (optional)");
  await expect(beschreibung).toHaveCount(0);
  await page.getByRole("button", { name: "Beschreibung ergänzen zu Position 1" }).click();
  await expect(beschreibung).toBeFocused();
  await expect(beschreibung).toHaveAttribute("placeholder", "Beschreibung zu Position 1");
  await expect(page.getByRole("button", { name: "Beschreibung ergänzen zu Position 1" })).toHaveCount(0);
  const rabatt = page.getByLabel("Rabatt Position 1, Prozent oder Betrag");
  await expect(rabatt).toHaveCount(0);
  await page.getByRole("button", { name: "Rabatt hinzufügen zu Position 1" }).click();
  await expect(rabatt).toBeFocused();
  await rabatt.fill("10 %");
  await titel.fill("Beratung");
  await page.getByLabel("Menge Position 1").fill("10");
  await page.getByLabel("Einzelpreis netto Position 1 in Euro", { exact: true }).fill("100");

  // Angebotssumme nach dem Rabatt; der Hinweis erst, wenn etwas nicht zählt
  const summe = positionen().locator(".angebotssumme");
  await expect(summe).toContainText("Angebotssumme (netto)900,00 €");
  await expect(summe).not.toContainText("zählen nicht mit");
  await optionalePositionHinzufuegen();
  await bezeichnungFeld(page, 2).fill("Wartung");
  await page.getByLabel("Einzelpreis netto Position 2 in Euro", { exact: true }).fill("500");
  await expect(summe).toContainText("900,00 €");
  await expect(summe).toContainText("Optionale Positionen und Alternativen zählen nicht mit");
  // Eine Position mit Beschreibung und Rabatt zeigt beide Felder, die neue nur die Knöpfe
  await expect(page.getByRole("button", { name: "Beschreibung ergänzen zu Position 2" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Rabatt hinzufügen zu Position 1" })).toHaveCount(0);

  const kopf = positionen().locator(".line-row.head");
  await expect(kopf).toContainText("Einzelpreis netto");
  await page.getByLabel("Preise", { exact: true }).selectOption("brutto");
  await expect(kopf).toContainText("Einzelpreis brutto");
  // Der Name für Screenreader sagt dasselbe wie der Kopf
  await expect(positionen().locator('input[placeholder="0,00"]').first()).toHaveAccessibleName("Einzelpreis brutto Position 1 in Euro");
  await expect(summe).toContainText("Angebotssumme (brutto)900,00 €");
  await page.getByLabel("Preise", { exact: true }).selectOption("netto");
  expect(await axeVerstoesse(page)).toEqual([]);
});

test("Angebot: Zeile nach Breite der Karte, breit in einer Reihe, schmal beschriftet in zwei Reihen (#358)", async () => {
  const vorher = page.viewportSize();
  const oben = async (label: string) => (await page.getByLabel(label, { exact: true }).boundingBox())!.y;
  try {
    // Breit, Vorschau ausgeblendet: Bezeichnung und Zahlen in einer Reihe, der Kopf nennt die Position. Die Durchläufe
    // heften die Vorschau beim Laden an (vorschauAnheften in daten.ts)
    await page.setViewportSize({ width: 1920, height: 1080 });
    await go("/angebote/neu");
    await page.getByRole("region", { name: "Vorschau", exact: true }).getByRole("button", { name: "Ausblenden" }).click();
    const kopf = positionen().locator(".line-row.head");
    await expect(kopf.getByText("Position", { exact: true })).toBeVisible();
    expect(Math.abs((await oben("Menge Position 1")) - (await oben("Bezeichnung Position 1")))).toBeLessThanOrEqual(2);

    // Laptop mit angehefteter Vorschau: die Karte ist schmal, die Zahlen stehen beschriftet unter der Bezeichnung,
    // nichts ragt über die Position hinaus (#355: USt zeigte dort nur „1…“)
    await page.setViewportSize({ width: 1470, height: 900 });
    await go("/angebote/neu");
    await expect(kopf).toBeHidden();
    const zeile = positionen().locator(".line-row.with-discount:not(.head)").first();
    await expect(zeile.locator(".line-cell-label").getByText("Menge", { exact: true })).toBeVisible();
    expect(await oben("Menge Position 1")).toBeGreaterThan(await oben("Bezeichnung Position 1"));
    const ust = page.getByLabel("Steuersatz Position 1");
    expect(await ust.evaluate((feld) => feld.getBoundingClientRect().width)).toBeGreaterThanOrEqual(80);
    // Der Betrag steht rechtsbündig unter dem Einzelpreis, mit und ohne Rabatt; die Knöpfe in derselben Reihe dahinter
    const rechts = async (locator: Locator) => {
      const box = (await locator.boundingBox())!;
      return box.x + box.width;
    };
    const betrag = zeile.locator(".line-net-value");
    const preis = page.getByLabel("Einzelpreis netto Position 1 in Euro", { exact: true });
    expect(Math.abs((await rechts(betrag)) - (await rechts(preis)))).toBeLessThanOrEqual(2);
    expect(Math.abs((await oben("Mehr zu Position 1")) - (await oben("Steuersatz Position 1")))).toBeLessThanOrEqual(2);
    await page.getByRole("button", { name: "Rabatt hinzufügen zu Position 1" }).click();
    expect(Math.abs((await rechts(betrag)) - (await rechts(preis)))).toBeLessThanOrEqual(2);
    // Artikelnummer vor der Bezeichnung wie beim Tabben, nicht darunter
    expect(await oben("Artikelnummer Position 1 (optional)")).toBeLessThanOrEqual(await oben("Bezeichnung Position 1"));
    expect(await zeile.evaluate((z) => z.scrollWidth <= z.clientWidth)).toBe(true);
    expect(await axeVerstoesse(page)).toEqual([]);
  } finally {
    if (vorher) await page.setViewportSize(vorher);
  }
});

test("Lange Positionsliste: Spaltenkopf bleibt unter dem Seitenkopf stehen, verdeckt kein Feld mit Fokus und endet mit den Positionen (#2644)", async () => {
  const vorher = page.viewportSize();
  try {
    await page.setViewportSize({ width: 1920, height: 900 });
    await go("/angebote/neu");
    await page.getByRole("region", { name: "Vorschau", exact: true }).getByRole("button", { name: "Ausblenden" }).click();
    for (let n = 2; n <= 12; n++) {
      await positionen().getByRole("button", { name: "Position hinzufügen" }).click();
      await expect(page.getByLabel(`Menge Position ${n}`, { exact: true })).toBeVisible();
    }
    const kopf = positionen().locator(".line-row.head");
    const liste = positionen().locator(".positionen-liste");
    const summe = positionen().locator(".angebotssumme");
    const oben = (locator: Locator) => locator.evaluate((el) => el.getBoundingClientRect().top);
    const unten = (locator: Locator) => locator.evaluate((el) => el.getBoundingClientRect().bottom);

    // Mitten in der Liste: Der Kopf steht direkt unter dem Seitenkopf, statt mit hinausgescrollt zu sein
    const menge8 = page.getByLabel("Menge Position 8", { exact: true });
    await page.evaluate((y) => window.scrollBy(0, y), (await oben(menge8)) - 300);
    await expect.poll(() => oben(kopf)).toBeCloseTo(await kopfUnterkante(page), 0);
    await sichtbar(kopf.getByText("Menge", { exact: true }));

    // Ein Feld knapp unter dem Seitenkopf, also hinter dem Spaltenkopf, rückt beim Fokus darunter
    const menge10 = page.getByLabel("Menge Position 10", { exact: true });
    await page.evaluate((y) => window.scrollBy(0, y), (await oben(menge10)) - (await kopfUnterkante(page)) - 4);
    await menge10.focus();
    await expect.poll(async () => (await oben(menge10)) - (await unten(kopf))).toBeGreaterThanOrEqual(0);
    await sichtbar(menge10);

    // Verlassen die Positionen oben das Bild, geht der Kopf mit der letzten Position und liegt nicht über Gesamtrabatt
    // und Angebotssumme darunter; im niedrigen Fenster, damit die Seite so weit scrollt
    await page.setViewportSize({ width: 1920, height: 400 });
    await page.evaluate((y) => window.scrollBy(0, y), (await unten(liste)) - (await kopfUnterkante(page)) - 10);
    await expect.poll(() => unten(liste)).toBeCloseTo((await kopfUnterkante(page)) + 10, 0);
    expect(await unten(kopf)).toBeLessThanOrEqual(await unten(liste));
    expect(await oben(summe)).toBeGreaterThanOrEqual(await unten(kopf));
  } finally {
    if (vorher) await page.setViewportSize(vorher);
  }
});

test("Positionen verschieben: Menü am Griff und Ziehen, Alternative wandert mit, Reihenfolge bleibt beim Speichern (#358)", async () => {
  await go("/angebote/neu");
  await kundeWaehlen(page);
  // Eine Position allein lässt sich nicht verschieben: kein Griff
  await expect(page.getByRole("button", { name: /verschieben$/ })).toHaveCount(0);
  await bezeichnungFeld(page, 1).fill("Website-Betreuung");
  await page.getByLabel("Einzelpreis netto Position 1 in Euro", { exact: true }).fill("85");
  await page.getByRole("button", { name: "Alternative hinzufügen zu Position 1" }).click();
  await bezeichnungFeld(page, "1a").fill("Website-Betreuung Plus");
  await page.getByLabel("Einzelpreis netto Position 1a in Euro", { exact: true }).fill("110");
  await optionalePositionHinzufuegen();
  await bezeichnungFeld(page, 2).fill("Monatlicher Report");
  await page.getByLabel("Einzelpreis netto Position 2 in Euro", { exact: true }).fill("120");
  // Hauptposition und Alternative haben einen Griff zusammen
  await expect(page.getByRole("button", { name: /verschieben$/ })).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Positionen 1 bis 1a verschieben" })).toBeVisible();

  // Ohne Ziehen: Menü am Griff, per Tastatur
  await page.getByRole("button", { name: "Positionen 1 bis 1a verschieben" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Nach oben" })).toBeDisabled();
  await page.getByRole("menuitem", { name: "Nach unten" }).click();
  expect(await reihenfolge()).toEqual(["Monatlicher Report", "Website-Betreuung", "Website-Betreuung Plus"]);
  await expect(page.getByRole("button", { name: "Positionen 2 bis 2a verschieben" })).toBeFocused();
  await expect(page.getByText("Verschoben, jetzt Position 2 bis 3 von 3")).toHaveAttribute("aria-live", "polite");
  await expect(positionen().locator(".line-row.line-alternative")).toContainText("Alternative zu Pos. 2");

  // Ziehen: der Report wieder ans Ende, unter die Alternative
  await ziehen("Position 1 verschieben", "Positionen 2 bis 2a verschieben");
  expect(await reihenfolge()).toEqual(["Website-Betreuung", "Website-Betreuung Plus", "Monatlicher Report"]);
  await expect(page.getByRole("menu")).toHaveCount(0);
  const vorschau = page.getByLabel("Vorschau des Angebots");
  await expect(vorschau).toContainText("Alternative zu Pos. 1");

  await page.getByRole("button", { name: "Entwurf speichern" }).first().click();
  await page.waitForURL(/\/angebote\/[0-9a-f-]{36}$/);
  await page.reload();
  await page.waitForLoadState("networkidle");
  expect(await reihenfolge()).toEqual(["Website-Betreuung", "Website-Betreuung Plus", "Monatlicher Report"]);
  await ohneAxeVerstoesse(page, [new URL(page.url()).pathname]);

  // Im gespeicherten Entwurf ist Verschieben eine Änderung: „Entwurf speichern“ wird frei, sonst ginge die Reihenfolge verloren
  const speichern = page.getByRole("button", { name: "Entwurf speichern" }).first();
  await expect(speichern).toBeDisabled();
  await page.getByRole("button", { name: "Position 2 verschieben" }).click();
  await page.getByRole("menuitem", { name: "Nach oben" }).click();
  expect(await reihenfolge()).toEqual(["Monatlicher Report", "Website-Betreuung", "Website-Betreuung Plus"]);
  await expect(speichern).toBeEnabled();
});

const positionsMenue = (nummer: string) => page.getByRole("button", { name: `Mehr zu Position ${nummer}`, exact: true });

async function positionDuplizieren(nummer: string) {
  await positionsMenue(nummer).click();
  await page.getByRole("menuitem", { name: "Duplizieren", exact: true }).click();
}

test("Angebot: Hauptposition, Alternative und optionale Position duplizieren (#2548)", async () => {
  await go("/angebote/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, "1").fill("Standard");
  await page.getByLabel(/Einzelpreis(?: netto| brutto)? Position 1 in Euro/).fill("100,00");
  await page.getByRole("button", { name: "Alternative hinzufügen zu Position 1" }).click();
  await bezeichnungFeld(page, "1a").fill("Variante");
  await page.getByLabel(/Einzelpreis(?: netto| brutto)? Position 1a in Euro/).fill("150,00");
  await page.getByRole("button", { name: "Weitere Arten von Positionen" }).click();
  await page.getByRole("menuitem", { name: "Optionale Position hinzufügen" }).click();
  await bezeichnungFeld(page, "2").fill("Bericht");
  await page.getByLabel(/Einzelpreis(?: netto| brutto)? Position 2 in Euro/).fill("25,00");

  await positionDuplizieren("1");
  await positionDuplizieren("1a");
  await positionDuplizieren("3");
  await expect(bezeichnungFeld(page, "1b")).toHaveValue("Variante");
  await expect(bezeichnungFeld(page, "2")).toHaveValue("Standard");
  await expect(bezeichnungFeld(page, "4")).toHaveValue("Bericht");
  await expect(positionen().getByText("Alternative zu Pos. 1", { exact: true })).toHaveCount(2);
  await expect(positionen().getByText("Optional", { exact: true })).toHaveCount(2);
  await expect(page.getByLabel("Vorschau des Angebots")).toContainText("238,00");
});

test("Rechnung: Einzelposition per Tastatur duplizieren und zum Entwurf speichern (#2548)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, "1").fill("Beratung");
  await page.getByRole("button", { name: "Beschreibung ergänzen zu Position 1", exact: true }).click();
  await page.getByLabel("Beschreibung zu Position 1 (optional)").fill("Vor Ort");
  await page.getByLabel("Menge Position 1", { exact: true }).fill("2");
  await page.getByLabel("Einheit Position 1", { exact: true }).selectOption("Tag");
  await page.getByLabel(/Einzelpreis(?: netto| brutto)? Position 1 in Euro/).fill("100,00");
  await page.getByRole("button", { name: "Rabatt hinzufügen zu Position 1", exact: true }).click();
  await page.getByLabel(/Rabatt Position 1,/).fill("10 %");
  await page.getByLabel("Steuersatz Position 1", { exact: true }).selectOption("700");
  await positionsMenue("1").click();
  await page.getByRole("menuitem", { name: "Zwischensumme danach" }).click();
  const speichern = page.getByRole("button", { name: "Entwurf speichern", exact: true });
  await speichern.click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  await expect(speichern).toBeDisabled();

  await positionsMenue("1").press("Enter");
  const duplizieren = page.getByRole("menuitem", { name: "Duplizieren", exact: true });
  await expect(duplizieren).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(positionsMenue("1")).toBeFocused();
  await expect(speichern).toBeEnabled();
  await expect(bezeichnungFeld(page, "2")).toHaveValue("Beratung");
  await expect(page.getByLabel("Beschreibung zu Position 2 (optional)")).toHaveValue("Vor Ort");
  await expect(page.getByLabel("Menge Position 2", { exact: true })).toHaveValue("2");
  await expect(page.getByLabel("Einheit Position 2", { exact: true })).toHaveValue("Tag");
  await expect(page.getByLabel(/Einzelpreis(?: netto| brutto)? Position 2 in Euro/)).toHaveValue("100,00");
  await expect(page.getByLabel(/Rabatt Position 2,/)).toHaveValue("10 %");
  await expect(page.getByLabel("Steuersatz Position 2", { exact: true })).toHaveValue("700");
  const zwischensumme = positionen().locator(".line-subtotal");
  await expect(zwischensumme).toHaveCount(1);
  await expect(zwischensumme).toContainText("360,00");
  await bezeichnungFeld(page, "2").fill("Konzept");
  await expect(bezeichnungFeld(page, "1")).toHaveValue("Beratung");
  await speichern.click();
  await expect(speichern).toBeDisabled();
  await page.reload();
  await expect(bezeichnungFeld(page, "2")).toHaveValue("Konzept");
  await page.getByRole("button", { name: "Position 1 entfernen", exact: true }).click();
  await expect(bezeichnungFeld(page, "1")).toHaveValue("Konzept");
  await page.getByRole("button", { name: "Festschreiben", exact: true }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Entwurf löschen", exact: true })).toHaveCount(0);
  await expect(positionsMenue("1")).toHaveCount(0);
});

test("Wiederkehrende Rechnung: Position am Handy duplizieren und Vorlage erneut laden (#2548)", async () => {
  await go("/rechnungen/wiederkehrend/neu");
  await page.getByLabel("Bezeichnung", { exact: true }).fill("Wartung mit Kopie");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, "1").fill("Wartung");
  await page.getByLabel(/Einzelpreis(?: netto| brutto)? Position 1 in Euro/).fill("125,00");
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 812 });
  try {
    await positionDuplizieren("1");
    await expect(bezeichnungFeld(page, "2")).toHaveValue("Wartung");
    await expect(page.getByLabel(/Einzelpreis(?: netto| brutto)? Position 2 in Euro/)).toHaveValue("125,00");
  } finally {
    await page.setViewportSize(desktop);
  }
  await page.getByRole("button", { name: "Vorlage anlegen" }).click();
  await page.waitForURL(/\/rechnungen\/wiederkehrend\/[0-9a-f-]{36}$/);
  await page.reload();
  await expect(bezeichnungFeld(page, "1")).toHaveValue("Wartung");
  await expect(bezeichnungFeld(page, "2")).toHaveValue("Wartung");
});

test("Positionen verschieben in der Rechnung und der wiederkehrenden Rechnung (#358)", async () => {
  for (const pfad of ["/rechnungen/neu", "/rechnungen/wiederkehrend/neu"]) {
    await go(pfad);
    for (const [n, text] of ["Konzept", "Umsetzung", "Schulung"].entries()) {
      if (n > 0) await page.getByRole("button", { name: "Position hinzufügen" }).click();
      await bezeichnungFeld(page, n + 1).fill(text);
    }
    await page.getByRole("button", { name: "Position 3 verschieben" }).click();
    await expect(page.getByRole("menuitem", { name: "Nach unten" })).toBeDisabled();
    await page.getByRole("menuitem", { name: "Nach oben" }).click();
    expect(await reihenfolge(), pfad).toEqual(["Konzept", "Schulung", "Umsetzung"]);
    await ziehen("Position 1 verschieben", "Position 3 verschieben");
    expect(await reihenfolge(), pfad).toEqual(["Schulung", "Umsetzung", "Konzept"]);
  }
});

test("Positionsgruppen: Gruppe am Griff der Überschrift verschieben, Zwischensumme als Ende, Nummern 2.1 (#2259)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  const positionen: [string, string, string?, boolean?][] = [
    ["Anfahrt", "80"],
    ["Konzept", "800", "Website"],
    ["Design", "1300", undefined, true],
    ["Reisekosten", "120"],
    ["Server", "300", "Hosting"],
  ];
  const schalter = page.getByLabel("Positionen nach Überschriften nummerieren (1, 2.1, 2.2)");
  for (const [i, [text, preis, ueberschrift, zwischensumme]] of positionen.entries()) {
    const n = i + 1;
    if (n > 1) await page.getByRole("button", { name: "Position hinzufügen" }).click();
    await bezeichnungFeld(page, n).fill(text);
    await page.getByLabel(new RegExp(`Einzelpreis (?:netto |brutto )?Position ${n}`)).fill(preis);
    if (ueberschrift) {
      // Der Haken erscheint erst mit einer Überschrift
      if (n === 2) await expect(schalter).toHaveCount(0);
      await page.getByRole("button", { name: `Mehr zu Position ${n}` }).click();
      await page.getByRole("menuitem", { name: "Überschrift davor" }).click();
      await page.getByLabel(`Überschrift über Position ${n}`).fill(ueberschrift);
    }
    if (zwischensumme) {
      await page.getByRole("button", { name: `Mehr zu Position ${n}` }).click();
      await page.getByRole("menuitem", { name: "Zwischensumme danach" }).click();
    }
  }
  const nummern = () => page.locator(".line-title .line-number").allTextContents();
  // Ohne Haken durchgezählt wie die Spalte „Pos.“ auf dem Blatt
  expect(await nummern()).toEqual(["1", "2", "3", "4", "5"]);
  await schalter.check();
  expect(await nummern()).toEqual(["1", "2.1", "2.2", "3", "4.1"]);
  const vorschau = page.getByLabel("Vorschau der Rechnung");
  await expect(vorschau).toContainText("2. Website");
  // Die Zwischensumme zählt ab der Überschrift: 800 + 1.300
  await expect(vorschau).toContainText(/Zwischensumme:\s*2\.100,00\s€/);

  // Die Gruppe Hosting springt am Griff ihrer Überschrift über Reisekosten, als Ganzes. Ohne Zwischensumme reicht sie
  // bis zur nächsten Überschrift: Reisekosten steht jetzt unter ihr und gehört dazu
  await page.getByRole("button", { name: "Gruppe „Hosting“ verschieben" }).click();
  await page.getByRole("menuitem", { name: "Nach oben" }).click();
  expect(await reihenfolge()).toEqual(["Anfahrt", "Konzept", "Design", "Server", "Reisekosten"]);
  expect(await nummern()).toEqual(["1", "2.1", "2.2", "3.1", "3.2"]);
  await expect(page.getByText("Gruppe verschoben, beginnt jetzt bei Position 4 von 5")).toHaveAttribute("aria-live", "polite");
  // Ein zweites Mal nach oben springt sie über die ganze Gruppe Website, nicht in sie hinein
  await page.getByRole("button", { name: "Gruppe „Hosting“ verschieben" }).click();
  await page.getByRole("menuitem", { name: "Nach oben" }).click();
  expect(await reihenfolge()).toEqual(["Anfahrt", "Server", "Reisekosten", "Konzept", "Design"]);
  expect(await nummern()).toEqual(["1", "2.1", "2.2", "3.1", "3.2"]);
  // Und zurück mit „Nach unten“: wieder über die ganze Gruppe Website; als letzte Gruppe geht es nicht weiter nach unten
  await page.getByRole("button", { name: "Gruppe „Hosting“ verschieben" }).click();
  await page.getByRole("menuitem", { name: "Nach unten" }).click();
  expect(await reihenfolge()).toEqual(["Anfahrt", "Konzept", "Design", "Server", "Reisekosten"]);
  await page.getByRole("button", { name: "Gruppe „Hosting“ verschieben" }).click();
  await expect(page.getByRole("menuitem", { name: "Nach unten" })).toBeDisabled();
  await page.getByRole("menuitem", { name: "Nach oben" }).click();
  expect(await reihenfolge()).toEqual(["Anfahrt", "Server", "Reisekosten", "Konzept", "Design"]);

  // Design hinter die Zwischensumme: steht wieder oben, die Zwischensumme bleibt am Ende der Gruppe Website. Der Griff
  // heißt nach der gegliederten Nummer
  await page.getByRole("button", { name: "Position 3.2 verschieben" }).click();
  await page.getByRole("menuitem", { name: "Nach unten" }).click();
  expect(await reihenfolge()).toEqual(["Anfahrt", "Server", "Reisekosten", "Konzept", "Design"]);
  expect(await nummern()).toEqual(["1", "2.1", "2.2", "3.1", "4"]);
  await expect(page.locator(".line-subtotal")).toContainText("800,00");

  // Ziehen am Griff der Überschrift: Schon beim Ziehen hängt die ganze Gruppe am Griff, mit Position und Zwischensumme
  // Die Maus erreicht nur, was im Fenster steht. Am Rand des Fensters scrollt dnd-kit beim Ziehen selbst, unter dem
  // festen Seitenkopf läge das Ziel sogar verdeckt: Beide Griffe kommen deshalb mit Abstand zu den Rändern ins Bild
  const fenster = page.viewportSize()!;
  await page.setViewportSize({ width: fenster.width, height: 1400 });
  const hosting = page.getByRole("button", { name: "Gruppe „Hosting“ verschieben" });
  await hosting.scrollIntoViewIfNeeded();
  await page.evaluate((y) => window.scrollBy(0, y - 400), (await hosting.boundingBox())!.y);
  const von = (await page.getByRole("button", { name: "Gruppe „Website“ verschieben" }).boundingBox())!;
  const nach = (await hosting.boundingBox())!;
  await page.mouse.move(von.x + von.width / 2, von.y + von.height / 2);
  await page.mouse.down();
  await page.mouse.move(von.x + von.width / 2, von.y + von.height / 2 - 10, { steps: 3 });
  const gezogen = page.locator(".sortable-block.dragging");
  await expect(bezeichnungFeld(gezogen, "3.1")).toHaveValue("Konzept");
  await expect(gezogen.locator(".line-subtotal")).toBeVisible();
  await page.mouse.move(nach.x + nach.width / 2, nach.y + nach.height / 2 - 20, { steps: 15 });
  await page.mouse.up();
  await page.setViewportSize(fenster);
  // Hosting hat keine Zwischensumme und reicht jetzt bis zum Ende: Design gehört dazu
  expect(await reihenfolge()).toEqual(["Anfahrt", "Konzept", "Server", "Reisekosten", "Design"]);
  expect(await nummern()).toEqual(["1", "2.1", "3.1", "3.2", "3.3"]);

  await page.getByRole("button", { name: "Entwurf speichern", exact: true }).click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(schalter).toBeChecked();
  expect(await nummern()).toEqual(["1", "2.1", "3.1", "3.2", "3.3"]);
  await ohneAxeVerstoesse(page, [new URL(page.url()).pathname]);
  await page.getByRole("button", { name: "Entwurf löschen", exact: true }).click();
  await bestaetigen(page, "Entwurf löschen");
});

test("Positionsgruppen: Alternative bleibt bei ihrer Hauptposition, auch wenn diese eine Zwischensumme hat (#2259, #358)", async () => {
  await go("/angebote/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Website");
  await page.getByLabel("Einzelpreis netto Position 1 in Euro", { exact: true }).fill("800");
  await page.getByRole("button", { name: "Mehr zu Position 1" }).click();
  await page.getByRole("menuitem", { name: "Zwischensumme danach" }).click();
  await page.getByRole("button", { name: "Alternative hinzufügen zu Position 1" }).click();
  await bezeichnungFeld(page, "1a").fill("Website günstig");
  await page.getByLabel("Einzelpreis netto Position 1a in Euro", { exact: true }).fill("500");
  await page.getByRole("button", { name: "Position hinzufügen" }).click();
  await bezeichnungFeld(page, 2).fill("Hosting");
  await page.getByLabel("Einzelpreis netto Position 2 in Euro", { exact: true }).fill("300");
  expect(await reihenfolge()).toEqual(["Website", "Website günstig", "Hosting"]);
  // Wie ohne Zwischensumme: Hauptposition und Alternative haben einen Griff zusammen
  await expect(page.getByRole("button", { name: "Position 1a verschieben" })).toHaveCount(0);
  // Hosting nach oben springt über Website samt Alternative, nicht zwischen beide
  await page.getByRole("button", { name: "Position 2 verschieben" }).click();
  await page.getByRole("menuitem", { name: "Nach oben" }).click();
  expect(await reihenfolge()).toEqual(["Hosting", "Website", "Website günstig"]);
});

test("Rechnung per E-Mail: Zugang einrichten, Vorlagen mit Auswahl beim Versand (#2501), Fehler im Protokoll", async () => {
  await go("/einstellungen?bereich=email");
  const zugang = page.getByRole("form", { name: "E-Mail-Versand" });
  // Port 1 auf dem eigenen Rechner: kein Mailserver, der Versand scheitert sofort und sichtbar
  await zugang.getByLabel("SMTP-Server", { exact: true }).fill("127.0.0.1");
  await zugang.getByLabel("Port", { exact: true }).fill("1");
  await zugang.getByLabel("Benutzername", { exact: true }).fill("max");
  await zugang.getByLabel("Passwort", { exact: true }).fill("geheim");
  await zugang.getByLabel("Absender", { exact: true }).fill("rechnung@mustermann.example");
  // Leer gelassen gilt der Firmenname; die Vorgabe zeigt ihn an
  await expect(zugang.getByLabel("Absendername")).toHaveAttribute("placeholder", /Mustermann IT/);
  await zugang.getByLabel("Absendername").fill("Max Mustermann IT");
  // Optional: Antworten der Kunden an ein anderes Postfach als den Absender (#2045)
  await expect(zugang.getByLabel("Antworten an")).toHaveValue("");
  await zugang.getByLabel("Antworten an").fill("buchhaltung@mustermann.example");
  // Optional: gesendete Mails per IMAP im eigenen Postfach ablegen (#2326); der Versand hier scheitert vorher, abgelegt wird nichts
  await expect(zugang.getByLabel("Gesendete Mails ablegen in Ordner")).toHaveValue("");
  await zugang.getByLabel("Gesendete Mails ablegen in Ordner").fill("Gesendet");
  await zugang.getByLabel("Erinnerungen an", { exact: true }).fill("max@mustermann.example");
  // Die Tage vor einer Frist sind Kontrollkästchen in einer Gruppe mit Feldnamen, keine Chips (#2112)
  const tage = zugang.getByRole("group", { name: "Tage vorher" });
  await tage.getByRole("checkbox", { name: "3 Tage vorher" }).check();
  await zugang.getByRole("button", { name: "Speichern" }).click();
  await expect(zugang.getByRole("status")).toHaveText("E-Mail-Zugang gespeichert.");
  await expect(zugang.getByLabel("Absendername")).toHaveValue("Max Mustermann IT");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(zugang.getByLabel("Antworten an")).toHaveValue("buchhaltung@mustermann.example");
  await expect(zugang.getByLabel("Gesendete Mails ablegen in Ordner")).toHaveValue("Gesendet");
  await expect(tage.getByRole("checkbox", { name: "3 Tage vorher" })).toBeChecked();
  // Die Vorlagen haben eine eigene Karte (#2501). Die Sprache ist ein Optionsfeld; Mahnungen gibt es nur auf Deutsch (#2112)
  const vorlagen = page.getByRole("form", { name: "E-Mail-Vorlagen" });
  const sprache = vorlagen.getByRole("group", { name: "Sprache der Vorlage" });
  await expect(sprache.getByRole("radio", { name: "Deutsch" })).toBeChecked();
  const art = vorlagen.getByRole("combobox", { name: "Vorlage für" });
  await art.click();
  await expect((await optionList(art)).getByRole("option", { name: /Mahnung/ })).not.toHaveCount(0);
  await page.keyboard.press("Escape");
  await sprache.getByRole("radio", { name: "Englisch" }).check();
  await art.click();
  await expect((await optionList(art)).getByRole("option", { name: /Mahnung/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  // Eine weitere Vorlage je Leistung, mit eigenem Hinweis; der leere Betreff nimmt den der Vorgabe
  await sprache.getByRole("radio", { name: "Deutsch" }).check();
  await vorlagen.getByRole("button", { name: "+ Vorlage hinzufügen" }).click();
  // Der Vorschlag ist markiert, Tippen ersetzt ihn
  await expect(vorlagen.getByLabel("Name")).toBeFocused();
  await expect(vorlagen.getByLabel("Name")).toHaveValue("Vorlage 1");
  // „Standard“ heißt schon die Vorgabe: der Fehler steht am Feld
  await vorlagen.getByLabel("Name").fill("Standard");
  await vorlagen.getByRole("button", { name: "Vorlagen speichern" }).click();
  await expect(vorlagen.getByLabel("Name")).toHaveAccessibleDescription(/heißt schon die Vorgabe/);
  await vorlagen.getByLabel("Name").fill("Wartung");
  await vorlagen.getByLabel("Text").fill("Guten Tag,\n\nanbei {art} {nummer}. Die nächste Wartung ist im Januar.\n\n{firma}");
  await vorlagen.getByRole("button", { name: "Vorlagen speichern" }).click();
  await expect(vorlagen.getByRole("status")).toHaveText("Vorlagen gespeichert.");
  // Mit gewählter weiterer Vorlage: keine axe-Verstöße
  expect(await axeVerstoesse(page)).toEqual([]);
  // Das Speichern des Zugangs lässt die Vorlagen stehen
  await zugang.getByRole("button", { name: "Speichern" }).click();
  await expect(zugang.getByRole("status")).toHaveText("E-Mail-Zugang gespeichert.");
  await page.reload();
  await page.waitForLoadState("networkidle");
  const gespeichert = vorlagen.getByRole("combobox", { name: "Vorlage", exact: true });
  await gespeichert.click();
  await expect((await optionList(gespeichert)).getByRole("option")).toHaveText(["Standard", "Wartung"]);
  await page.keyboard.press("Escape");

  const rechnung = await firstLink(page, "/rechnungen", /^\/rechnungen\/[0-9a-f-]{36}$/);
  await go(rechnung!);
  const bereich = page.getByRole("region", { name: "Per E-Mail" });
  await bereich.getByRole("button", { name: "Rechnung senden" }).click();
  const formular = bereich.getByRole("form", { name: "Rechnung per E-Mail senden" });
  await expect(formular.getByLabel("Betreff", { exact: true })).toHaveValue(/^Rechnung \d{4}-\d{3} von Mustermann IT/);
  await expect(formular.getByText(/Anhang: Rechnung-\d{4}-\d{3}\.pdf/)).toBeVisible();
  // Auswahl der Vorlage: setzt den Text mit eingesetzten Platzhaltern; nach eigenen Änderungen fragt Haben vorher
  const vorlage = formular.getByRole("combobox", { name: "Vorlage", exact: true });
  await expect(vorlage).toHaveText("Standard");
  await pickOption(vorlage, "Wartung");
  await expect(formular.getByLabel("Text", { exact: true })).toHaveValue(/anbei Rechnung \d{4}-\d{3}\. Die nächste Wartung ist im Januar\./);
  await expect(formular.getByLabel("Betreff", { exact: true })).toHaveValue(/^Rechnung \d{4}-\d{3} von Mustermann IT/);
  await formular.getByLabel("Betreff", { exact: true }).fill("Wartung Januar");
  await vorlage.click();
  await (await optionList(vorlage)).getByRole("option", { name: "Standard", exact: true }).click();
  const ersetzen = page.getByRole("dialog", { name: "Betreff und Text ersetzen?" });
  expect(await axeVerstoesse(page)).toEqual([]);
  await ersetzen.getByRole("button", { name: "Abbrechen" }).click();
  await expect(formular.getByLabel("Betreff", { exact: true })).toHaveValue("Wartung Januar");
  await expect(vorlage).toHaveText("Wartung");
  await formular.getByLabel("An", { exact: true }).fill("buchhaltung@nordwerk.example");
  await formular.getByRole("button", { name: "Jetzt senden" }).click();
  await expect(formular.getByRole("alert")).toContainText("Nicht gesendet");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("region", { name: "Per E-Mail" })).toContainText("Fehlgeschlagen");
});

/** Kleinste Datei, die Haben am Inhalt als PDF erkennt */
const attachmentPdf = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`);

test("Anhänge an der Rechnung: PDF hochladen, entfernen, festschreiben und beim Versand auswählen", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page, "Alpenblick Media AG · München");
  await bezeichnungFeld(page, 1).fill("Beratung mit Stundennachweis");
  await page.getByLabel("Menge Position 1").fill("8");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("120,00");
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await page.waitForLoadState("networkidle");

  const anhaenge = page.getByRole("region", { name: "Anhänge" });
  const auswahl = page.getByLabel("PDF-Anhänge auswählen");
  await auswahl.setInputFiles([
    { name: "stundenzettel.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Stundenzettel") },
    { name: "abnahme.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Abnahme") },
  ]);
  await expect(anhaenge.getByText("stundenzettel.pdf: angehängt.")).toBeVisible();
  await expect(anhaenge.getByRole("link", { name: "abnahme.pdf", exact: true })).toBeVisible();
  // Nur PDF, am Inhalt erkannt: ein Bild mit der Endung .pdf wird abgelehnt
  await auswahl.setInputFiles([{ name: "foto.pdf", mimeType: "application/pdf", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }]);
  await expect(anhaenge.getByText("foto.pdf: Als Anhang sind nur PDF-Dateien erlaubt.")).toBeVisible();
  // Die Datei ist danach aus Haben weg, und der Knopf steht am Handy eng neben „Herunterladen“: erst nachfragen
  await anhaenge.getByRole("button", { name: "abnahme.pdf entfernen" }).click();
  const anhangRueckfrage = page.getByRole("dialog", { name: "abnahme.pdf entfernen?" });
  await expect(anhangRueckfrage).toContainText("aus Haben gelöscht");
  await anhangRueckfrage.getByRole("button", { name: "Abbrechen", exact: true }).click();
  await expect(anhaenge.getByRole("link", { name: "abnahme.pdf", exact: true })).toBeVisible();
  await anhaenge.getByRole("button", { name: "abnahme.pdf entfernen" }).click();
  await bestaetigen(page, "Entfernen");
  await expect(anhaenge.getByText("abnahme.pdf: entfernt.")).toBeVisible();
  await expect(anhaenge.getByRole("link", { name: "abnahme.pdf", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
  const number = (await page.getByRole("heading", { level: 1 }).textContent())!.replace("Rechnung ", "").trim();
  await expect(anhaenge).toContainText("Mit der Rechnung festgeschrieben.");
  await expect(anhaenge.getByRole("button", { name: /entfernen/ })).toHaveCount(0);
  const download = await page.request.get((await anhaenge.getByRole("link", { name: "stundenzettel.pdf herunterladen" }).getAttribute("href"))!);
  expect(download.headers()["content-type"]).toBe("application/pdf");
  expect((await download.body()).toString()).toContain("Stundenzettel");

  // Der Zugang aus dem Test davor zeigt auf einen Port ohne Mailserver: der Versand scheitert, das Protokoll nennt die Dateien
  const bereich = page.getByRole("region", { name: "Per E-Mail" });
  await bereich.getByRole("button", { name: "Rechnung senden" }).click();
  const formular = bereich.getByRole("form", { name: "Rechnung per E-Mail senden" });
  const mitsenden = formular.getByRole("group", { name: "Zusätzliche Anhänge mitsenden" }).getByRole("checkbox", { name: "stundenzettel.pdf" });
  await expect(mitsenden).toBeChecked();
  await formular.getByLabel("An", { exact: true }).fill("buchhaltung@alpenblick.example");
  await formular.getByRole("button", { name: "Jetzt senden" }).click();
  await expect(formular.getByRole("alert")).toContainText("Nicht gesendet");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("region", { name: "Per E-Mail" })).toContainText(`Anhang: Rechnung-${number}.pdf, stundenzettel.pdf`);

  // Abgewählt geht nur die Rechnung mit
  // Kein Versand ging durch, der Knopf heißt also weiter „Rechnung senden“
  await page.getByRole("region", { name: "Per E-Mail" }).getByRole("button", { name: "Rechnung senden" }).click();
  const zweites = page.getByRole("form", { name: "Rechnung per E-Mail senden" });
  await zweites.getByRole("checkbox", { name: "stundenzettel.pdf" }).uncheck();
  await zweites.getByLabel("An", { exact: true }).fill("buchhaltung@alpenblick.example");
  await zweites.getByRole("button", { name: "Jetzt senden" }).click();
  await expect(zweites.getByRole("alert")).toContainText("Nicht gesendet");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("region", { name: "Per E-Mail" })).toContainText(new RegExp(`Anhang: Rechnung-${number}\\.pdf(?!, )`));
});

test("Anhänge in die E-Rechnung: im Entwurf einschalten, beim Festschreiben stehen sie im XML (#1279)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page, "Alpenblick Media AG · München");
  await bezeichnungFeld(page, 1).fill("Prüfung der Anlage");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("500");
  const schalter = page.getByRole("checkbox", { name: "Anhänge in die E-Rechnung" });
  await expect(schalter).not.toBeChecked();
  await expect(schalter).toHaveAccessibleDescription(/höchstens 10 MB/);
  await schalter.check();
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("checkbox", { name: "Anhänge in die E-Rechnung" })).toBeChecked();

  await page
    .getByLabel("PDF-Anhänge auswählen")
    .setInputFiles([{ name: "pruefbericht.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Prüfbericht") }]);
  await expect(page.getByRole("region", { name: "Anhänge" }).getByText("pruefbericht.pdf: angehängt.")).toBeVisible();
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
  const id = new URL(page.url()).pathname.split("/").at(-1);
  const xml = (await (await page.request.get(`/api/rechnung/${id}/xml`)).body()).toString();
  expect(xml).toContain("<ram:TypeCode>916</ram:TypeCode>");
  expect(xml).toContain(`filename="pruefbericht.pdf">${attachmentPdf("Prüfbericht").toString("base64")}<`);
});

test("Anhänge am Angebot: PDF im Entwurf hochladen, festschreiben, beim Versand auswählen, beim Kopieren übernehmen (#415)", async () => {
  await go("/angebote/neu");
  await kundeWaehlen(page, "Rheinpixel GmbH · Köln");
  await bezeichnungFeld(page, 1).fill("Wartungsvertrag");
  await page.getByLabel("Menge Position 1").fill("12");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("150,00");
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  await page.waitForURL(/angebote\/[0-9a-f-]{36}$/);
  await page.waitForLoadState("networkidle");

  const anhaenge = page.getByRole("region", { name: "Anhänge" });
  const auswahl = page.getByLabel("PDF-Anhänge auswählen");
  await auswahl.setInputFiles([
    { name: "AGB.pdf", mimeType: "application/pdf", buffer: attachmentPdf("AGB") },
    { name: "intern.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Intern") },
  ]);
  await expect(anhaenge.getByText("AGB.pdf: angehängt.")).toBeVisible();
  await expect(anhaenge.getByRole("link", { name: "intern.pdf", exact: true })).toBeVisible();
  // Dieselbe Datei ein zweites Mal hängt nicht doppelt
  await auswahl.setInputFiles([{ name: "AGB-Kopie.pdf", mimeType: "application/pdf", buffer: attachmentPdf("AGB") }]);
  await expect(anhaenge.getByText("AGB-Kopie.pdf: hängt schon an diesem Angebot.")).toBeVisible();
  await anhaenge.getByRole("button", { name: "intern.pdf entfernen" }).click();
  await bestaetigen(page, "Entfernen");
  await expect(anhaenge.getByText("intern.pdf: entfernt.")).toBeVisible();
  await expect(anhaenge.getByRole("link", { name: "intern.pdf", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByRole("region", { name: /Antwort des Kunden/ })).toContainText("Offen", { timeout: 30_000 });
  const number = (await page.getByRole("heading", { level: 1 }).textContent())!.replace("Angebot ", "").trim();
  await expect(anhaenge).toContainText("Mit dem Angebot festgeschrieben.");
  await expect(anhaenge.getByRole("button", { name: /entfernen/ })).toHaveCount(0);
  const download = await page.request.get((await anhaenge.getByRole("link", { name: "AGB.pdf herunterladen" }).getAttribute("href"))!);
  expect(download.headers()["content-type"]).toBe("application/pdf");
  expect((await download.body()).toString()).toContain("AGB");

  // Der Zugang aus den Tests davor zeigt auf einen Port ohne Mailserver: der Versand scheitert, das Protokoll nennt die Dateien
  const bereich = page.getByRole("region", { name: "Per E-Mail" });
  await bereich.getByRole("button", { name: "Angebot senden" }).click();
  const formular = bereich.getByRole("form", { name: "Angebot per E-Mail senden" });
  await expect(formular.getByRole("group", { name: "Zusätzliche Anhänge mitsenden" }).getByRole("checkbox", { name: "AGB.pdf" })).toBeChecked();
  await formular.getByLabel("An", { exact: true }).fill("einkauf@rheinpixel.example");
  await formular.getByRole("button", { name: "Jetzt senden" }).click();
  await expect(formular.getByRole("alert")).toContainText("Nicht gesendet");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("region", { name: "Per E-Mail" })).toContainText(`Anhang: Angebot-${number}.pdf, AGB.pdf`);

  // Kopieren legt einen Entwurf mit denselben Anhängen an, die sich dort wieder ändern lassen
  const original = page.url();
  await page.getByRole("button", { name: "Kopieren" }).click();
  await page.waitForURL((url) => /angebote\/[0-9a-f-]{36}$/.test(url.pathname) && url.href !== original);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("region", { name: "Anhänge" }).getByRole("button", { name: "AGB.pdf entfernen" })).toBeVisible();
});

test("Standardanhänge: AGB in den Einstellungen, jedes neue Angebot hat sie, im Entwurf abwählbar (#415)", async () => {
  await go("/einstellungen?bereich=rechnungen");
  const standard = page.getByRole("region", { name: "Standardanhänge für Angebote" });
  await standard.getByLabel("PDF-Anhänge auswählen").setInputFiles([
    { name: "AGB.pdf", mimeType: "application/pdf", buffer: attachmentPdf("AGB Stand 2026") },
    { name: "Widerrufsbelehrung.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Widerruf") },
  ]);
  await expect(standard.getByText("AGB.pdf: angehängt.")).toBeVisible();
  await expect(standard.getByRole("link", { name: "Widerrufsbelehrung.pdf", exact: true })).toBeVisible();

  await go("/angebote/neu");
  await kundeWaehlen(page, "Alpenblick Media AG · München");
  await bezeichnungFeld(page, 1).fill("Konzeption Website");
  await page.getByLabel("Menge Position 1").fill("10");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("120,00");
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  await page.waitForURL(/angebote\/[0-9a-f-]{36}$/);
  await page.waitForLoadState("networkidle");
  const anhaenge = page.getByRole("region", { name: "Anhänge" });
  await expect(anhaenge.getByRole("link", { name: "AGB.pdf", exact: true })).toBeVisible();
  // Für dieses Angebot ohne Widerrufsbelehrung; die Einstellung bleibt
  await anhaenge.getByRole("button", { name: "Widerrufsbelehrung.pdf entfernen" }).click();
  await bestaetigen(page, "Entfernen");
  await expect(anhaenge.getByText("Widerrufsbelehrung.pdf: entfernt.")).toBeVisible();

  // Die Standardanhänge wieder herausnehmen, damit die folgenden Tests Angebote ohne sie anlegen
  await go("/einstellungen?bereich=rechnungen");
  for (const name of ["AGB.pdf", "Widerrufsbelehrung.pdf"]) {
    await standard.getByRole("button", { name: `${name} entfernen` }).click();
    // Die Datei hängt noch an Angeboten: Die Rückfrage darf nicht behaupten, sie sei dann weg
    await expect(page.getByRole("dialog", { name: `${name} entfernen?` })).toContainText("Neue Angebote");
    await expect(page.getByRole("dialog", { name: `${name} entfernen?` })).not.toContainText("gelöscht");
    await bestaetigen(page, "Entfernen");
    await expect(standard.getByText(`${name}: entfernt.`)).toBeVisible();
  }
  await expect(standard).toContainText("Keine Standardanhänge.");
});

test("Abschlagsrechnung festschreiben und Schlussrechnung vorbereiten", async () => {
  await go("/rechnungen/neu");
  await page.getByRole("combobox", { name: /^Rechnungsart/ }).selectOption("abschlag");
  await expect(page.getByRole("heading", { name: /^Abschlagsrechnung \d{4}-\d{3}$/, level: 1 })).toBeVisible();
  await kundeWaehlen(page, "Rheinpixel GmbH · Köln");
  await bezeichnungFeld(page, 1).fill("1. Abschlag Relaunch Website");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("2000");
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
  const number = (await page.getByRole("heading", { level: 1 }).textContent())!.replace("Abschlagsrechnung ", "").trim();
  const lieferschein = await page.request.get((await page.getByRole("link", { name: "Lieferschein" }).getAttribute("href"))!);
  expect(lieferschein.headers()["content-type"]).toBe("application/pdf");

  await page.getByRole("link", { name: "Schlussrechnung erstellen" }).click();
  await page.waitForURL(/rechnungen\/neu\?schluss=/);
  await expect(page.getByRole("heading", { name: /^Schlussrechnung /, level: 1 })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Kunde", exact: true })).toHaveValue("Rheinpixel GmbH · Köln");
  const abzug = page.getByRole("checkbox", { name: new RegExp(`Abschlagsrechnung ${number}`) });
  await expect(abzug).toBeChecked();
  await bezeichnungFeld(page, 1).fill("Relaunch Website gesamt");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("5000");
  const vorschau = page.getByLabel("Vorschau der Rechnung");
  await expect(vorschau).toContainText(`Abzüglich Abschlagsrechnung ${number}`);
  // 5.000 − 2.000 netto, zuzüglich 19 %
  await expect(vorschau).toContainText("3.570,00");
  await abzug.uncheck();
  await expect(vorschau).not.toContainText("Abzüglich Abschlagsrechnung");
});

test("Leistungen: Eintrag mit eigenem Stundensatz anlegen, ändern, nach Kunde filtern und löschen (#417)", async () => {
  await go("/leistungen");
  // Die Seite heißt Zeiteinträge, die Adresse bleibt /leistungen (#1253)
  await expect(page.getByRole("heading", { level: 1, name: "Zeiteinträge" })).toBeVisible();
  await expect(page).toHaveTitle("Zeiteinträge · Haben");
  await expect(page.getByText("Hier stehen deine Zeiteinträge je Kunde.")).toBeVisible();
  await page.locator(".page-head").getByRole("button", { name: "Neuer Eintrag" }).click();
  const neu = page.getByRole("form", { name: "Neuer Eintrag" });
  await neu.getByLabel("Kunde").selectOption({ label: "Rheinpixel GmbH" });
  await neu.getByLabel("Dauer", { exact: true }).fill("1:30");
  await neu.getByLabel(/Stundensatz/).fill("95");
  await neu.getByLabel(/Tätigkeit/).fill("Konzept Datenmodell");
  await neu.getByLabel(/Projekt/).fill("Relaunch Shop");
  await neu.getByLabel(/Abrechenbare Dauer/).fill("1:00");
  await neu.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByText("Eintrag angelegt.")).toBeVisible();

  const liste = page.getByRole("region", { name: "Leistungsliste" });
  await expect(liste).toContainText("Rheinpixel GmbH");
  await expect(liste).toContainText("Konzept Datenmodell");
  await expect(liste).toContainText("1:30 Std.");
  await expect(liste).toContainText("Relaunch Shop");
  // Berechnet wird die abrechenbare Stunde, nicht die erfassten 90 Minuten
  await expect(liste).toContainText("abr. 1:00");
  await expect(liste.getByTitle("abrechenbar")).toHaveText("abr.");
  await expect(liste).toContainText("95,00");
  await expect(liste).not.toContainText("142,50");
  // Kopf und Zeilen teilen das Raster: „Betrag“ steht rechtsbündig über dem Betrag, nicht über den Knöpfen (#1547)
  const kopfBetrag = await liste.locator(".table-row.head > div", { hasText: "Betrag" }).boundingBox();
  const zelleBetrag = await liste.locator(".table-row:not(.head) > .num").nth(2).boundingBox();
  expect(Math.round(kopfBetrag!.x + kopfBetrag!.width)).toBe(Math.round(zelleBetrag!.x + zelleBetrag!.width));
  // Mit Eintrag: keine axe-Verstöße, am Handy nicht breiter als der Bildschirm
  await ohneAxeVerstoesse(page, ["/leistungen"]);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Dauer unlesbar: Meldung, nichts gespeichert
  await liste.getByRole("button", { name: /bearbeiten/ }).click();
  const aendern = page.getByRole("form", { name: "Eintrag ändern" });
  await aendern.getByLabel("Dauer", { exact: true }).fill("abc");
  await aendern.getByRole("button", { name: "Speichern" }).click();
  await expect(aendern.getByRole("alert")).toContainText("Die Dauer ist nicht lesbar");
  await aendern.getByLabel("Dauer", { exact: true }).fill("2");
  await aendern.getByLabel(/Abrechenbare Dauer/).fill("");
  await aendern.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Eintrag gespeichert.")).toBeVisible();
  await expect(liste).toContainText("2:00 Std.");
  await expect(liste).toContainText("190,00");

  // Der Filter nach Kunde blendet fremde Einträge aus
  await page.getByRole("group", { name: "Filter" }).getByLabel("Kunde").selectOption({ label: "Nordwerk Software GmbH" });
  await expect(liste).toContainText("Keine Einträge für diesen Filter.");
  await page.getByRole("group", { name: "Filter" }).getByLabel("Kunde").selectOption({ label: "Alle Kunden" });
  await expect(liste).toContainText("Konzept Datenmodell");

  // Nicht abrechenbar: erfasst, aber ohne Betrag
  await liste.getByRole("button", { name: /bearbeiten/ }).click();
  await page
    .getByRole("form", { name: "Eintrag ändern" })
    .getByLabel(/Nicht abrechenbar/)
    .check();
  await page.getByRole("form", { name: "Eintrag ändern" }).getByRole("button", { name: "Speichern" }).click();
  await expect(liste).toContainText("nicht abrechenbar");
  await expect(liste).toContainText("davon abrechenbar 0:00 Std. mit 0,00");

  // Löschen fragt vorher nach; Abbrechen löscht nichts
  await liste.getByRole("button", { name: /löschen/ }).click();
  const dialog = page.getByRole("dialog", { name: "Eintrag löschen?" });
  await expect(dialog).toContainText("Rheinpixel GmbH");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(liste).toContainText("Konzept Datenmodell");
  await liste.getByRole("button", { name: /löschen/ }).click();
  await page.getByRole("dialog", { name: "Eintrag löschen?" }).getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByText("Eintrag gelöscht.")).toBeVisible();
  await expect(page.getByText("Hier stehen deine Zeiteinträge je Kunde.")).toBeVisible();
});

test("Leistungen abrechnen: Filter und Kästchen, Vorschau, Rechnungsentwurf nur mit den gewählten Einträgen, nicht zweimal abrechenbar, Stundennachweis im Entwurf ansehen und als Anhang (#417, #1933, #2397)", async () => {
  await go("/leistungen");
  const eintraege: [string, string, string, boolean][] = [
    ["1:30", "Konzept Datenmodell", "Relaunch Shop", false],
    ["2:00", "Entwicklung Warenkorb", "Relaunch Shop", false],
    ["1:00", "Rufbereitschaft", "Wartung", false],
    ["0:45", "Interne Abstimmung", "", true],
  ];
  for (const [dauer, text, projekt, intern] of eintraege) {
    await page.locator(".page-head").getByRole("button", { name: "Neuer Eintrag" }).click();
    const neu = page.getByRole("form", { name: "Neuer Eintrag" });
    await neu.getByLabel("Kunde").selectOption({ label: "Rheinpixel GmbH" });
    await neu.getByLabel("Dauer", { exact: true }).fill(dauer);
    await neu.getByLabel(/Stundensatz/).fill("95");
    await neu.getByLabel(/Tätigkeit/).fill(text);
    if (projekt) await neu.getByLabel(/Projekt/).fill(projekt);
    if (intern) await neu.getByLabel(/Nicht abrechenbar/).check();
    await neu.getByRole("button", { name: "Anlegen" }).click();
    await expect(page.getByText("Eintrag angelegt.")).toBeVisible();
  }

  const liste = page.getByRole("region", { name: "Leistungsliste" });
  const filter = page.getByRole("group", { name: "Filter" });
  const zeile = (text: string) => liste.locator(".table-row").filter({ hasText: text });

  // Projekt und Tätigkeit filtern ohne Rücksicht auf Groß- und Kleinschreibung und stehen in der Adresse
  await filter.getByLabel("Projekt").fill("WARTUNG");
  await expect(liste).toContainText("Rufbereitschaft");
  await expect(liste).not.toContainText("Konzept Datenmodell");
  await expect(page).toHaveURL(/projekt=WARTUNG/);
  await filter.getByLabel("Projekt").fill("");
  await filter.getByLabel("Tätigkeit").fill("warenkorb");
  await expect(liste).not.toContainText("Rufbereitschaft");
  await expect(liste).toContainText("Entwicklung Warenkorb");
  await filter.getByLabel("Tätigkeit").fill("");
  await expect(liste).toContainText("Rufbereitschaft");

  // Abrechnen ohne Kunden zeigt je Kunde die offene, abrechenbare Zeit (#2552); der Stand ist fest „offen“
  await page.getByRole("button", { name: "Abrechnen", exact: true }).click();
  const abrechnen = page.getByRole("form", { name: "Leistungen abrechnen" });
  await expect(abrechnen.locator(".table-row").filter({ hasText: "Rheinpixel GmbH" })).toContainText(/3 Einträge.*4:30 Std\..*427,50/);
  await expect(filter.getByLabel("Stand")).toHaveValue("offen");
  await expect(filter.getByLabel("Stand")).toBeDisabled();
  // Einzelne Einträge wählt man mit dem Kunden im Filter
  await filter.getByLabel("Kunde").selectOption({ label: "Rheinpixel GmbH" });
  // Die offenen, abrechenbaren Einträge sind gewählt, der interne fehlt: 4,5 Std. zu 95,00 € = 427,50 €
  await expect(liste.getByRole("checkbox", { name: /Eintrag vom .* abrechnen/ })).toHaveCount(3);
  await expect(liste.getByText("Interne Abstimmung")).toHaveCount(0);
  await expect(abrechnen).toContainText("3 Einträge gewählt, 4:30 Std., zusammen 427,50");

  // Der Filter grenzt ein und wählt wieder alle; ein abgehaktes Kästchen nimmt den Eintrag heraus
  await filter.getByLabel("Projekt").fill("shop");
  await expect(liste.getByRole("checkbox", { name: /Eintrag vom .* abrechnen/ })).toHaveCount(2);
  await expect(abrechnen).toContainText("2 Einträge gewählt, 3:30 Std., zusammen 332,50");
  await zeile("Entwicklung Warenkorb")
    .getByRole("checkbox", { name: /abrechnen/ })
    .uncheck();
  await expect(abrechnen).toContainText("1 Eintrag gewählt, 1:30 Std., zusammen 142,50");
  await abrechnen.getByRole("button", { name: "Rechnungsentwurf anlegen" }).click();

  // Der Entwurf zeigt, aus welchen Einträgen er entstanden ist: nur aus dem gewählten
  await expect(page).toHaveURL(/\/rechnungen\/[0-9a-f-]{36}/);
  const nachweis = page.getByRole("region", { name: "Enthaltene Leistungen" });
  await expect(nachweis).toContainText("Konzept Datenmodell");
  await expect(nachweis).not.toContainText("Entwicklung Warenkorb");
  await expect(nachweis).not.toContainText("Rufbereitschaft");
  await expect(nachweis).not.toContainText("Interne Abstimmung");
  // Den Stundennachweis gibt es schon im Entwurf zum Ansehen, in einem eigenen Tab, ohne Nummer (#2397); Inhalt und
  // Entwurfsvermerk prüfen stundennachweis.test.ts hier und in packages/dokumente
  const ansehen = nachweis.getByRole("link", { name: "Stundennachweis ansehen" });
  await expect(ansehen).toHaveAttribute("target", "_blank");
  const entwurfsNachweis = await page.request.get((await ansehen.getAttribute("href"))!);
  expect(entwurfsNachweis.headers()["content-type"]).toBe("application/pdf");
  expect(entwurfsNachweis.headers()["content-disposition"]).toMatch(/^inline; filename\*=UTF-8''Stundennachweis-Entwurf-\d{4}-\d{2}-\d{2}\.pdf$/);
  // Die Position nennt den Stundennachweis schon im Entwurf als Anlage (#2398)
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Leistungen");
  await expect(page.getByLabel("Beschreibung zu Position 1 (optional)")).toHaveValue(
    "Projekt: Relaunch Shop\nEinzelaufstellung im Stundennachweis zu dieser Rechnung (Anlage)",
  );

  // Zurück in der Liste: der abgerechnete Eintrag ist verknüpft und nicht mehr änderbar, die übrigen bleiben offen
  await go("/leistungen");
  await expect(liste.getByRole("link", { name: "Rechnungsentwurf" })).toHaveCount(1);
  // Statt gesperrter Knöpfe ohne sichtbaren Grund fehlen sie; die Zeile sagt, was zu tun ist (#2110)
  await expect(zeile("Konzept Datenmodell").getByRole("button", { name: /bearbeiten|löschen/ })).toHaveCount(0);
  await expect(zeile("Konzept Datenmodell")).toContainText("Rechnungsentwurf: zum Ändern den Entwurf löschen");
  await expect(zeile("Entwicklung Warenkorb").getByRole("button", { name: /bearbeiten/ })).toBeEnabled();
  await expect(zeile("Interne Abstimmung").getByRole("button", { name: /bearbeiten/ })).toBeEnabled();
  await filter.getByLabel("Stand").selectOption("abgerechnet");
  await expect(liste).toContainText("Konzept Datenmodell");
  await expect(liste).not.toContainText("Interne Abstimmung");

  // Das zweite Abrechnen bietet nur noch die offenen an; danach findet ein drittes nichts mehr
  await page.getByRole("button", { name: "Abrechnen", exact: true }).click();
  await filter.getByLabel("Kunde").selectOption({ label: "Rheinpixel GmbH" });
  const zweites = page.getByRole("form", { name: "Leistungen abrechnen" });
  await expect(liste.getByRole("checkbox", { name: /abrechnen/ })).toHaveCount(2);
  await expect(zweites).toContainText("2 Einträge gewählt, 3:00 Std., zusammen 285,00");
  await zweites.getByRole("button", { name: "Rechnungsentwurf anlegen" }).click();
  await expect(page).toHaveURL(/\/rechnungen\/[0-9a-f-]{36}/);

  // Festgeschrieben hängt der Stundennachweis als PDF an, gesperrt wie die Rechnung (#417); die Wahl beim Versand prüft
  // der Test „Anhänge an der Rechnung“, den Nachweis darin stundennachweis.test.ts
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
  const nummer = (await page.getByRole("heading", { level: 1 }).textContent())!.replace("Rechnung ", "").trim();
  const datei = `Stundennachweis-${nummer.replace(/[\\/:*?"<>|\s]+/g, "-")}.pdf`;
  const anhaenge = page.getByRole("region", { name: "Anhänge" });
  await expect(anhaenge.getByRole("link", { name: datei, exact: true })).toBeVisible();
  await expect(anhaenge.getByRole("button", { name: /entfernen/ })).toHaveCount(0);
  // Festgeschrieben ist der Nachweis ein Anhang; die Aktion des Entwurfs fällt weg
  await expect(page.getByRole("region", { name: "Enthaltene Leistungen" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Stundennachweis ansehen" })).toHaveCount(0);
  const pdf = await page.request.get((await anhaenge.getByRole("link", { name: `${datei} herunterladen` }).getAttribute("href"))!);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  await go("/leistungen");
  await page.getByRole("button", { name: "Abrechnen", exact: true }).click();
  await filter.getByLabel("Kunde").selectOption({ label: "Rheinpixel GmbH" });
  const noch = page.getByRole("form", { name: "Leistungen abrechnen" });
  await expect(noch).toContainText("keine offenen, abrechenbaren Einträge");
  await expect(liste.getByRole("checkbox")).toHaveCount(0);
  await expect(noch.getByRole("button", { name: "Rechnungsentwurf anlegen" })).toBeDisabled();
});

test("Mehrere Kunden in einem Durchgang abrechnen: je Kunde ein Entwurf, ohne Satz mit Grund im Ergebnis (#2552)", async () => {
  await go("/leistungen");
  for (const [kunde, satz] of [
    ["Rheinpixel GmbH", "95"],
    ["Alpenblick Media AG", "120"],
    ["Nordwerk Software GmbH", ""],
  ] as const) {
    await page.locator(".page-head").getByRole("button", { name: "Neuer Eintrag" }).click();
    const neu = page.getByRole("form", { name: "Neuer Eintrag" });
    await neu.getByLabel("Kunde").selectOption({ label: kunde });
    await neu.getByLabel("Dauer", { exact: true }).fill("2:00");
    if (satz) await neu.getByLabel(/Stundensatz/).fill(satz);
    await neu.getByLabel(/Tätigkeit/).fill("Monatsbetreuung");
    await neu.getByRole("button", { name: "Anlegen" }).click();
    await expect(page.getByText("Eintrag angelegt.")).toBeVisible();
  }
  await page.getByRole("button", { name: "Abrechnen", exact: true }).click();
  const abrechnen = page.getByRole("form", { name: "Leistungen abrechnen" });
  const zeile = (kunde: string) => abrechnen.locator(".table-row").filter({ hasText: kunde });
  await expect(zeile("Alpenblick Media AG")).toContainText(/1 Eintrag.*2:00 Std\..*240,00/);
  await expect(zeile("Nordwerk Software GmbH")).toContainText("fehlt der Stundensatz");
  await abrechnen.getByRole("button", { name: "Entwürfe anlegen" }).click();

  const ergebnis = abrechnen.getByRole("region", { name: "Ergebnis" });
  await expect(ergebnis).toContainText("2 von 3 Entwürfen angelegt");
  await expect(ergebnis.getByRole("link", { name: "Rechnungsentwurf öffnen" })).toHaveCount(2);
  await expect(ergebnis.getByRole("listitem").filter({ hasText: "Nordwerk Software GmbH" })).toContainText("fehlt der Stundensatz");
  // Abgerechnete Kunden verschwinden aus der Übersicht, der ohne Satz bleibt
  await expect(zeile("Rheinpixel GmbH")).toHaveCount(0);
  await expect(zeile("Nordwerk Software GmbH")).toBeVisible();
  // Der Test „Kontaktseite“ weiter unten erwartet Nordwerk ohne offene Einträge
  await page
    .getByRole("region", { name: "Leistungsliste" })
    .locator(".table-row")
    .filter({ hasText: "Nordwerk Software GmbH" })
    .getByRole("button", { name: /löschen/ })
    .click();
  await page.getByRole("dialog", { name: "Eintrag löschen?" }).getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByText("Eintrag gelöscht.")).toBeVisible();
  await ergebnis.getByRole("listitem").filter({ hasText: "Alpenblick Media AG" }).getByRole("link").click();
  await expect(page.getByRole("region", { name: "Enthaltene Leistungen" })).toContainText("Monatsbetreuung");
});

test("Verrechnung: Korrektur gegen die Rechnung ausgleichen, Rest sinkt, Aufheben stellt ihn her", async () => {
  // Rechnung 100,00 EUR netto, also 119,00 EUR brutto; die Korrektur mindert um 20,00 EUR netto
  await rechnungFestschreiben(page, {
    customer: "Rheinpixel GmbH · Köln",
    date: day(-5),
    lines: [["Verrechnung Beratung", "1", "100,00"]],
    gross: "119,00",
  });
  const rechnungUrl = page.url();

  // Korrektur anlegen und auf 20,00 EUR netto kürzen, dann festschreiben
  await page.getByRole("button", { name: "Rechnungskorrektur anlegen" }).click();
  // Die Korrektur ist eine eigene Rechnung: auf ihre Adresse warten, nicht auf das Muster, das die offene schon erfüllt
  await page.waitForURL((url) => /\/rechnungen\/[0-9a-f-]{36}$/.test(url.pathname) && url.toString() !== rechnungUrl);
  const korrekturUrl = page.url();
  await page.getByLabel("Einzelpreis netto Position 1").fill("-20,00");
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  // Das Neuladen setzt den Editor mit den gespeicherten Werten neu auf; erst danach die Rückfrage öffnen.
  await expect(page.getByText("Entwurf gespeichert.", { exact: true })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(page.getByLabel("Einzelpreis netto Position 1")).toHaveValue("-20,00");
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });

  // Zurück auf die Rechnung: der Rest steht bei 119,00 EUR, die Verrechnung fehlt noch
  await page.goto(rechnungUrl);
  await page.waitForLoadState("networkidle");
  const karte = page.getByRole("region", { name: "Verrechnung" });
  await expect(karte).toContainText(/offen sind noch\s*119,00\s*€/);
  await karte.getByRole("button", { name: "Mit der Korrektur verrechnen" }).click();

  // Das Formular ist offen: Betrag und Tag sind vorbelegt, der Grund ist Pflicht
  const formular = karte.locator("form");
  await formular.getByLabel("Gegenbeleg").selectOption({ index: 1 });
  await expect(formular.getByLabel("Betrag")).toHaveValue("23,80");
  // Der Tag der Korrektur kommt vom Server: currentDay() statt day(0), das beim Laden der Datei feststeht und nach Mitternacht hinter ihm läge
  await formular.getByLabel("Tag der Aufrechnung").fill(currentDay());
  await formular.getByLabel("Grund").fill("Korrektur TE-1");
  await expect(await axeVerstoesse(page)).toEqual([]);
  await formular.getByRole("button", { name: "Verrechnen" }).click();

  // Der Belegbetrag bleibt, der offene Rest sinkt um die verrechneten 23,80 EUR
  await expect(karte).toContainText(/offen sind noch\s*95,20\s*€/);
  await expect(karte).toContainText("Korrektur TE-1");
  await expect(karte).toContainText(/23,80\s*€/);

  // Die Buchung der Verrechnung führt im Journal auf die Rechnung, nicht auf die Bank (#877)
  await go("/buchungen");
  const verrechnungslinks = page.locator("tr").filter({ hasText: "Verrechnung" }).getByRole("link", { name: "Verrechnung" });
  await expect(verrechnungslinks).toHaveCount(2);
  const journalziele = (await verrechnungslinks.evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""))).sort();
  expect(journalziele).toEqual([new URL(rechnungUrl).pathname, new URL(korrekturUrl).pathname].sort());

  // Dieselbe Herkunft führt auch auf dem Kontenblatt der Forderungen auf Rechnung und Korrektur (#877)
  await go(`/konten/1400?jahr=${YEAR}&zeitraum=jahr`);
  const kontenlinks = page.locator("tr").filter({ hasText: "Verrechnung" }).getByRole("link", { name: "Verrechnung" });
  await expect(kontenlinks).toHaveCount(2);
  const kontenziele = (await kontenlinks.evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""))).sort();
  expect(kontenziele).toEqual([new URL(rechnungUrl).pathname, new URL(korrekturUrl).pathname].sort());

  // Nach dem Neuladen steht die Verrechnung weiterhin
  await page.goto(rechnungUrl);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("region", { name: "Verrechnung" })).toContainText(/offen sind noch\s*95,20\s*€/);

  // Aufheben: der Rest ist wieder 119,00 EUR, die Zeile verschwindet
  await page.getByRole("region", { name: "Verrechnung" }).getByRole("button", { name: "aufheben" }).click();
  await page.getByLabel("Tag der Aufhebung").fill(currentDay());
  await page.getByRole("button", { name: "Aufheben", exact: true }).click();
  await expect(page.getByRole("region", { name: "Verrechnung" })).toContainText(/offen sind noch\s*119,00\s*€/);
  await expect(page.getByRole("region", { name: "Verrechnung" }).getByText("Korrektur TE-1")).toHaveCount(0);
});

test("Bereits bezahlt speichert Zahlungsdienst und Datum und lässt die Rechnung offen (#1056)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Marktplatzbestellung");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("49,99");
  const zahlungsart = page.getByLabel("Zahlungsart", { exact: true });
  await zahlungsart.selectOption("bereits_bezahlt");
  await expect(page.getByLabel("Zahlungsziel in Tagen")).toHaveCount(0);
  const vorschau = page.getByRole("button", { name: "Vorschau", exact: true });
  const vorschauDialog = page.getByRole("dialog", { name: "Vorschau" });
  await vorschau.click();
  await expect(vorschauDialog.getByText("Gib für die Vorschau an, wann und wie die Rechnung bezahlt wurde.")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByLabel("Bezahlt über").fill("eBay");
  const paidOn = day(-1);
  await page.getByLabel("Bezahlt am").fill(paidOn);
  await vorschau.click();
  await expect(vorschauDialog.getByLabel("Vorschau der Rechnung")).toContainText("über eBay bezahlt");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Entwurf speichern", exact: true }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(zahlungsart).toHaveValue("bereits_bezahlt");
  await expect(page.getByLabel("Bezahlt über")).toHaveValue("eBay");
  await expect(page.getByLabel("Bezahlt am")).toHaveValue(paidOn);
  await page.getByRole("button", { name: "Festschreiben", exact: true }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByRole("region", { name: "Angaben" }).getByText("eBay")).toBeVisible();
  await expect(page.getByRole("region", { name: "Angaben" }).getByText("Fällig", { exact: true })).toHaveCount(0);
});

test("Festschreiben direkt nach „Entwurf speichern“: erst nach dem Neuladen, der Dialog bleibt offen", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Gleich festschreiben");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100,00");
  await page.getByRole("button", { name: "Entwurf speichern", exact: true }).click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  // Neu laden, damit sicher der gespeicherte Entwurf im Editor steht und nicht mehr das Formular von „/rechnungen/neu“
  await page.reload({ waitUntil: "networkidle" });
  const id = new URL(page.url()).pathname.split("/").pop()!;

  // Nach dem Speichern lädt die Seite den Entwurf neu und baut den Editor mit dem neuen Stand neu auf. Kommt die Antwort
  // spät (langsamer Server, CI), darf „Festschreiben“ bis dahin nicht gehen: sonst verwirft der Neuaufbau den offenen Dialog
  let neuGeladen = false;
  const ladeEntwurf = (url: URL) => url.pathname.startsWith("/_serverFn/") && decodeURIComponent(url.search).includes(id);
  await page.route(ladeEntwurf, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await new Promise((fertig) => setTimeout(fertig, 1500));
    const antwort = await route.fetch();
    neuGeladen = true;
    await route.fulfill({ response: antwort });
  });
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("120,00");
  await page.getByRole("button", { name: "Entwurf speichern", exact: true }).click();
  await page.locator(".main > .page-head").getByRole("button", { name: "Festschreiben" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Festschreiben", exact: true })).toBeVisible();
  expect(neuGeladen).toBe(true);
  await page.unroute(ladeEntwurf);

  // Nicht festschreiben: die Nummern der übrigen Tests bleiben, wie sie sind
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await page.getByRole("button", { name: "Entwurf löschen", exact: true }).click();
  await bestaetigen(page, "Entwurf löschen");
  await expect(page).toHaveURL(/\/rechnungen(?:\?.*)?$/);
});

test("Position zu 0,00 €: bleibt nach dem Neuladen mit 0,00 stehen, mit Hinweis, und sperrt das Festschreiben nicht (#2430)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Wartung Feuerlöscher");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("50,00");
  await page.getByRole("button", { name: "Position hinzufügen" }).click();
  await bezeichnungFeld(page, 2).fill("Anfahrt");
  await page.getByLabel("Menge Position 2").fill("1");
  const preis = page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 2/);
  await preis.fill("0,00");
  const hinweis = "Position zu 0,00 €: So steht sie auf dem Beleg. Fehlt der Preis, trag ihn ein.";
  await expect(preis).toHaveAccessibleDescription(hinweis);
  await expect(page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/)).not.toHaveAccessibleDescription(hinweis);
  await page.getByRole("button", { name: "Entwurf speichern", exact: true }).click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}$/);

  // Neu geladen steht der gespeicherte Preis da; bisher war das Feld leer, die Position unvollständig
  await page.reload({ waitUntil: "networkidle" });
  await expect(bezeichnungFeld(page, 2)).toHaveValue("Anfahrt");
  await expect(preis).toHaveValue("0,00");
  await expect(preis).not.toHaveAttribute("aria-invalid", "true");
  await expect(preis).toHaveAccessibleDescription(hinweis);
  await expect(page.locator(".banner", { hasText: "Vor dem Festschreiben" })).toHaveCount(0);
  await page.locator(".main > .page-head").getByRole("button", { name: "Festschreiben" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Festschreiben", exact: true })).toBeVisible();

  // Nicht festschreiben: die Nummern der übrigen Tests bleiben, wie sie sind
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await page.getByRole("button", { name: "Entwurf löschen", exact: true }).click();
  await bestaetigen(page, "Entwurf löschen");
  await expect(page).toHaveURL(/\/rechnungen(?:\?.*)?$/);
});

/**
 * Nach „Entwurf speichern“ baut die Seite den Editor mit dem gespeicherten Stand neu auf: beim ersten Speichern auf der
 * Adresse des neuen Entwurfs, danach mit dem neuen `updatedAt` im `key`. Was man bis dahin tippt, ginge verloren (#1148):
 * Beim ersten Speichern steht bis dahin die Ladeansicht statt des Editors (Seitenwechsel, `routes/_app.tsx`), beim weiteren
 * sind die Felder gesperrt. Die Eingabe landet erst im neu aufgebauten Editor. Das Neuladen ist verzögert, damit die Lücke
 * sicher entsteht.
 */
async function eingabeNachDemSpeichern(bereich: "rechnungen" | "angebote") {
  await go(`/${bereich}/neu`);
  await kundeWaehlen(page);
  const beschreibung = bezeichnungFeld(page, 1);
  await beschreibung.fill("Erster Stand");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100,00");

  // Die Adresse des Entwurfs steht vor dem Speichern noch nicht fest: alle Abfragen verzögern, nicht nur die des Entwurfs
  const abfrage = (url: URL) => url.pathname.startsWith("/_serverFn/");
  await page.route(abfrage, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await new Promise((fertig) => setTimeout(fertig, 1500));
    await route.fulfill({ response: await route.fetch() });
  });
  const speichern = page.getByRole("button", { name: "Entwurf speichern", exact: true });

  // Erstes Speichern: Wechsel von „neu“ auf den Entwurf, dazwischen die Ladeansicht ohne Editor
  await speichern.click();
  await expect(page.locator("#inhalt").getByRole("status")).toContainText("Seite wird geladen");
  await beschreibung.fill("Gleich danach getippt");
  // „Entwurf löschen“ gibt es erst im Editor des gespeicherten Entwurfs
  await expect(page.getByRole("button", { name: "Entwurf löschen", exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/${bereich}/[0-9a-f-]{36}$`));
  await expect(beschreibung).toHaveValue("Gleich danach getippt");

  // Weiteres Speichern: Neuaufbau mit dem neuen Stand
  await speichern.click();
  await expect(beschreibung).toBeDisabled();
  await beschreibung.fill("Beim zweiten Speichern getippt");
  await expect(page.getByText("Entwurf gespeichert.")).toBeVisible();
  await expect(beschreibung).toHaveValue("Beim zweiten Speichern getippt");
  await page.unroute(abfrage);

  // Nicht festschreiben: die Nummern der übrigen Tests bleiben, wie sie sind
  await page.getByRole("button", { name: "Entwurf löschen", exact: true }).click();
  await bestaetigen(page, "Entwurf löschen");
  await expect(page).toHaveURL(new RegExp(`/${bereich}(?:\\?.*)?$`));
}

test("Neue Rechnung: Eingaben direkt nach dem Speichern bleiben erhalten (#1148)", async () => {
  await eingabeNachDemSpeichern("rechnungen");
});

test("Neues Angebot: Eingaben direkt nach dem Speichern bleiben erhalten (#1148)", async () => {
  await eingabeNachDemSpeichern("angebote");
});

/** Kurz nacheinander gespeichert, baut sich der Editor jedes Mal mit dem gespeicherten Stand neu auf (#1804) */
async function kurzNacheinanderImEntwurf(bereich: "rechnungen" | "angebote") {
  await go(`/${bereich}/neu`);
  await kundeWaehlen(page);
  const beschreibung = bezeichnungFeld(page, 1);
  await beschreibung.fill("Erster Stand");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100,00");
  const speichern = page.getByRole("button", { name: "Entwurf speichern", exact: true });
  await speichern.click();
  // „Entwurf löschen“ gibt es erst im Editor des gespeicherten Entwurfs
  const loeschen = page.getByRole("button", { name: "Entwurf löschen", exact: true });
  await expect(loeschen).toBeVisible();

  await kurzNacheinanderSpeichern({ feld: beschreibung, speichern, texte: ["Stand eins", "Stand zwei", "Stand drei"] });

  // Nicht festschreiben: die Nummern der übrigen Tests bleiben, wie sie sind
  await loeschen.click();
  await bestaetigen(page, "Entwurf löschen");
  await expect(page).toHaveURL(new RegExp(`/${bereich}(?:\\?.*)?$`));
}

test("Rechnungsentwurf: Kurz nacheinander gespeichert, baut sich der Editor jedes Mal neu auf (#1804)", async () => {
  await kurzNacheinanderImEntwurf("rechnungen");
});

test("Angebotsentwurf: Kurz nacheinander gespeichert, baut sich der Editor jedes Mal neu auf (#1804)", async () => {
  await kurzNacheinanderImEntwurf("angebote");
});

/**
 * Zwei Entwürfe für zwei neue Kunden; am zweiten bleibt „Entwurf gespeichert.“ nach dem Speichern stehen, nach dem Wechsel
 * ohne Neuladen über die Schnellsuche zum ersten nicht mehr (#1843). Danach beide Entwürfe wieder gelöscht.
 */
async function meldungBeimWechsel(bereich: "rechnungen" | "angebote") {
  const art = bereich === "rechnungen" ? "Rechnungsentwurf" : "Angebotsentwurf";
  const kunden = [`Meldekunde ${art} Ost · Rostock`, `Meldekunde ${art} West · Aachen`] as const;
  const name = (kunde: string) => kunde.split(" · ")[0]!;
  // Der Entwurf, nicht der Kontakt mit demselben Namen
  const treffer = (kunde: string) => new RegExp(`${art}\\s*${name(kunde)}`);
  const speichern = page.getByRole("button", { name: "Entwurf speichern", exact: true });
  const loeschen = page.getByRole("button", { name: "Entwurf löschen", exact: true });
  const gespeichert = page.getByRole("status").filter({ hasText: "Entwurf gespeichert." });
  const sql = postgres(databaseUrlFuer(DURCHLAUF), { max: 1 });
  try {
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'e2e', true)`;
      await tx`insert into contacts (name, ort, land, is_customer, is_supplier)
        values (${name(kunden[0])}, 'Rostock', 'DE', true, false), (${name(kunden[1])}, 'Aachen', 'DE', true, false)`;
    });
    for (const kunde of kunden) {
      await go(`/${bereich}/neu`);
      await kundeWaehlen(page, kunde);
      await bezeichnungFeld(page, 1).fill("Beratung");
      await page.getByLabel("Menge Position 1").fill("1");
      await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100,00");
      await speichern.click();
      // „Entwurf löschen“ gibt es erst im Editor des gespeicherten Entwurfs
      await expect(loeschen).toBeVisible();
    }
    // Derselbe Entwurf geändert und gespeichert: Die Meldung bleibt, auch über den Neuaufbau des Editors
    await bezeichnungFeld(page, 1).fill("Beratung, zweiter Stand");
    await speichern.click();
    await expect(gespeichert).toBeVisible();

    await ueberSchnellsuche(page, name(kunden[0]), treffer(kunden[0]));
    await expect(page.getByRole("combobox", { name: "Kunde", exact: true })).toHaveValue(kunden[0]);
    await expect(gespeichert).toHaveCount(0);

    // Nicht festschreiben: die Nummern der übrigen Tests bleiben, wie sie sind
    await loeschen.click();
    await bestaetigen(page, "Entwurf löschen");
    await expect(page).toHaveURL(new RegExp(`/${bereich}(?:\\?.*)?$`));
    await ueberSchnellsuche(page, name(kunden[1]), treffer(kunden[1]));
    await loeschen.click();
    await bestaetigen(page, "Entwurf löschen");
    await expect(page).toHaveURL(new RegExp(`/${bereich}(?:\\?.*)?$`));
  } finally {
    // Nicht in den Zahlen der folgenden Tests
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'e2e', true)`;
      await tx`update contacts set archived_at = now() where name in ${sql([name(kunden[0]), name(kunden[1])])}`;
    });
    await sql.end();
  }
}

test("Rechnungsentwurf: Beim Wechsel ohne Neuladen bleibt die Meldung des vorigen Entwurfs nicht stehen (#1843)", async () => {
  await meldungBeimWechsel("rechnungen");
});

test("Angebotsentwurf: Beim Wechsel ohne Neuladen bleibt die Meldung des vorigen Entwurfs nicht stehen (#1843)", async () => {
  await meldungBeimWechsel("angebote");
});

test("Speichern schlägt fehl: der Fokus steht danach wieder im Feld, aus dem gespeichert wurde (#1148)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  const beschreibung = bezeichnungFeld(page, 1);
  await beschreibung.fill("Beratung");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100,00");
  // Nur die Anfrage zum Speichern scheitert, die Vorschau nicht
  const speichern = (url: URL) => url.pathname.startsWith("/_serverFn/");
  await page.route(speichern, (route) =>
    route.request().method() === "POST" && route.request().postData()?.includes('"draft"') ? route.abort() : route.fallback(),
  );
  // Enter im Feld speichert; während der Anfrage ist das Feld gesperrt und verliert den Fokus
  await beschreibung.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: /fetch|Netzwerk|network/i })).toBeVisible();
  await expect(beschreibung).toBeEnabled();
  await expect(beschreibung).toBeFocused();
  await expect(page).toHaveURL(/\/rechnungen\/neu/);
  await page.unroute(speichern);
});

test("Kopieren mit Fehler im Entwurf: der Fokus steht auf dem Feld mit Fehler, nicht auf dem Knopf (#1148)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Beratung");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100,00");
  await page.getByRole("button", { name: "Entwurf speichern", exact: true }).click();
  await expect(page.getByRole("button", { name: "Entwurf löschen", exact: true })).toBeVisible();
  const rabatt = page.getByLabel("Gesamtrabatt (optional)");
  await rabatt.fill("2000");
  // Kopieren prüft vorher die Angaben; während die Aktion läuft, sind die Felder gesperrt und nehmen keinen Fokus an
  await page.getByRole("button", { name: "Kopieren", exact: true }).click();
  await expect(page.getByText("Der Gesamtrabatt ist höher als die Summe der Positionen")).toBeVisible();
  await expect(rabatt).toBeFocused();
  await page.getByRole("button", { name: "Entwurf löschen", exact: true }).click();
  await bestaetigen(page, "Entwurf löschen");
  await expect(page).toHaveURL(/\/rechnungen(?:\?.*)?$/);
});

test("Wiederkehrende Rechnung: Eingaben direkt nach dem Speichern bleiben erhalten (#1793)", async () => {
  await go("/rechnungen/wiederkehrend/neu");
  const bezeichnung = page.getByLabel("Bezeichnung", { exact: true });
  await bezeichnung.fill("Wartung Sperre");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Wartung");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100,00");
  await page.getByRole("button", { name: "Vorlage anlegen" }).click();
  await page.waitForURL(/\/rechnungen\/wiederkehrend\/[0-9a-f-]{36}$/);
  // Das Formular der neuen Seite, nicht mehr das von „neu“
  await expect(page.getByRole("heading", { name: "Wartung Sperre", level: 1 })).toBeVisible();

  await bezeichnung.fill("Wartung gespeichert");
  await eingabeNachAktion(page, {
    aktion: page.getByRole("button", { name: "Speichern", exact: true }),
    feld: bezeichnung,
    text: "Gleich danach getippt",
    neuGeladen: page.getByRole("heading", { name: "Wartung gespeichert", level: 1 }),
  });
});

test("Wiederkehrende Rechnung: Kurz nacheinander gespeichert, baut sich das Formular jedes Mal neu auf (#1804)", async () => {
  // Die Vorlage aus dem Test davor
  await kurzNacheinanderSpeichern({
    feld: page.getByLabel("Bezeichnung", { exact: true }),
    speichern: page.getByRole("button", { name: "Speichern", exact: true }),
    texte: ["Wartung eins", "Wartung zwei", "Wartung drei"],
  });
});

test("Wiederkehrende Rechnung: Speichern schlägt fehl, der Fokus steht danach wieder im Feld (#1793)", async () => {
  // Die Vorlage aus den Tests davor
  await fokusNachFehlschlag(page, page.getByLabel("Bezeichnung", { exact: true }));
  // Die Vorlage gehört nur diesen drei Tests
  await page.getByRole("button", { name: "Löschen", exact: true }).click();
  await bestaetigen(page, "Vorlage löschen");
  await expect(page).toHaveURL(/\/rechnungen\/wiederkehrend(?:\?.*)?$/);
});

test("Wiederkehrende Rechnung: Leistungszeitraum bis zum Rechnungsmonat, die Vorschau nennt das abgelaufene Quartal (#2516)", async () => {
  await go("/rechnungen/wiederkehrend/neu");
  await page.getByLabel("Nächste Rechnung am").fill("2026-12-31");
  await page.getByLabel("Intervall").selectOption({ label: "vierteljährlich" });
  const zeitraum = page.getByLabel("Leistungszeitraum", { exact: true });
  await zeitraum.selectOption({ label: "Bis zum Rechnungsmonat (die Monate bis einschließlich Rechnungsmonat)" });
  await bezeichnungFeld(page, 1).fill("Wartung {quartal} {jahr}");
  const vorschau = page.getByRole("region", { name: "Vorschau" });
  await expect(vorschau).toContainText("Am 31.12.2026, Leistungszeitraum 01.10.2026 – 31.12.2026");
  await expect(vorschau.getByRole("listitem").first()).toHaveText("Wartung Q4 2026");
  // Bei Wochen heißt derselbe Modus nach dem Rechnungsdatum und endet an ihm
  await page.getByLabel("Intervall").selectOption({ label: "alle 2 Wochen" });
  await expect(zeitraum.locator("option:checked")).toHaveText("Bis zum Rechnungsdatum (die Tage bis einschließlich Rechnungsdatum)");
  await expect(vorschau).toContainText("Am 31.12.2026, Leistungszeitraum 18.12.2026 – 31.12.2026");
});

test("Artikel-API: Rechte, Anlegen, Suchen und Ändern im Katalog (#297)", async ({ request }) => {
  await go("/einstellungen?bereich=ki");
  const access = page.getByLabel("Zugang für KI-Assistenten und API einschalten");
  if (!(await access.isChecked())) {
    await access.click();
    await expect(access).toBeChecked();
  }
  const tokens = page.getByRole("region", { name: "API-Tokens" });
  const form = tokens.getByRole("form", { name: "Neues Token" });
  const scopes = form.getByRole("group", { name: "Rechte" });
  async function tokenHeaders(name: string, scope: "artikel:lesen" | "artikel:schreiben") {
    await form.getByLabel("Name").fill(name);
    await scopes.getByRole("checkbox", { name: /haben:lesen/ }).uncheck();
    await scopes.getByRole("checkbox", { name: new RegExp(`${scope}$`) }).check();
    await form.getByRole("button", { name: "Token anlegen" }).click();
    const token = await tokens.getByLabel(new RegExp(`Token für „${name}“`)).inputValue();
    expect(token).toMatch(/^hb_/);
    // Beim Neuladen der Tokenliste wird das Formular ersetzt.
    await expect(tokens.locator(".history-row", { hasText: name })).toBeVisible();
    return { Authorization: `Bearer ${token}` };
  }
  const reader = await tokenHeaders("Artikel lesen E2E", "artikel:lesen");
  const writer = await tokenHeaders("Artikel schreiben E2E", "artikel:schreiben");

  const path = "/api/v1/artikel";
  const article = {
    number: "KAT-E2E-297",
    description: "Netzwerksprechstunde",
    detail: "Fernwartung nach Termin",
    unit: "Std.",
    unitPrice: 6500,
    taxRate: 1900,
    priceIncludesTax: true,
    note: "Preis je Stunde",
  };
  expect((await page.request.get(path)).status()).toBe(401);
  expect((await request.post(path, { headers: reader, data: article })).status()).toBe(403);
  expect((await request.post(path, { headers: writer, data: { ...article, unitPrice: 65.5 } })).status()).toBe(400);
  const created = await request.post(path, { headers: writer, data: article });
  expect(created.status()).toBe(201);
  const result = (await created.json()) as { id: string };
  expect(result).toMatchObject({ ...article, id: expect.any(String), archived: false });
  const resource = `${path}/${result.id}`;
  expect(created.headers().location).toBe(resource);

  const byNumber = await request.get(path, { headers: reader, params: { q: article.number.toLowerCase(), limit: 1 } });
  expect(byNumber.status()).toBe(200);
  expect(await byNumber.json()).toMatchObject({ data: [result], total: 1, limit: 1, offset: 0 });
  const secondPage = await request.get(path, { headers: reader, params: { q: article.number, limit: 1, offset: 1 } });
  expect(await secondPage.json()).toMatchObject({ data: [], total: 1, offset: 1 });
  const single = await request.get(resource, { headers: reader });
  expect(single.status()).toBe(200);
  expect(await single.json()).toEqual(result);
  expect((await request.get(`${path}/00000000-0000-4000-8000-000000000000`, { headers: reader })).status()).toBe(404);

  const changes = { unitPrice: 7550, description: "Netzwerksprechstunde am Nachmittag" };
  expect((await request.patch(resource, { headers: reader, data: changes })).status()).toBe(403);
  const updated = await request.patch(resource, { headers: writer, data: changes });
  expect(updated.status()).toBe(200);
  expect(await updated.json()).toMatchObject({ ...article, ...changes, id: result.id, archived: false });

  await go("/artikel");
  const list = page.getByRole("region", { name: "Artikelliste" });
  const row = list.locator(".article-cols").filter({ hasText: changes.description });
  await expect(row).toContainText("75,50\u00a0€ brutto je Std.");
  await row.getByRole("button", { name: "Archivieren", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Artikel archiviert." })).toBeVisible();
  const active = await request.get(path, { headers: writer, params: { q: changes.description } });
  expect(await active.json()).toMatchObject({ data: [], total: 0 });
  const archived = await request.get(path, { headers: writer, params: { q: changes.description, archived: true } });
  expect(await archived.json()).toMatchObject({ data: [{ id: result.id, archived: true }], total: 1 });
});

test("Kopieren: festgeschriebene Rechnung und daraus wieder der Entwurf als neuer Entwurf mit denselben Positionen, das Original bleibt", async () => {
  await rechnungFestschreiben(page, {
    customer: "Rheinpixel GmbH · Köln",
    date: day(-4),
    lines: [["Monatliche Betreuung Server", "3", "80,00"]],
    gross: "285,60",
  });
  const originalUrl = page.url();
  await page.getByRole("button", { name: "Kopieren", exact: true }).click();
  await page.waitForURL((url) => /\/rechnungen\/[0-9a-f-]{36}$/.test(url.pathname) && url.toString() !== originalUrl);
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Monatliche Betreuung Server");
  await expect(page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/)).toHaveValue("80,00");
  await expect(page.getByLabel("Rechnungsdatum")).not.toHaveValue(day(-4));

  // Aus dem gerade kopierten Entwurf entsteht mit „Kopieren“ wieder ein neuer Entwurf (#1465); Ungespeichertes wird vorher
  // gespeichert, die Kopie und der Entwurf selbst zeigen also die geänderte Position
  const draftUrl = page.url();
  await bezeichnungFeld(page, 1).fill("Betreuung Server, Dezember");
  await page.getByRole("button", { name: "Kopieren", exact: true }).click();
  await page.waitForURL((url) => /\/rechnungen\/[0-9a-f-]{36}$/.test(url.pathname) && url.toString() !== draftUrl);
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Betreuung Server, Dezember");
  await expect(page.getByRole("button", { name: "Festschreiben", exact: true }).first()).toBeVisible();
  await page.goto(draftUrl);
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Betreuung Server, Dezember");

  await page.goto(originalUrl);
  await expect(page.getByRole("button", { name: "Kopieren", exact: true })).toBeVisible();
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible();
});

test("Angebotsentwurf kopieren: die Kopie hat Positionen und Ungespeichertes, der Entwurf bleibt als Vorlage (#1881)", async () => {
  await go("/angebote/neu");
  // Kopieren prüft vorher die Angaben wie beim Rechnungsentwurf, auch den Kunden
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Wartungspaket");
  await page.getByLabel("Menge Position 1").fill("40");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("12,50");
  // Ein noch nie gespeichertes Angebot hat nichts zum Kopieren
  await expect(page.getByRole("button", { name: "Kopieren", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  await page.waitForURL(/angebote\/[0-9a-f-]{36}$/);
  await page.waitForLoadState("networkidle");

  const vorlage = page.url();
  await bezeichnungFeld(page, 1).fill("Wartungspaket für 50 Geräte");
  await page.getByRole("button", { name: "Kopieren", exact: true }).click();
  await page.waitForURL((url) => /\/angebote\/[0-9a-f-]{36}$/.test(url.pathname) && url.href !== vorlage);
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Wartungspaket für 50 Geräte");
  await expect(page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/)).toHaveValue("12,50");
  await expect(page.getByRole("button", { name: "Festschreiben", exact: true }).first()).toBeVisible();
  await page.goto(vorlage);
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Wartungspaket für 50 Geräte");
});

test("Kontaktseite: Zeiteinträge des Kunden erfassen und ansehen, Rechnung mit diesem Kunden schreiben (#1557)", async () => {
  await go("/kontakte");
  const kontakt = (await page.getByRole("link", { name: "Nordwerk Software GmbH" }).first().getAttribute("href"))!;
  await go(kontakt);
  // Im Seitenkopf: die Navigation hat ebenfalls einen Link „Zeiteinträge“
  const kopf = page.locator(".main > .page-head");
  // Ohne offene Einträge: nur „Zeiteinträge“, als Einstieg zum Erfassen
  await kopf.getByRole("link", { name: "Zeiteinträge", exact: true }).click();
  await page.waitForURL(/\/leistungen\?kunde=[0-9a-f-]{36}$/);
  await page.locator(".page-head").getByRole("button", { name: "Neuer Eintrag" }).click();
  const neu = page.getByRole("form", { name: "Neuer Eintrag" });
  await expect(neu.getByLabel("Kunde").locator("option:checked")).toHaveText("Nordwerk Software GmbH");
  await neu.getByLabel("Dauer", { exact: true }).fill("1:30");
  await neu.getByLabel(/Stundensatz/).fill("95");
  await neu.getByLabel(/Tätigkeit/).fill("Workshop Kontaktseite");
  await neu.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByText("Eintrag angelegt.")).toBeVisible();

  // Mit offenen Einträgen nennt der Link die Dauer und führt zum Stand „offen“
  await go(kontakt);
  await kopf.getByRole("link", { name: "Zeiteinträge · 1:30 offen" }).click();
  await page.waitForURL(/\/leistungen\?kunde=[0-9a-f-]{36}&stand=offen$/);
  const liste = page.getByRole("region", { name: "Leistungsliste" });
  await expect(liste).toContainText("Workshop Kontaktseite");

  // Rechnung schreiben: der Entwurf hat den Kunden schon gewählt
  await go(kontakt);
  await kopf.getByRole("link", { name: "Rechnung schreiben" }).click();
  await page.waitForURL(/\/rechnungen\/neu\?kunde=[0-9a-f-]{36}$/);
  await expect(page.getByRole("combobox", { name: "Kunde", exact: true })).toHaveValue(/^Nordwerk Software GmbH/);

  // Aufräumen: der Eintrag gehört nur zu diesem Test
  await go("/leistungen");
  await liste
    .locator(".table-row")
    .filter({ hasText: "Workshop Kontaktseite" })
    .getByRole("button", { name: /löschen/ })
    .click();
  await page.getByRole("dialog", { name: "Eintrag löschen?" }).getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByText("Eintrag gelöscht.")).toBeVisible();
});

test("Stornierte Rechnung als Ersatz erneut ausstellen, Leistungszeitraum und Bezug bleiben erhalten (#1454)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page, "Nordwerk Software GmbH · Hamburg");
  await page.getByLabel("Rechnungsdatum").fill(currentDay());
  await page.getByLabel("Leistung von").fill(day(-24));
  await page.getByLabel("Leistung bis").fill(day(-23));
  await bezeichnungFeld(page, 1).fill("Beratung zur Website");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100,00");
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "Festschreiben", exact: true }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
  const original = new URL(page.url()).pathname;
  const originalTitel = (await page.getByRole("heading", { level: 1 }).textContent())?.trim() ?? "";
  const ersatzAktion = page.getByRole("button", { name: "Ersatzrechnung erstellen", exact: true });
  await expect(ersatzAktion).toHaveCount(0);
  await page.getByRole("button", { name: "Stornieren", exact: true }).click();
  await bestaetigen(page, "Stornieren");
  await expect(page.getByRole("heading", { level: 1, name: /^Stornorechnung/ })).toBeVisible();
  await go(original);
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(ersatzAktion).toBeInViewport({ ratio: 1 });
  if (viewport) await page.setViewportSize(viewport);

  // Eine normale Kopie bleibt eine neue Rechnung ohne alten Leistungszeitraum und ohne Austauschbezug.
  await page.getByRole("button", { name: "Kopieren", exact: true }).click();
  await page.waitForURL((url) => url.pathname !== original && /^\/rechnungen\/[0-9a-f-]{36}$/.test(url.pathname));
  await expect(page.getByLabel("Leistung von")).toHaveValue("");
  const originalLink = page.getByRole("link", { name: originalTitel, exact: true });
  await expect(originalLink).toHaveCount(0);
  await go(original);

  await ersatzAktion.click();
  await page.waitForURL((url) => url.pathname !== original && /^\/rechnungen\/[0-9a-f-]{36}$/.test(url.pathname));
  const ersatz = new URL(page.url()).pathname;
  await expect(originalLink).toHaveAttribute("href", original);
  await expect(page.getByLabel("Leistung von")).toHaveValue(day(-24));
  await expect(page.getByLabel("Leistung bis")).toHaveValue(day(-23));
  await bezeichnungFeld(page, 1).fill("Beratung zur Website, ergänzte Beschreibung");
  await page.getByRole("button", { name: "Entwurf speichern" }).click();
  await expect(page.getByText("Entwurf gespeichert.", { exact: true })).toBeVisible();
  await expect(originalLink).toHaveAttribute("href", original);
  await page.getByRole("button", { name: "Festschreiben", exact: true }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
  await expect(originalLink).toHaveAttribute("href", original);
  const ersatzTitel = (await page.getByRole("heading", { level: 1 }).textContent())?.trim() ?? "";
  await go(original);
  await expect(page.getByRole("link", { name: ersatzTitel, exact: true })).toHaveAttribute("href", ersatz);
  await expect(ersatzAktion).toHaveCount(0);
});

test("Seiten mit den Daten dieses Abschnitts ohne axe-Verstöße", async () => {
  await ohneAxeVerstoesse(page, ["/angebote", "/einstellungen?bereich=email", "/rechnungen"]);
});

test("Sondergebiete: Hinweis ohne stille Änderung in Kontakt, Rechnung und Angebot (#1046)", async () => {
  await sondergebietePruefen(page);
});

test("Sondergebiete: tatsächlichen Leistungsort in Rechnung, Angebot und Serie selbst bestätigen (#1046)", async () => {
  await sondergebietsLeistungsortPruefen(page);
});

test("PDF-Vorschau: ohne PDF-Anzeige im Browser eine Karte statt des leeren Rahmens, „PDF öffnen“ auch am Desktop (#2113)", async ({ browser }) => {
  // Rechnung und Angebot hat dieser Abschnitt schon festgeschrieben; dazu ein Beleg als PDF, der in der Seitenansicht steht (#2155)
  await go("/belege");
  await page
    .locator("input[type=file][multiple]")
    .setInputFiles([{ name: "vorschau-beleg.pdf", mimeType: "application/pdf", buffer: Buffer.from(textPdf(["Vorschau"])) }]);
  await expect(page.getByText("vorschau-beleg.pdf: abgelegt.")).toBeVisible();
  const sql = postgres(databaseUrlFuer(DURCHLAUF), { max: 1 });
  const seiten: [string, string][] = [];
  try {
    const [rechnung] = await sql`select id from invoices where status = 'final' and kind = 'rechnung' order by number limit 1`;
    const [angebot] = await sql`select id from quotes where status = 'final' order by number limit 1`;
    const [beleg] = await sql`select id from documents where filename = 'vorschau-beleg.pdf'`;
    seiten.push(
      [`/rechnungen/${rechnung!.id}`, `/api/rechnung/${rechnung!.id}/pdf`],
      [`/angebote/${angebot!.id}`, `/api/angebot/${angebot!.id}`],
      [`/belege/${beleg!.id}`, `/api/beleg/${beleg!.id}`],
    );
  } finally {
    await sql.end();
  }
  for (const anzeige of [false, true]) {
    const context = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 1280, height: 900 } });
    // Wie Chrome mit „PDFs herunterladen“ bzw. ein Browser mit eingebauter Anzeige (HTML, „PDF viewing support“)
    await context.addInitScript((wert) => Object.defineProperty(Navigator.prototype, "pdfViewerEnabled", { get: () => wert, configurable: true }), anzeige);
    const seite = await context.newPage();
    // Ohne Anzeige lädt die Seite das PDF gar nicht erst, sonst lädt der Browser es womöglich herunter
    const geladen: string[] = [];
    seite.on("request", (anfrage) => {
      if (/\/api\/(rechnung|angebot|beleg)\//.test(anfrage.url())) geladen.push(new URL(anfrage.url()).pathname);
    });
    for (const [url, pdf] of seiten) {
      await gehe(seite, url);
      const beleg = url.startsWith("/belege/");
      // Der Beleg zeigt seine Seiten selbst, mit und ohne PDF-Anzeige des Browsers gleich; „Öffnen“ steht in seiner Leiste
      const vorschau = beleg ? seite.getByRole("region", { name: "Beleg" }) : seite.getByRole("region", { name: "PDF" });
      const oeffnen = beleg ? vorschau.getByRole("link", { name: "Öffnen" }) : vorschau.getByRole("link", { name: "PDF öffnen" });
      await expect(oeffnen, url).toBeVisible();
      await expect(oeffnen).toHaveAttribute("href", pdf);
      await expect(oeffnen).toHaveAttribute("target", "_blank");
      // Herunterladen steht in beiden Fällen nur im Seitenkopf, bei Rechnung und Angebot als „PDF herunterladen“, beim Beleg als „Original herunterladen“
      await expect(vorschau.getByRole("link", { name: /herunterladen/ })).toHaveCount(0);
      // Beim Beleg im Menü `⋯` des Kopfs (#1975)
      if (beleg) await seite.locator(".page-head").getByRole("button", { name: "Weitere Aktionen" }).click();
      await expect(seite.locator(".page-head").locator(`a[href="${pdf}?download"]`)).toBeVisible();
      if (beleg) await seite.keyboard.press("Escape");
      if (beleg) {
        await expect(seite.locator("iframe")).toHaveCount(0);
        await expect(vorschau.getByRole("img", { name: "Seite 1" })).toBeVisible();
      } else if (anzeige) {
        await expect(vorschau.locator("iframe")).toHaveAttribute("src", `${pdf}#view=Fit`);
      } else {
        await expect(vorschau.locator("iframe")).toHaveCount(0);
        await expect(vorschau).toContainText("Dein Browser zeigt das PDF hier nicht an.");
      }
      if (beleg && anzeige) {
        // Die Leertaste lädt den Link im Menü wie Enter, das Menü schließt (#1975)
        await seite.locator(".page-head").getByRole("button", { name: "Weitere Aktionen" }).press("Enter");
        await expect(seite.getByRole("menuitem", { name: "Original herunterladen" })).toBeFocused();
        const download = seite.waitForEvent("download");
        await seite.keyboard.press(" ");
        await download;
        await expect(seite.getByRole("menu")).toHaveCount(0);
        // Am Handy öffnet „Beleg“ das Blatt von unten, auch bei einem PDF (#2155): ein Knopf, kein Link in einen eigenen Tab
        await seite.setViewportSize({ width: 375, height: 812 });
        await expect(seite.locator(".action-bar").getByRole("button", { name: "Beleg" })).toBeVisible();
        await expect(seite.locator(".action-bar").getByRole("link", { name: "Beleg" })).toHaveCount(0);
        await seite.setViewportSize({ width: 1280, height: 900 });
      }
    }
    if (!anzeige) expect(geladen).toEqual([]);
    await context.close();
  }
});

test("Vorschaufenster eines Stornos: keine Karte „Zahlungen“ mit dem Weg in den Bankabgleich, wie auf seiner Seite (#2253)", async () => {
  await rechnungFestschreiben(page, {
    customer: "Nordwerk Software GmbH · Hamburg",
    date: currentDay(),
    lines: [["Beratung für das Vorschaufenster", "1", "100,00"]],
    gross: "119,00",
  });
  await page.getByRole("button", { name: "Stornieren", exact: true }).click();
  await bestaetigen(page, "Stornieren");
  const titel = page.getByRole("heading", { level: 1, name: /^Stornorechnung/ });
  await expect(titel).toBeVisible();
  const nummer = (await titel.textContent())!.trim().split(" ")[1]!;
  await expect(page.getByRole("region", { name: "Zahlungen" })).toHaveCount(0);

  await go("/rechnungen");
  await page.getByRole("button", { name: `Vorschau von Nordwerk Software GmbH, ${nummer}` }).click();
  const fenster = page.getByRole("dialog");
  // Erst wenn der Steuersatz da ist, sind die Angaben geladen
  await expect(fenster.getByRole("region", { name: "Rechnungsdaten" })).toContainText("19 %");
  await expect(fenster.getByRole("region", { name: "Zahlungen" })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("Keine Fehler im Browser", async () => {
  expect(pageErrors).toEqual([]);
});
