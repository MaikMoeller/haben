import { expect, type Page, test } from "@playwright/test";
import { currentDay, day, firstLink, YEAR } from "./daten.ts";
import type { Durchlauf } from "./durchlaeufe.ts";
import { axeVerstoesse, bestaetigen, durchlaufSeite, kundeWaehlen, ohneAxeVerstoesse, rechnungFestschreiben } from "./einrichtung.ts";
import { editorAbschnittKopf, editorAbschnittOeffnen } from "./editor-abschnitte.ts";
import { abzugEinspielen } from "./abzug.ts";
import { optionList, pickOption } from "./pick-option.ts";
import { bezeichnungFeld } from "./positionen.ts";
import { gehe, mitServerAufrufen, warteAufHydrierung, warteAufSeite } from "./warten.ts";

/**
 * Abschnitt von rechnungen (#1742) mit eigenem Server und eigener Datenbank, parallel zu den anderen Abschnitten:
 * Versand per E-Mail mit Anhängen, Abschlags- und Schlussrechnung, Leistungen und ihre Abrechnung, Verrechnung.
 * Beginnt mit dem Abzug nach der Einrichtung mit drei Kunden und einer festgeschriebenen Rechnung in rechnungen.spec.ts
 * (e2e/abzug.ts).
 */

const DURCHLAUF = "rechnungen-abrechnung" satisfies Durchlauf;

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

/** Die Firma „Mustermann IT · Max Mustermann“ am Ende der Dateinamen (#2535) */
const BETRIEB = "Mustermann-IT-Max-Mustermann";
/** Anhänge des neuesten Versands im Mail-Protokoll, wenn es mehrere sind: je Name ein Eintrag */
const anhaengeImProtokoll = () => page.getByRole("region", { name: "Per E-Mail" }).getByRole("list", { name: "Anhänge:" }).first().getByRole("listitem");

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
  // Fristen-Erinnerung: das leere Pflichtfeld meldet sich am Feld, der Fokus steht dort, keine Blase des Browsers
  const erinnerung = zugang.getByLabel("Erinnerungen an", { exact: true });
  await zugang.getByRole("button", { name: "Speichern" }).click();
  await expect(erinnerung).toBeFocused();
  await expect(erinnerung).toHaveAttribute("aria-invalid", "true");
  await expect(erinnerung).toHaveAccessibleDescription("Erinnerungen an fehlt.");
  await expect(erinnerung).toHaveAttribute("required", "");
  expect(await zugang.evaluate((f: HTMLFormElement) => f.noValidate)).toBe(true);
  await expect(zugang.getByRole("status")).toHaveCount(0);
  // Die Meldung folgt der Eingabe: erst die Form, dann verschwindet sie
  await erinnerung.fill("max");
  await expect(erinnerung).toHaveAccessibleDescription("Erinnerungen an ist ungültig.");
  await erinnerung.fill("max@mustermann.example");
  await expect(erinnerung).not.toHaveAttribute("aria-invalid");
  // Die Tage vor einer Frist sind Kontrollkästchen in einer Gruppe mit Feldnamen, keine Chips (#2112)
  const tage = zugang.getByRole("group", { name: "Tage vorher" });
  await tage.getByRole("checkbox", { name: "3 Tage vorher" }).check();
  await zugang.getByRole("button", { name: "Speichern" }).click();
  await expect(zugang.getByRole("status")).toHaveText("E-Mail-Zugang gespeichert.");
  await expect(zugang.getByLabel("Absendername")).toHaveValue("Max Mustermann IT");
  await page.reload();
  await warteAufHydrierung(page);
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
  await vorlagen.getByRole("button", { name: "Vorlage hinzufügen" }).click();
  // Der Vorschlag ist markiert, Tippen ersetzt ihn
  await expect(vorlagen.getByLabel("Name")).toBeFocused();
  await expect(vorlagen.getByLabel("Name")).toHaveValue("Vorlage 1");
  // „Standard“ heißt schon die Vorgabe: der Fehler steht am Feld
  await vorlagen.getByLabel("Name").fill("Standard");
  await vorlagen.getByRole("button", { name: "Vorlagen speichern" }).click();
  await expect(vorlagen.getByLabel("Name")).toHaveAccessibleDescription(/heißt schon die Vorgabe/);
  await vorlagen.getByLabel("Name").fill("Wartung");
  await vorlagen.getByLabel("Text", { exact: true }).fill("Guten Tag,\n\nanbei {art} {nummer}. Die nächste Wartung ist im Januar.\n\n{absender}\n{firma}");
  await vorlagen.getByRole("button", { name: "Vorlagen speichern" }).click();
  await expect(vorlagen.getByRole("status")).toHaveText("Vorlagen gespeichert.");
  // Mit gewählter weiterer Vorlage: keine axe-Verstöße
  expect(await axeVerstoesse(page)).toEqual([]);
  // Das Speichern des Zugangs lässt die Vorlagen stehen
  await zugang.getByRole("button", { name: "Speichern" }).click();
  await expect(zugang.getByRole("status")).toHaveText("E-Mail-Zugang gespeichert.");
  await page.reload();
  await warteAufHydrierung(page);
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
  await expect(formular.getByText(new RegExp(`Anhang: Rechnung-\\d{4}-\\d{3}-${BETRIEB}\\.pdf`))).toBeVisible();
  // Auswahl der Vorlage: setzt den Text mit eingesetzten Platzhaltern; nach eigenen Änderungen fragt Haben vorher
  const vorlage = formular.getByRole("combobox", { name: "Vorlage", exact: true });
  await expect(vorlage).toHaveText("Standard");
  await pickOption(vorlage, "Wartung");
  await expect(formular.getByLabel("Text", { exact: true })).toHaveValue(/anbei Rechnung \d{4}-\d{3}\. Die nächste Wartung ist im Januar\./);
  await expect(formular.getByLabel("Text", { exact: true })).toHaveValue(/Max Mustermann\nMustermann IT · Max Mustermann$/);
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
  await warteAufHydrierung(page);
  await expect(page.getByRole("region", { name: "Per E-Mail" })).toContainText("Fehlgeschlagen");
});

test("Marken im E-Mail-Versand: Absender, Vorlage und Test-Mail je Markenprofil, das Versandformular nennt den Absender (#245)", async () => {
  await go("/einstellungen?bereich=email");
  const absender = page.getByRole("region", { name: "Absender je Markenprofil" });
  const vorlagen = page.getByRole("form", { name: "E-Mail-Vorlagen" });
  // Mit nur einem Profil bleibt die Seite wie bisher
  await expect(vorlagen).toBeVisible();
  await expect(absender).toHaveCount(0);
  await expect(vorlagen.getByRole("combobox", { name: "Markenprofil" })).toHaveCount(0);

  await go("/einstellungen?bereich=gestaltung");
  const profile = page.getByRole("region", { name: "Markenprofile" });
  await profile.getByRole("button", { name: "Markenprofil hinzufügen" }).click();
  const neu = page.getByRole("form", { name: "Neues Markenprofil" });
  await neu.getByLabel("Name").fill("Studio");
  await neu.getByRole("button", { name: "Markenprofil anlegen" }).click();
  await expect(page.getByText("Markenprofil „Studio“ angelegt.", { exact: false })).toBeVisible();

  // Die Rechnung nutzt das Standardprofil; auch das kann einen eigenen Absender und eigene Vorlagen haben
  await go("/einstellungen?bereich=email");
  await absender.getByRole("button", { name: "Absender von Standard bearbeiten" }).click();
  const formular = absender.getByRole("form", { name: "Absender von „Standard“" });
  // Welche Marke gerade offen ist, steht darüber; die Zeilen warten, bis sie gespeichert oder verworfen ist
  await expect(formular.getByRole("heading", { name: "Absender von „Standard“" })).toBeVisible();
  await expect(absender.getByRole("button", { name: "Absender von Studio bearbeiten" })).toBeDisabled();
  const adresse = formular.getByLabel("Absender", { exact: true });
  await expect(adresse).toHaveAttribute("placeholder", "rechnung@mustermann.example");
  await adresse.fill("hallo");
  await formular.getByRole("button", { name: "Speichern" }).click();
  await expect(adresse).toHaveAccessibleDescription(/Trag eine gültige E-Mail-Adresse ein/);
  await adresse.fill("hallo@studio.example");
  await formular.getByLabel("Absendername").fill("Muster Studio");
  expect(await axeVerstoesse(page)).toEqual([]);
  await formular.getByRole("button", { name: "Speichern" }).click();
  await expect(absender.getByRole("status")).toContainText("Absender von „Standard“ gespeichert. Schick eine Test-Mail");
  await expect(absender.getByRole("button", { name: "Absender von Standard bearbeiten" })).toBeFocused();
  await expect(absender.getByRole("row", { name: /^Standard/ })).toContainText(
    "Muster Studio <hallo@studio.example> · Antworten an buchhaltung@mustermann.example",
  );
  await expect(absender.getByRole("row", { name: /^Studio/ })).toContainText("Wie im E-Mail-Versand: Max Mustermann IT <rechnung@mustermann.example>");
  await absender.getByRole("button", { name: "Test-Mail für Standard senden" }).click();
  await expect(absender.getByRole("alert")).toContainText("Test-Mail für „Standard“ fehlgeschlagen");
  await expect(absender.getByRole("alert")).toContainText("erlaubt dein Anbieter hallo@studio.example für diesen Zugang wahrscheinlich nicht");

  const marke = vorlagen.getByRole("combobox", { name: "Markenprofil" });
  await expect(marke).toHaveText("Alle Marken");
  await pickOption(marke, "Standard (Standard)");
  // Benannte Vorlagen gelten für alle Marken
  await expect(vorlagen.getByRole("combobox", { name: "Vorlage", exact: true })).toHaveCount(0);
  await vorlagen.getByLabel("Betreff", { exact: true }).fill("{marke}: {art} {nummer}");
  await pickOption(marke, "Alle Marken");
  await expect(vorlagen.getByLabel("Betreff", { exact: true })).toHaveValue("");
  await pickOption(marke, "Standard (Standard)");
  await expect(vorlagen.getByLabel("Betreff", { exact: true })).toHaveValue("{marke}: {art} {nummer}");
  await vorlagen.getByRole("button", { name: "Vorlagen speichern" }).click();
  await expect(vorlagen.getByRole("status")).toHaveText("Vorlagen gespeichert.");

  await go((await firstLink(page, "/rechnungen", /^\/rechnungen\/[0-9a-f-]{36}$/))!);
  const bereich = page.getByRole("region", { name: "Per E-Mail" });
  await bereich
    .getByRole("button", { name: /senden$/ })
    .first()
    .click();
  const versand = bereich.getByRole("form", { name: "Rechnung per E-Mail senden" });
  await expect(versand.getByText("Absender: Muster Studio <hallo@studio.example>")).toBeVisible();
  await expect(versand.getByLabel("Betreff", { exact: true })).toHaveValue(/^Mustermann IT.*: Rechnung \d{4}-\d{3}$/);

  // Zurück auf ein Profil ohne eigenen Absender für die übrigen Tests
  await go("/einstellungen?bereich=email");
  await absender.getByRole("button", { name: "Absender von Standard bearbeiten" }).click();
  await adresse.fill("");
  await formular.getByLabel("Absendername").fill("");
  await formular.getByRole("button", { name: "Speichern" }).click();
  await expect(absender.getByRole("status")).toHaveText("Absender von „Standard“ gespeichert.");
  await pickOption(marke, "Standard (Standard)");
  await vorlagen.getByLabel("Betreff", { exact: true }).fill("");
  await vorlagen.getByRole("button", { name: "Vorlagen speichern" }).click();
  await expect(vorlagen.getByRole("status")).toHaveText("Vorlagen gespeichert.");
  await go("/einstellungen?bereich=gestaltung");
  await profile.getByRole("button", { name: "Studio löschen" }).click();
  await bestaetigen(page, "Löschen");
  await expect(page.getByText("Markenprofil „Studio“ gelöscht.")).toBeVisible();
});

test("Empfänger nach Zweck: die Rechnung geht nur an das E-Rechnungs-Postfach (#912)", async () => {
  // Rheinpixel bekommt Buchhaltung und E-Rechnung; die spezifischere Adresse gewinnt
  await go("/kontakte");
  await page.getByRole("link", { name: "Rheinpixel GmbH" }).first().click();
  const kontakt = page.getByRole("form", { name: "Kontakt" });
  await kontakt.getByRole("button", { name: "E-Mail-Adresse hinzufügen" }).click();
  await kontakt.getByLabel("E-Mail-Adresse 1", { exact: true }).fill("buchhaltung@rheinpixel.example");
  await pickOption(kontakt.getByRole("combobox", { name: "Zweck für E-Mail-Adresse 1" }), "Buchhaltung");
  await kontakt.getByRole("button", { name: "E-Mail-Adresse hinzufügen" }).click();
  await kontakt.getByLabel("E-Mail-Adresse 2", { exact: true }).fill("e-rechnung@rheinpixel.example");
  await pickOption(kontakt.getByRole("combobox", { name: "Zweck für E-Mail-Adresse 2" }), "E-Rechnung");
  await kontakt.getByRole("button", { name: "Speichern" }).click();
  await expect(kontakt.getByText("Gespeichert. Die vorige Fassung bleibt als Version erhalten.")).toBeVisible();

  // Rechnung an den Kunden: der Dialog schlägt nur das E-Rechnungs-Postfach vor und nennt die Quelle
  await rechnungFestschreiben(page, { customer: "Rheinpixel GmbH · Köln", date: day(-1), lines: [["Beratung Kontaktwege", "1", "100,00"]], gross: "119,00" });
  const bereich = page.getByRole("region", { name: "Per E-Mail" });
  await bereich.getByRole("button", { name: "Rechnung senden" }).click();
  const formular = bereich.getByRole("form", { name: "Rechnung per E-Mail senden" });
  await expect(formular.getByLabel("An", { exact: true })).toHaveValue("e-rechnung@rheinpixel.example");
  await expect(formular.getByText("Empfänger aus dem Kontakt (E-Rechnung).")).toBeVisible();
});

/** Kleinste Datei, die Haben am Inhalt als PDF erkennt */
const attachmentPdf = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`);

test("Anhänge an der Rechnung: PDF hochladen, entfernen, festschreiben und beim Versand auswählen", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page, "Alpenblick Media AG · München");
  await bezeichnungFeld(page, 1).fill("Beratung mit Stundennachweis");
  await page.getByLabel("Menge Position 1").fill("8");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("120,00");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);

  const anhaenge = await editorAbschnittOeffnen(page, "Anhänge");
  const auswahl = page.getByLabel("PDF-Anhänge auswählen");
  await auswahl.setInputFiles([
    { name: "stundenzettel.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Stundenzettel") },
    { name: "abnahme.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Abnahme") },
  ]);
  await expect(anhaenge.getByText("stundenzettel.pdf: angehängt.")).toBeVisible();
  await expect(anhaenge.getByRole("link", { name: "abnahme.pdf (öffnet in neuem Tab)", exact: true })).toBeVisible();
  // Nur PDF, am Inhalt erkannt: ein Bild mit der Endung .pdf wird abgelehnt
  await auswahl.setInputFiles([{ name: "foto.pdf", mimeType: "application/pdf", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }]);
  await expect(anhaenge.getByText("foto.pdf: Als Anhang sind nur PDF-Dateien erlaubt.")).toBeVisible();
  // Die Datei ist danach aus Haben weg, und der Knopf steht am Handy eng neben „Herunterladen“: erst nachfragen
  await anhaenge.getByRole("button", { name: "abnahme.pdf entfernen" }).click();
  const anhangRueckfrage = page.getByRole("dialog", { name: "abnahme.pdf entfernen?" });
  await expect(anhangRueckfrage).toContainText("aus Haben gelöscht");
  await anhangRueckfrage.getByRole("button", { name: "Abbrechen", exact: true }).click();
  await expect(anhaenge.getByRole("link", { name: "abnahme.pdf (öffnet in neuem Tab)", exact: true })).toBeVisible();
  await anhaenge.getByRole("button", { name: "abnahme.pdf entfernen" }).click();
  await bestaetigen(page, "Entfernen");
  await expect(anhaenge.getByText("abnahme.pdf: entfernt.")).toBeVisible();
  await expect(anhaenge.getByRole("link", { name: "abnahme.pdf (öffnet in neuem Tab)", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
  const number = (await page.getByRole("heading", { level: 1 }).textContent())!.replace("Rechnung ", "").trim();
  await expect(anhaenge).toContainText("Mit der Rechnung festgeschrieben.");
  await expect(anhaenge.getByRole("button", { name: /entfernen/ })).toHaveCount(0);
  const download = await page.request.get((await anhaenge.getByRole("link", { name: "stundenzettel.pdf herunterladen" }).getAttribute("href"))!);
  expect(download.headers()["content-type"]).toBe("application/pdf");
  expect((await download.body()).toString()).toContain("Stundenzettel");
  const rechnungDatei = page.waitForEvent("download");
  await page.getByRole("link", { name: "PDF herunterladen", exact: true }).click();
  expect((await rechnungDatei).suggestedFilename()).toBe(`Rechnung-${number}-${BETRIEB}.pdf`);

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
  await warteAufHydrierung(page);
  await expect(anhaengeImProtokoll()).toHaveText([`Rechnung-${number}-${BETRIEB}.pdf`, "stundenzettel.pdf"]);

  // Abgewählt geht nur die Rechnung mit
  // Kein Versand ging durch, der Knopf heißt also weiter „Rechnung senden“
  await page.getByRole("region", { name: "Per E-Mail" }).getByRole("button", { name: "Rechnung senden" }).click();
  const zweites = page.getByRole("form", { name: "Rechnung per E-Mail senden" });
  await zweites.getByRole("checkbox", { name: "stundenzettel.pdf" }).uncheck();
  await zweites.getByLabel("An", { exact: true }).fill("buchhaltung@alpenblick.example");
  await zweites.getByRole("button", { name: "Jetzt senden" }).click();
  await expect(zweites.getByRole("alert")).toContainText("Nicht gesendet");
  await page.reload();
  await warteAufHydrierung(page);
  await expect(page.getByRole("region", { name: "Per E-Mail" })).toContainText(`Anhang: Rechnung-${number}-${BETRIEB}.pdf`);

  // Nachreichen direkt in der Karte „Anhänge“: dauerhaft gespeichert, kein Entfernen-Knopf
  await anhaenge.locator('input[type="file"]').setInputFiles([{ name: "nachtrag.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Nachtrag") }]);
  await expect(anhaenge.getByText("nachtrag.pdf: angehängt.")).toBeVisible();
  await expect(anhaenge.getByRole("link", { name: "nachtrag.pdf (öffnet in neuem Tab)", exact: true })).toBeVisible();
  await expect(anhaenge.getByRole("button", { name: /entfernen/ })).toHaveCount(0);

  // Nachreichen im Dialog „Per E-Mail“: versehentliche Datei vor dem Senden wieder entfernen, andere mit versenden
  await page.getByRole("region", { name: "Per E-Mail" }).getByRole("button", { name: "Rechnung senden" }).click();
  const drittes = page.getByRole("form", { name: "Rechnung per E-Mail senden" });
  await drittes.locator('input[type="file"]').setInputFiles([
    { name: "versehen.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Versehen") },
    { name: "abnahme-neu.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Abnahme neu") },
  ]);
  await expect(drittes.getByText("versehen.pdf")).toBeVisible();
  await expect(drittes.getByText("abnahme-neu.pdf")).toBeVisible();
  await drittes.getByRole("button", { name: "versehen.pdf vor dem Senden entfernen" }).click();
  await expect(drittes.getByText("versehen.pdf")).toHaveCount(0);
  await drittes.getByLabel("An", { exact: true }).fill("buchhaltung@alpenblick.example");
  await drittes.getByRole("button", { name: "Jetzt senden" }).click();
  await expect(drittes.getByRole("alert")).toContainText("Nicht gesendet");
  // Nach dem fehlgeschlagenen Versand ist abnahme-neu.pdf bereits gespeichert (Checkbox, kein Entfernen) und pendingFiles leer
  await expect(drittes.getByRole("checkbox", { name: "abnahme-neu.pdf" })).toBeChecked();
  await expect(drittes.getByRole("button", { name: /vor dem Senden entfernen/ })).toHaveCount(0);
  await expect(anhaenge.getByRole("link", { name: "abnahme-neu.pdf (öffnet in neuem Tab)", exact: true })).toBeVisible();
  await expect(anhaenge.getByRole("button", { name: /entfernen/ })).toHaveCount(0);
  await expect(anhaengeImProtokoll()).toHaveText([`Rechnung-${number}-${BETRIEB}.pdf`, "stundenzettel.pdf", "nachtrag.pdf", "abnahme-neu.pdf"]);
});

test("Anhänge in die E-Rechnung: im Entwurf einschalten, beim Festschreiben stehen sie im XML (#1279)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page, "Alpenblick Media AG · München");
  await bezeichnungFeld(page, 1).fill("Prüfung der Anlage");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("500");
  // Steht mit dem E-Rechnungsformat unter „Rechnungsart, E-Rechnung und Sprache“ (#2457, #355)
  const dokument = await editorAbschnittOeffnen(page, "Rechnungsart, E-Rechnung und Sprache");
  const schalter = dokument.getByRole("checkbox", { name: "Anhänge in die E-Rechnung" });
  await expect(schalter).not.toBeChecked();
  await expect(schalter).toHaveAccessibleDescription(/höchstens 10 MB/);
  await schalter.check();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  // Eingeschaltet steht es zugeklappt in der Überschrift
  await expect(editorAbschnittKopf(page, "Rechnungsart, E-Rechnung und Sprache")).toContainText("Rechnung, ZUGFeRD, Anhänge in der E-Rechnung, Deutsch");
  await expect(
    (await editorAbschnittOeffnen(page, "Rechnungsart, E-Rechnung und Sprache")).getByRole("checkbox", { name: "Anhänge in die E-Rechnung" }),
  ).toBeChecked();

  const anhaenge = await editorAbschnittOeffnen(page, "Anhänge");
  await page
    .getByLabel("PDF-Anhänge auswählen")
    .setInputFiles([{ name: "pruefbericht.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Prüfbericht") }]);
  await expect(anhaenge.getByText("pruefbericht.pdf: angehängt.")).toBeVisible();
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
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/angebote\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);

  const anhaenge = await editorAbschnittOeffnen(page, "Anhänge");
  const auswahl = page.getByLabel("PDF-Anhänge auswählen");
  await auswahl.setInputFiles([
    { name: "AGB.pdf", mimeType: "application/pdf", buffer: attachmentPdf("AGB") },
    { name: "intern.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Intern") },
  ]);
  await expect(anhaenge.getByText("AGB.pdf: angehängt.")).toBeVisible();
  await expect(anhaenge.getByRole("link", { name: "intern.pdf (öffnet in neuem Tab)", exact: true })).toBeVisible();
  // Dieselbe Datei ein zweites Mal hängt nicht doppelt
  await auswahl.setInputFiles([{ name: "AGB-Kopie.pdf", mimeType: "application/pdf", buffer: attachmentPdf("AGB") }]);
  await expect(anhaenge.getByText("AGB-Kopie.pdf: hängt schon an diesem Angebot.")).toBeVisible();
  await anhaenge.getByRole("button", { name: "intern.pdf entfernen" }).click();
  await bestaetigen(page, "Entfernen");
  await expect(anhaenge.getByText("intern.pdf: entfernt.")).toBeVisible();
  await expect(anhaenge.getByRole("link", { name: "intern.pdf (öffnet in neuem Tab)", exact: true })).toHaveCount(0);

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
  await warteAufHydrierung(page);
  await expect(anhaengeImProtokoll()).toHaveText([`Angebot-${number}-${BETRIEB}.pdf`, "AGB.pdf"]);

  // Kopieren legt einen Entwurf mit denselben Anhängen an, die sich dort wieder ändern lassen
  const original = page.url();
  await page.getByRole("button", { name: "Kopieren" }).click();
  await page.waitForURL((url) => /angebote\/[0-9a-f-]{36}$/.test(url.pathname) && url.href !== original);
  await warteAufSeite(page);
  await expect((await editorAbschnittOeffnen(page, "Anhänge")).getByRole("button", { name: "AGB.pdf entfernen" })).toBeVisible();
});

test("Standardanhänge: AGB in den Einstellungen, jedes neue Angebot hat sie, im Entwurf abwählbar (#415)", async () => {
  await go("/einstellungen?bereich=rechnungen");
  const standard = page.getByRole("region", { name: "Standardanhänge für Angebote" });
  await standard.getByLabel("PDF-Anhänge auswählen").setInputFiles([
    { name: "AGB.pdf", mimeType: "application/pdf", buffer: attachmentPdf("AGB Stand 2026") },
    { name: "Widerrufsbelehrung.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Widerruf") },
  ]);
  await expect(standard.getByText("AGB.pdf: angehängt.")).toBeVisible();
  await expect(standard.getByRole("link", { name: "Widerrufsbelehrung.pdf (öffnet in neuem Tab)", exact: true })).toBeVisible();

  await go("/angebote/neu");
  await kundeWaehlen(page, "Alpenblick Media AG · München");
  await bezeichnungFeld(page, 1).fill("Konzeption Website");
  await page.getByLabel("Menge Position 1").fill("10");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("120,00");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/angebote\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  const anhaenge = await editorAbschnittOeffnen(page, "Anhänge");
  await expect(anhaenge.getByRole("link", { name: "AGB.pdf (öffnet in neuem Tab)", exact: true })).toBeVisible();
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
  await editorAbschnittOeffnen(page, "Rechnungsart, E-Rechnung und Sprache");
  await pickOption(page.getByRole("combobox", { name: /^Rechnungsart/ }), "Abschlagsrechnung");
  await expect(page.getByRole("heading", { name: /^Abschlagsrechnung \d{4}-\d{3}$/, level: 1 })).toBeVisible();
  await kundeWaehlen(page, "Rheinpixel GmbH · Köln");
  await bezeichnungFeld(page, 1).fill("1. Abschlag Relaunch Website");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("2000");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
  const number = (await page.getByRole("heading", { level: 1 }).textContent())!.replace("Abschlagsrechnung ", "").trim();
  // Lieferschein aus der Rechnung (#390): Entwurf mit ihren Positionen ohne Preise, festgeschrieben mit eigener Nummer
  const rechnungUrl = page.url();
  // Die Karte „Lieferscheine“ an der Rechnung (#2995): noch keiner, der Knopf steht in ihr statt im Kopf
  const lieferscheine = page.getByRole("region", { name: "Lieferscheine" });
  await expect(lieferscheine).toContainText("Noch kein Lieferschein. Ein neuer übernimmt die Positionen der Rechnung ohne Preise.");
  await expect(page.locator(".page-head").getByRole("button", { name: "Lieferschein anlegen" })).toHaveCount(0);
  await lieferscheine.getByRole("button", { name: "Lieferschein anlegen" }).click();
  await page.waitForURL(/lieferscheine\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1, name: "Lieferscheinentwurf" })).toBeVisible();
  await expect(page.getByRole("link", { name: `Rechnung ${number}` })).toBeVisible();
  const ausRechnung = page.getByRole("form", { name: "Lieferscheinentwurf" });
  await expect(ausRechnung.getByRole("combobox", { name: "Bezeichnung Position 1" })).toHaveValue("1. Abschlag Relaunch Website");
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByRole("heading", { level: 1, name: /^Lieferschein LS-\d{4}-\d{3}$/ })).toBeVisible({ timeout: 30_000 });
  const lieferschein = (await page.getByRole("heading", { level: 1 }).textContent())!.replace("Lieferschein ", "").trim();
  await go("/lieferscheine");
  // Die Spalte Bezug nennt die Rechnung
  await expect(page.getByRole("region", { name: "Liste der Lieferscheine" }).getByRole("link").filter({ hasText: number })).toHaveText(
    /^LS-\d{4}-\d{3}Rheinpixel GmbH/,
  );
  await go(new URL(rechnungUrl).pathname);
  // Zurück an der Rechnung steht er in ihrer Karte, mit Link
  await expect(lieferscheine.getByRole("link", { name: `Lieferschein ${lieferschein}` })).toBeVisible();
  await expect(lieferscheine).toContainText("Festgeschrieben");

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

test("Lieferschein anhängen: festgeschriebenen Lieferschein des Kunden wählen, Nummer als Lieferscheinnummer, PDF im XML", async () => {
  // Rheinpixel hat aus dem Test davor einen festgeschriebenen Lieferschein zur Abschlagsrechnung
  // Erst für einen anderen Kunden gespeichert: Nach dem Wechsel zu Rheinpixel prüft der Server noch gegen den alten
  await go("/rechnungen/neu");
  await kundeWaehlen(page, "Alpenblick Media AG · München");
  await bezeichnungFeld(page, 1).fill("Restlieferung Relaunch");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("300");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  await kundeWaehlen(page, "Rheinpixel GmbH · Köln");

  const dialog = page.getByRole("dialog", { name: "Lieferschein anhängen" });
  await (await editorAbschnittOeffnen(page, "Anhänge")).getByRole("button", { name: "Lieferschein anhängen" }).click();
  await expect(dialog.getByText("Du hast den Kunden gewechselt. Speichere den Entwurf, dann zeigt Haben die Lieferscheine des neuen Kunden.")).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Lieferschein" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await warteAufSeite(page);

  // Nach dem Speichern baut die Seite den Editor neu auf und klappt die Abschnitte dabei zu; bis dahin erneut öffnen
  const anhaenge = page.getByRole("region", { name: "Anhänge", exact: true });
  await expect(async () => {
    await editorAbschnittOeffnen(page, "Anhänge");
    await anhaenge.getByRole("button", { name: "Lieferschein anhängen" }).click({ timeout: 2_000 });
  }).toPass();
  const auswahl = dialog.getByRole("combobox", { name: "Lieferschein" });
  await auswahl.click();
  const treffer = (await optionList(auswahl)).getByRole("option", { name: /^LS-\d{4}-\d{3}/ });
  await expect(treffer).toHaveCount(1);
  await expect(treffer).toHaveAccessibleDescription(/^Lieferdatum \d{2}\.\d{2}\.\d{4} · zu \d{4}-\d{3}$/);
  const nummer = (await treffer.textContent())!.match(/LS-\d{4}-\d{3}/)![0];
  await treffer.click();
  await expect(dialog).toHaveCount(0);
  await expect(anhaenge.getByText(`Lieferschein-${nummer}.pdf: angehängt.`)).toBeVisible();
  await expect(anhaenge.getByRole("link", { name: `Lieferschein-${nummer}.pdf (öffnet in neuem Tab)` })).toBeVisible();

  // Das leere Feld Lieferscheinnummer übernimmt die Nummer; gespeichert wird sie mit dem Entwurf
  const bezug = await editorAbschnittOeffnen(page, "Bestellung und Lieferung");
  await expect(bezug.getByLabel("Lieferscheinnummer (optional)")).toHaveValue(nummer);
  await (await editorAbschnittOeffnen(page, "Rechnungsart, E-Rechnung und Sprache")).getByRole("checkbox", { name: "Anhänge in die E-Rechnung" }).check();
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
  const id = new URL(page.url()).pathname.split("/").at(-1);
  const xml = (await (await page.request.get(`/api/rechnung/${id}/xml`)).body()).toString();
  expect(xml).toMatch(new RegExp(`<ram:DespatchAdviceReferencedDocument>\\s*<ram:IssuerAssignedID>${nummer}</ram:IssuerAssignedID>`));
  expect(xml).toContain(`filename="Lieferschein-${nummer}.pdf"`);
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
  await expect(aendern.getByLabel("Dauer", { exact: true })).toHaveAccessibleDescription(/Die Dauer ist nicht lesbar/);
  await aendern.getByLabel("Dauer", { exact: true }).fill("2");
  await aendern.getByLabel(/Abrechenbare Dauer/).fill("");
  await aendern.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Eintrag gespeichert.")).toBeVisible();
  await expect(liste).toContainText("2:00 Std.");
  await expect(liste).toContainText("190,00");

  const filter = page.getByRole("search", { name: "Zeiteinträge filtern" });
  await expect(filter.getByLabel("Kunde").getByRole("option", { name: "Nordwerk Software GmbH" })).toHaveCount(0);
  const stand = filter.getByRole("group", { name: "Stand" });
  const alle = stand.getByRole("link", { name: "Alle", exact: true });
  await expect(alle).toHaveAttribute("aria-current", "page");
  const jetzt = Date.now();
  await page.clock.install({ time: jetzt });
  await page.clock.pauseAt(jetzt + 1000);
  await filter.getByLabel("Projekt").fill("Shop");
  await expect(alle).toHaveAttribute("aria-current", "page");
  await expect(alle).toHaveClass(/\bactive\b/);
  const abgerechnet = stand.getByRole("link", { name: "Abgerechnet", exact: true });
  const neuerTab = page.context().waitForEvent("page");
  await abgerechnet.click({ modifiers: ["ControlOrMeta"] });
  const ziel = await neuerTab;
  await page.clock.runFor(350);
  await expect(ziel).toHaveURL(
    (url) => url.pathname === "/leistungen" && url.searchParams.get("projekt") === "Shop" && url.searchParams.get("stand") === "abgerechnet",
  );
  await expect(page).toHaveURL((url) => url.searchParams.get("projekt") === "Shop" && !url.searchParams.has("stand"));
  await ziel.close();
  await expect(filter.getByRole("status")).toHaveText("1 Zeiteintrag");
  await expect(liste).toContainText("Konzept Datenmodell");
  await filter.getByLabel("Tätigkeit").fill("Konzept");
  await abgerechnet.click();
  await page.clock.runFor(350);
  await page.clock.resume();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("projekt") === "Shop" && url.searchParams.get("taetigkeit") === "Konzept" && url.searchParams.get("stand") === "abgerechnet",
  );
  await expect(abgerechnet).toHaveAttribute("aria-current", "page");
  await expect(stand.locator("[aria-current]")).toHaveCount(1);
  await expect(filter.getByRole("status")).toHaveText("0 von 1 Zeiteintrag");
  await expect(liste).toContainText("Keine Einträge für diesen Filter.");
  await liste.getByRole("link", { name: "Filter zurücksetzen" }).click();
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

test("Leistungen mit Von und Bis: anlegen, Meldung über Mitternacht, ändern, zurück auf Dauer (#2572)", async () => {
  await go("/leistungen");
  await page.locator(".page-head").getByRole("button", { name: "Neuer Eintrag" }).click();
  const neu = page.getByRole("form", { name: "Neuer Eintrag" });
  await neu.getByLabel("Kunde").selectOption({ label: "Rheinpixel GmbH" });
  await neu.getByRole("radio", { name: "Von/Bis" }).check();
  await expect(neu.getByLabel("Dauer", { exact: true })).toHaveCount(0);
  await neu.getByLabel("Von", { exact: true }).fill("22:00");
  await neu.getByLabel("Bis", { exact: true }).fill("1:00");
  await neu.getByRole("button", { name: "Anlegen" }).click();
  const bisFeld = neu.getByLabel("Bis", { exact: true });
  await expect(bisFeld).toHaveAccessibleDescription(/zwei Einträge/);
  await expect(bisFeld).toBeFocused();
  await neu.getByLabel("Von", { exact: true }).fill("9:00");
  await neu.getByLabel("Bis", { exact: true }).fill("10:30");
  await expect(neu).toContainText("Dauer: 1:30 Std.");
  await neu.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByText("Eintrag angelegt.")).toBeVisible();

  const liste = page.getByRole("region", { name: "Leistungsliste" });
  await expect(liste).toContainText("9:00–10:30");
  await expect(liste).toContainText("1:30 Std.");
  await ohneAxeVerstoesse(page, ["/leistungen"]);
  await page.setViewportSize({ width: 1440, height: 900 });

  await liste.getByRole("button", { name: /bearbeiten/ }).click();
  const aendern = page.getByRole("form", { name: "Eintrag ändern" });
  await expect(aendern.getByLabel("Von", { exact: true })).toHaveValue("9:00");
  await aendern.getByLabel("Bis", { exact: true }).fill("11:00");
  await aendern.getByRole("button", { name: "Speichern" }).click();
  await expect(liste).toContainText("9:00–11:00");
  await expect(liste.getByRole("button", { name: /9:00–11:00 bearbeiten/ })).toBeVisible();

  await liste.getByRole("button", { name: /bearbeiten/ }).click();
  await aendern.getByRole("radio", { name: "Nur Dauer" }).check();
  // Die Dauer folgt Von und Bis, nicht dem zuletzt gespeicherten Stand
  await expect(aendern.getByLabel("Dauer", { exact: true })).toHaveValue("2:00");
  await aendern.getByRole("button", { name: "Speichern" }).click();
  await expect(liste).toContainText("2:00 Std.");
  await expect(liste).not.toContainText("9:00–11:00");

  // Aufräumen: Die folgenden Tests beginnen ohne Einträge
  await liste.getByRole("button", { name: /löschen/ }).click();
  await page.getByRole("dialog", { name: "Eintrag löschen?" }).getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByText("Eintrag gelöscht.")).toBeVisible();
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
  const filter = page.getByRole("search", { name: "Zeiteinträge filtern" });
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
  await expect(filter.getByRole("button", { name: "Offen" })).toHaveAttribute("aria-pressed", "true");
  await expect(filter.getByRole("button", { name: "Abgerechnet" })).toBeDisabled();
  // „Filter zurücksetzen“ im neuen Tab lässt die laufende Abrechnung im ursprünglichen Tab offen.
  await filter.getByLabel("Tätigkeit").fill("Kein solcher Eintrag");
  await expect(filter.getByRole("status")).toHaveText("0 von 4 Zeiteinträgen");
  const ruecksetzen = liste.getByRole("link", { name: "Filter zurücksetzen" });
  const neuerTab = page.context().waitForEvent("page");
  await ruecksetzen.click({ modifiers: ["ControlOrMeta"] });
  const ziel = await neuerTab;
  await expect(ziel).toHaveURL(/\/leistungen$/);
  await ziel.close();
  await expect(abrechnen).toBeVisible();
  await expect(filter.getByLabel("Tätigkeit")).toHaveValue("Kein solcher Eintrag");
  await ruecksetzen.click();
  await expect(abrechnen).toHaveCount(0);
  await expect(filter.getByRole("status")).toHaveText("4 Zeiteinträge");
  await page.getByRole("button", { name: "Abrechnen", exact: true }).click();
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
  await filter.getByRole("link", { name: "Abgerechnet" }).click();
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
  await expect(anhaenge.getByRole("link", { name: `${datei} (öffnet in neuem Tab)`, exact: true })).toBeVisible();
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
  await mitServerAufrufen(page, () => page.getByRole("button", { name: "Speichern", exact: true }).click());
  // Das Neuladen setzt den Editor mit den gespeicherten Werten neu auf; erst danach die Rückfrage öffnen.
  await expect(page.getByText("Entwurf gespeichert.", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Einzelpreis netto Position 1")).toHaveValue("-20,00");
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });

  // Bar kassiert bei offener Korrektur: Die Kasse bucht den Rest nicht als Skonto aus, ihr Hinweis schickt zuerst zur Verrechnung
  await go(`/kasse?rechnung=${new URL(rechnungUrl).pathname.split("/").pop()}`);
  const bar = page.getByRole("form", { name: "Kassenbuchung eintragen" });
  await expect(bar.getByLabel("Betrag (€)")).toHaveValue("119,00");
  await bar.getByLabel("Betrag (€)").fill("90,00");
  const hinweis = "Verrechne sie zuerst an der Rechnung und trage danach hier die Bareinnahme ein.";
  await expect(bar).toContainText(hinweis);
  await expect(bar.getByRole("checkbox", { name: /als Skonto ausbuchen/ })).toHaveCount(0);

  // Zurück auf die Rechnung: der Rest steht bei 119,00 EUR, die Verrechnung fehlt noch
  await gehe(page, rechnungUrl);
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

  // Verrechnet: In der Kasse ist das Häkchen für Skonto wieder da, der Hinweis ist weg
  await go(`/kasse?rechnung=${new URL(rechnungUrl).pathname.split("/").pop()}`);
  await expect(bar.getByLabel("Betrag (€)")).toHaveValue("95,20");
  await bar.getByLabel("Betrag (€)").fill("90,00");
  await expect(bar.getByRole("checkbox", { name: /Rest von\s*5,20\s*€ als Skonto ausbuchen/ })).toBeVisible();
  await expect(bar).not.toContainText(hinweis);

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
  await gehe(page, rechnungUrl);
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
  await editorAbschnittOeffnen(page, "Zahlung");
  const zahlungsart = page.getByLabel("Zahlungsart", { exact: true });
  await pickOption(zahlungsart, "Bereits bezahlt");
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
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(editorAbschnittKopf(page, "Zahlung")).toContainText("Bereits bezahlt");
  await expect(zahlungsart).toHaveText("Bereits bezahlt");
  await expect(page.getByLabel("Bezahlt über")).toHaveValue("eBay");
  await expect(page.getByLabel("Bezahlt am")).toHaveValue(paidOn.split("-").reverse().join("."));
  await page.getByRole("button", { name: "Festschreiben", exact: true }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByRole("region", { name: "Angaben" }).getByText("eBay")).toBeVisible();
  await expect(page.getByRole("region", { name: "Angaben" }).getByText("Fällig", { exact: true })).toHaveCount(0);
});

test("Seiten mit den Daten dieses Abschnitts ohne axe-Verstöße", async () => {
  await ohneAxeVerstoesse(page, ["/angebote", "/einstellungen?bereich=email", "/rechnungen"]);
});

test("Keine Fehler im Browser", async () => {
  expect(pageErrors).toEqual([]);
});

test("Leistungen: Eine alte Meldung des Formulars bleibt nicht neben der Meldung am Feld stehen (#2572)", async () => {
  await go("/leistungen");
  await page.locator(".page-head").getByRole("button", { name: "Neuer Eintrag" }).click();
  const neu = page.getByRole("form", { name: "Neuer Eintrag" });
  await neu.getByLabel("Kunde").selectOption({ label: "Rheinpixel GmbH" });
  await neu.getByLabel("Dauer", { exact: true }).fill("1:30");
  await neu.getByLabel(/Stundensatz/).fill("abc");
  await neu.getByRole("button", { name: "Anlegen" }).click();
  await expect(neu.getByRole("alert")).toBeVisible();
  await neu.getByLabel(/Stundensatz/).fill("");
  await neu.getByRole("radio", { name: "Von/Bis" }).check();
  await neu.getByLabel("Von", { exact: true }).fill("22:00");
  await neu.getByLabel("Bis", { exact: true }).fill("1:00");
  await neu.getByRole("button", { name: "Anlegen" }).click();
  await expect(neu.getByLabel("Bis", { exact: true })).toHaveAccessibleDescription(/zwei Einträge/);
  await expect(neu.getByRole("alert")).toHaveCount(0);
});
