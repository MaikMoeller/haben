import { expect, type Page, test } from "@playwright/test";
import { abzugEinspielen } from "./abzug.ts";
import { day, firstLink } from "./daten.ts";
import type { Durchlauf } from "./durchlaeufe.ts";
import { editorAbschnittKopf, editorAbschnittOeffnen, editorAbschnittOffen } from "./editor-abschnitte.ts";
import { axeVerstoesse, bestaetigen, durchlaufSeite, kundeWaehlen, ohneAxeVerstoesse, rechnungFestschreiben } from "./einrichtung.ts";
import { sitzungAuffrischen } from "./frische-sitzung.ts";
import { optionList, pickOption } from "./pick-option.ts";
import { bezeichnungFeld } from "./positionen.ts";
import { gehe, warteAufHydrierung, warteAufSeite } from "./warten.ts";

/**
 * Abschnitt von rechnungen (#1742) mit eigenem Server und eigener Datenbank, parallel zu den anderen Abschnitten:
 * Versand per E-Mail mit Signatur, Marken und Anhängen. Später senden, Angebot nachfassen, Standardanhänge,
 * wiederkehrende Rechnung mit Anhängen, „Bereits bezahlt“, Ratenzahlung und vorbereitete Zahlungserinnerung prüft
 * rechnungen-mahnung.spec.ts, Abschlags- und Schlussrechnung, Lieferscheine und Verrechnung rechnungen-lieferscheine.spec.ts,
 * Zeiteinträge und ihre Abrechnung rechnungen-positionen.spec.ts.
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
/** Anhänge des neuesten Versands im Mail-Protokoll der Rechnung, des Angebots oder der Übersicht, wenn es mehrere sind: je Name ein Eintrag */
const anhaengeImProtokoll = () =>
  page
    .getByRole("region", { name: /^(Versand|Per E-Mail)$/ })
    .getByRole("list", { name: "Anhänge:" })
    .first()
    .getByRole("listitem");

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
  await sitzungAuffrischen(DURCHLAUF);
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
  const bereich = page.getByRole("region", { name: "Versand" });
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
  // Jeder Versuch steht gleich im Protokoll, das Getippte bleibt im Formular darunter stehen
  const fehlversuche = bereich.getByText("Fehlgeschlagen", { exact: true });
  const vorher = await fehlversuche.count();
  for (const versuch of [1, 2]) {
    await formular.getByRole("button", { name: "Jetzt senden" }).click();
    await expect(fehlversuche).toHaveCount(vorher + versuch);
    await expect(formular.getByRole("alert")).toContainText("Nicht gesendet");
    await expect(formular.getByLabel("Betreff", { exact: true })).toHaveValue("Wartung Januar");
  }
});

test("Offene Rechnungen am Kunden: Entwurf aus der Vorlage, Rechnungen einzeln mitsenden, Versand im Protokoll (#4060)", async () => {
  await go((await firstLink(page, "/rechnungen", /^\/rechnungen\/[0-9a-f-]{36}$/))!);
  const kunde = (await page.getByRole("region", { name: "Angaben" }).locator("dd").first().textContent())!;
  await go("/kontakte");
  await page.getByRole("link", { name: kunde }).first().click();
  await page.getByRole("link", { name: "Offene Rechnungen senden" }).click();
  const formular = page.getByRole("form", { name: "Offene Rechnungen per E-Mail senden" });
  await expect(formular.getByLabel("Betreff", { exact: true })).toHaveValue(/^Übersicht offener Rechnungen von Mustermann IT/);
  await expect(formular.getByLabel("Text", { exact: true })).toHaveValue(/Offen sind insgesamt [\d.]+,\d{2}\u00a0€\./);
  // Die Rechnungen hat der Kunde schon: ab Werk geht nur die Übersicht mit
  const rechnungen = formular.getByRole("group", { name: "Rechnungen mitsenden" });
  await expect(rechnungen.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await rechnungen.getByRole("checkbox").first().check();
  expect(await axeVerstoesse(page)).toEqual([]);
  await formular.getByLabel("An", { exact: true }).fill("buchhaltung@nordwerk.example");
  await formular.getByRole("button", { name: "Jetzt senden" }).click();
  await expect(formular.getByRole("alert")).toContainText("Nicht gesendet");
  // Der Versuch steht gleich im Protokoll darüber, das Getippte bleibt trotzdem stehen
  await expect(page.getByRole("region", { name: "Per E-Mail" })).toContainText("Übersicht an buchhaltung@nordwerk.example");
  await expect(formular.getByLabel("An", { exact: true })).toHaveValue("buchhaltung@nordwerk.example");
  await expect(formular.getByRole("alert")).toContainText("Nicht gesendet");
  await page.reload();
  await warteAufHydrierung(page);
  await expect(page.getByRole("region", { name: "Per E-Mail" })).toContainText("Übersicht an buchhaltung@nordwerk.example");
  await expect(anhaengeImProtokoll()).toHaveText([
    new RegExp(`^Offene-Rechnungen-[\\d-]+-${BETRIEB}\\.pdf$`),
    new RegExp(`^Rechnung-\\d{4}-\\d{3}-${BETRIEB}\\.pdf$`),
  ]);
});

test("Signatur unter Kundenmails: einmal hinterlegt, Logo ab Werk aus, das Versandformular zeigt sie vor dem Senden (#4021)", async () => {
  await go("/einstellungen?bereich=email");
  const karte = page.getByRole("form", { name: "Signatur" });
  const text = karte.getByLabel("Text", { exact: true });
  const logo = karte.getByRole("checkbox", { name: "Logo in der Signatur zeigen" });
  await expect(text).toHaveValue("");
  await expect(logo).not.toBeChecked();
  await expect(logo).toHaveAccessibleDescription(/liegt noch kein Logo/);
  await text.fill("Max Mustermann\nwww.mustermann.example");
  const logoUnten = karte.getByRole("checkbox", { name: "Logo unter dem Signaturtext anzeigen" });
  await expect(logoUnten).toHaveCount(0);
  await logo.check();
  await expect(logoUnten).not.toBeChecked();
  await logoUnten.check();
  await karte.getByRole("button", { name: "Signatur speichern" }).click();
  await expect(karte.getByRole("status")).toContainText("Signatur gespeichert.");
  expect(await axeVerstoesse(page)).toEqual([]);
  await page.reload();
  await warteAufHydrierung(page);
  await expect(text).toHaveValue("Max Mustermann\nwww.mustermann.example");
  await expect(logo).toBeChecked();
  await expect(logoUnten).toBeChecked();

  await go((await firstLink(page, "/rechnungen", /^\/rechnungen\/[0-9a-f-]{36}$/))!);
  const bereich = page.getByRole("region", { name: "Versand" });
  await bereich
    .getByRole("button", { name: /senden$/ })
    .first()
    .click();
  const versand = bereich.getByRole("form", { name: "Rechnung per E-Mail senden" });
  // Ohne Logo in der Beleggestaltung verspricht das Formular keins; im Text zum Bearbeiten steht die Signatur nicht
  await expect(versand.getByText("Darunter hängt Haben die Signatur an:")).toBeVisible();
  await expect(versand.getByText("www.mustermann.example")).toBeVisible();
  await expect(versand.getByLabel("Text", { exact: true })).not.toHaveValue(/www\.mustermann\.example/);

  // Zurück für die übrigen Tests
  await go("/einstellungen?bereich=email");
  await text.fill("");
  await logoUnten.uncheck();
  await logo.uncheck();
  await karte.getByRole("button", { name: "Signatur speichern" }).click();
  await expect(karte.getByRole("status")).toContainText("Signatur gespeichert.");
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

  // Eine eigene Signatur (#4021) lässt die für alle Marken stehen
  const signatur = page.getByRole("form", { name: "Signatur" });
  const signaturMarke = signatur.getByRole("combobox", { name: "Markenprofil" });
  await pickOption(signaturMarke, "Standard (Standard)");
  await signatur.getByLabel("Text", { exact: true }).fill("Dein Muster Studio");
  await pickOption(signaturMarke, "Alle Marken");
  await expect(signatur.getByLabel("Text", { exact: true })).toHaveValue("");
  await signatur.getByRole("button", { name: "Signatur speichern" }).click();
  await expect(signatur.getByRole("status")).toContainText("Signatur gespeichert.");

  await go((await firstLink(page, "/rechnungen", /^\/rechnungen\/[0-9a-f-]{36}$/))!);
  const bereich = page.getByRole("region", { name: "Versand" });
  await bereich
    .getByRole("button", { name: /senden$/ })
    .first()
    .click();
  const versand = bereich.getByRole("form", { name: "Rechnung per E-Mail senden" });
  await expect(versand.getByText("Dein Muster Studio")).toBeVisible();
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
  await pickOption(signaturMarke, "Standard (Standard)");
  await signatur.getByLabel("Text", { exact: true }).fill("");
  await signatur.getByRole("button", { name: "Signatur speichern" }).click();
  await expect(signatur.getByRole("status")).toContainText("Signatur gespeichert.");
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
  const bereich = page.getByRole("region", { name: "Versand" });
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
  const bereich = page.getByRole("region", { name: "Versand" });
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
  await page.getByRole("region", { name: "Versand" }).getByRole("button", { name: "Rechnung senden" }).click();
  const zweites = page.getByRole("form", { name: "Rechnung per E-Mail senden" });
  await zweites.getByRole("checkbox", { name: "stundenzettel.pdf" }).uncheck();
  await zweites.getByLabel("An", { exact: true }).fill("buchhaltung@alpenblick.example");
  await zweites.getByRole("button", { name: "Jetzt senden" }).click();
  await expect(zweites.getByRole("alert")).toContainText("Nicht gesendet");
  await page.reload();
  await warteAufHydrierung(page);
  await expect(page.getByRole("region", { name: "Versand" })).toContainText(`Anhang: Rechnung-${number}-${BETRIEB}.pdf`);

  // Nachreichen direkt im Abschnitt „Anhänge“, der mit einer Datei offen steht: dauerhaft gespeichert, kein Entfernen-Knopf
  await editorAbschnittOffen(page, "Anhänge", true);
  await anhaenge.locator('input[type="file"]').setInputFiles([{ name: "nachtrag.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Nachtrag") }]);
  await expect(anhaenge.getByText("nachtrag.pdf: angehängt.")).toBeVisible();
  await expect(anhaenge.getByRole("link", { name: "nachtrag.pdf (öffnet in neuem Tab)", exact: true })).toBeVisible();
  await expect(anhaenge.getByRole("button", { name: /entfernen/ })).toHaveCount(0);

  // Nachreichen im Versandformular: versehentliche Datei vor dem Senden wieder entfernen, andere mit versenden
  await page.getByRole("region", { name: "Versand" }).getByRole("button", { name: "Rechnung senden" }).click();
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

test("Als versendet markieren: ohne E-Mail beim Kunden, Zeichen in der Liste, Markierung aufheben (#4488)", async () => {
  await rechnungFestschreiben(page, { customer: "Rheinpixel GmbH · Köln", date: day(-1), lines: [["Beratung vor Ort", "1", "100,00"]], gross: "119,00" });
  const rechnung = new URL(page.url()).pathname;
  // Der Pfeil neben „Rechnung senden“ gehört zur selben Hauptaktion (DESIGN.md, Knöpfe)
  const hauptaktionen = page.locator("main .btn-primary:not([aria-haspopup])").filter({ visible: true });
  await expect(hauptaktionen).toHaveText("Rechnung senden");
  const bereich = page.getByRole("region", { name: "Versand" });
  await bereich.getByRole("button", { name: "Anders versendet" }).click();
  await page.getByRole("menuitem", { name: "Als versendet markieren …" }).click();
  const dialog = page.getByRole("dialog", { name: "Als versendet markieren" });
  // Ohne Datum bleibt der Dialog offen und nennt es
  const datum = dialog.getByLabel("Versendet am");
  const heute = await datum.inputValue();
  await datum.fill("");
  await dialog.getByRole("button", { name: "Als versendet markieren" }).click();
  await expect(dialog).toContainText("Wähle das Datum.");
  await datum.fill(heute);
  await pickOption(dialog.getByRole("combobox", { name: "Weg" }), "Post");
  await dialog.getByLabel("Notiz (optional)").fill("Einschreiben");
  expect(await axeVerstoesse(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Als versendet markieren" }).click();

  // Der Auslöser ist weg: Der Fokus geht auf die Meldung
  await expect(bereich.getByRole("status").filter({ hasText: "ist markiert: per Post versendet am" })).toBeFocused();
  await expect(bereich).toContainText("Als versendet markiert · Einschreiben");
  await expect(bereich.getByRole("button", { name: "Erneut senden" })).toBeVisible();
  await expect(bereich.getByRole("button", { name: "Anders versendet" })).toHaveCount(0);
  await expect(hauptaktionen).toHaveCount(0);
  expect(await axeVerstoesse(page)).toEqual([]);

  await go("/rechnungen");
  await expect(page.locator(`a[href="${rechnung}"]`).getByTitle(/^per Post versendet am /)).toBeVisible();

  await go(rechnung);
  await bereich.getByRole("button", { name: "Markierung aufheben" }).click();
  await expect(bereich.getByRole("status").filter({ hasText: "Die Markierung ist aufgehoben." })).toBeFocused();
  await expect(hauptaktionen).toHaveText("Rechnung senden");
});

test("Seiten mit den Daten dieses Abschnitts ohne axe-Verstöße", async () => {
  await ohneAxeVerstoesse(page, ["/angebote", "/einstellungen?bereich=email", "/rechnungen"]);
});

test("Keine Fehler im Browser", async () => {
  expect(pageErrors).toEqual([]);
});
