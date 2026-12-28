import { addDays, berlinInstant, naechsterWerktag, sendTimeLabel } from "@haben/core";
import { expect, type Page, test } from "@playwright/test";
import { testClient } from "../src/server/test-db-client.ts";
import { abzugEinspielen } from "./abzug.ts";
import { currentDay, day } from "./daten.ts";
import { type Durchlauf, databaseUrlFuer } from "./durchlaeufe.ts";
import { editorAbschnittKopf, editorAbschnittOeffnen } from "./editor-abschnitte.ts";
import {
  axeVerstoesse,
  bestaetigen,
  durchlaufSeite,
  editorMenue,
  kontaktAnlegen,
  kundeWaehlen,
  ohneAxeVerstoesse,
  rechnungFestschreiben,
  weitereAngabenOeffnen,
} from "./einrichtung.ts";
import { sitzungAuffrischen } from "./frische-sitzung.ts";
import { pickOption } from "./pick-option.ts";
import { bezeichnungFeld } from "./positionen.ts";
import { gehe, warteAufSeite } from "./warten.ts";

/**
 * Abschnitt von rechnungen (#1742) mit eigenem Server und eigener Datenbank, aus rechnungen-abrechnung geteilt,
 * damit beide unter 240 s bleiben (e2e/dauern.ts): Später senden, Angebot nachfassen, Standardanhänge,
 * wiederkehrende Rechnung mit Anhängen, „Bereits bezahlt“, Ratenzahlung, vorbereitete Zahlungserinnerung.
 * Beginnt mit dem Abzug nach der Einrichtung mit drei Kunden und einer festgeschriebenen Rechnung in rechnungen.spec.ts
 * (e2e/abzug.ts).
 */

const DURCHLAUF = "rechnungen-mahnung" satisfies Durchlauf;

test.describe.configure({ mode: "serial" });

let page: Page;
let pageErrors: string[] = [];

const go = (path: string) => gehe(page, path);

/** Kleinste Datei, die Haben am Inhalt als PDF erkennt */
const attachmentPdf = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`);

test.beforeAll(async ({ browser }) => {
  ({ page, pageErrors } = await durchlaufSeite(browser, await abzugEinspielen("rechnungen", DURCHLAUF)));
  // Port 1 auf dem eigenen Rechner: kein Mailserver, der Versand scheitert sofort und sichtbar
  await go("/einstellungen?bereich=email");
  const zugang = page.getByRole("form", { name: "E-Mail-Versand" });
  await zugang.getByLabel("SMTP-Server", { exact: true }).fill("127.0.0.1");
  await zugang.getByLabel("Port", { exact: true }).fill("1");
  await zugang.getByLabel("Benutzername", { exact: true }).fill("max");
  await zugang.getByLabel("Passwort", { exact: true }).fill("geheim");
  await zugang.getByLabel("Absender", { exact: true }).fill("rechnung@mustermann.example");
  await zugang.getByLabel("Erinnerungen an", { exact: true }).fill("max@mustermann.example");
  await sitzungAuffrischen(DURCHLAUF);
  await zugang.getByRole("button", { name: "Speichern" }).click();
  await expect(zugang.getByRole("status")).toHaveText("E-Mail-Zugang gespeichert.");
});

test.afterAll(async () => {
  await page.context().close();
});

test("Später senden: Termin planen, ändern und zurücknehmen; Nachfassen lässt ihn stehen, mit der Antwort des Kunden entfällt er (#4062)", async () => {
  await go("/angebote/neu");
  await kundeWaehlen(page, "Rheinpixel GmbH · Köln");
  await bezeichnungFeld(page, 1).fill("Umzug des Servers");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("450,00");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/angebote\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  const karte = page.getByRole("region", { name: "Per E-Mail" });
  await karte.getByRole("button", { name: "Angebot senden" }).click({ timeout: 30_000 });

  // Vorschlag: der nächste Werktag um 8 Uhr. Welche Feiertage zählen, prüft scheduled-mail.test.ts
  const formular = karte.getByRole("form", { name: "Angebot per E-Mail senden" });
  await formular.getByLabel("An", { exact: true }).fill("einkauf@rheinpixel.example");
  await formular.getByLabel("Betreff").fill("Unser Angebot zum Umzug");

  // Der Zugang zeigt auf einen Port ohne Mailserver. Was getippt ist, übersteht das Neuladen danach, auch ohne Netz
  for (const versuche of [1, 2]) {
    await formular.getByRole("button", { name: "Jetzt senden" }).click();
    await expect(karte.getByText("Fehlgeschlagen")).toHaveCount(versuche);
  }
  await expect(formular.getByRole("alert")).toContainText("Nicht gesendet");
  await expect(formular.getByLabel("Betreff")).toHaveValue("Unser Angebot zum Umzug");
  await page.context().setOffline(true);
  await formular.getByRole("button", { name: "Jetzt senden" }).click();
  await expect(formular.getByRole("alert")).not.toContainText("Nicht gesendet");
  await page.context().setOffline(false);
  await expect(formular.getByLabel("Betreff")).toHaveValue("Unser Angebot zum Umzug");
  // Diese Seite weiß nichts vom Termin; erst ihr Formular holt ihn
  const seiteVorher = await page.context().newPage();
  await seiteVorher.goto(page.url());
  await warteAufSeite(seiteVorher);
  await formular.getByRole("button", { name: "Später senden …" }).click();
  const datum = formular.getByLabel("Datum", { exact: true });
  await expect(datum).toBeFocused();
  await expect(formular.getByLabel("Uhrzeit (deutsche Zeit)")).toContainText("8 Uhr");
  // Dieser Server läuft mit HABEN_SCHEDULER=off (playwright.config.ts)
  const hinweis = karte.getByText("Dieser Server sendet geplante E-Mails nicht");
  await expect(hinweis).toBeVisible();
  expect(await axeVerstoesse(page)).toEqual([]);

  // Ein vergangener Termin geht nicht
  await datum.fill(addDays(currentDay(), -1));
  await formular.getByRole("button", { name: "Versand planen" }).click();
  await expect(datum).toHaveAttribute("aria-invalid", "true");
  await expect(formular).toContainText("Wähl einen Termin in der Zukunft.");
  const termin = addDays(currentDay(), 20);
  await datum.fill(termin);
  await formular.getByRole("button", { name: "Versand planen" }).click();
  const meldung = karte.getByRole("status").filter({ hasText: "Versand" });
  await expect(meldung).toHaveText("Versand geplant.");
  await expect(meldung).toBeFocused();
  await expect(meldung).toBeInViewport();
  const label = (hour: number) => sendTimeLabel(berlinInstant(termin, hour)!, new Date());
  await expect(karte).toContainText(`Geplant für ${label(8)}`);
  await expect(karte).toContainText("An einkauf@rheinpixel.example");
  await expect(hinweis).toBeVisible();
  await expect(karte.getByRole("button", { name: "Angebot senden" })).toHaveCount(0);
  expect(await axeVerstoesse(page)).toEqual([]);

  // Nachfassen lässt sich nicht planen und ändert am geplanten Versand nichts
  await karte.getByRole("button", { name: "Nachfassen" }).click();
  const nachfassen = karte.getByRole("form", { name: "Zum Angebot nachfassen" });
  await expect(nachfassen.getByLabel("Betreff")).toHaveValue(/: gültig bis /);
  await expect(nachfassen.getByRole("button", { name: "Später senden …" })).toHaveCount(0);
  await nachfassen.getByLabel("An", { exact: true }).fill("einkauf@rheinpixel.example");
  await nachfassen.getByRole("button", { name: "Jetzt senden" }).click();
  await expect(nachfassen.getByRole("alert")).toContainText("Nicht gesendet");
  await expect(karte).toContainText(`Geplant für ${label(8)}`);
  await expect(karte.getByRole("button", { name: "Ändern" })).toHaveCount(0);
  expect(await axeVerstoesse(page)).toEqual([]);
  await nachfassen.getByRole("button", { name: "Abbrechen" }).click();
  await expect(karte.getByRole("button", { name: "Nachfassen" })).toBeFocused();

  // Ändern zeigt, was gewählt war; Abbrechen lässt es, wie es ist
  await karte.getByRole("button", { name: "Ändern" }).click();
  await expect(formular.getByLabel("Betreff")).toHaveValue("Unser Angebot zum Umzug");
  await formular.getByRole("button", { name: "Abbrechen" }).click();
  await expect(karte.getByRole("button", { name: "Ändern" })).toBeFocused();
  await karte.getByRole("button", { name: "Ändern" }).click();
  await pickOption(formular.getByLabel("Uhrzeit (deutsche Zeit)", { exact: true }), "14 Uhr");
  await formular.getByRole("button", { name: "Versand planen" }).click();
  await expect(karte).toContainText(`Geplant für ${label(14)}`);

  const alteSeite = await page.context().newPage();
  await alteSeite.goto(page.url());
  await warteAufSeite(alteSeite);
  const karteVorher = seiteVorher.getByRole("region", { name: "Per E-Mail" });
  await karteVorher.getByRole("button", { name: "Angebot senden" }).click();
  await expect(karteVorher.getByLabel("Betreff")).toHaveValue("Unser Angebot zum Umzug");
  await karte.getByRole("button", { name: "Versand zurücknehmen" }).click();
  await bestaetigen(page, "Versand zurücknehmen");
  await expect(meldung).toHaveText("Geplanter Versand zurückgenommen.");
  await expect(meldung).toBeInViewport();

  // Der zurückgenommene Termin lebt aus dem Formular der anderen Seite nicht wieder auf
  await karteVorher.getByRole("button", { name: "Versand planen" }).click();
  await expect(karteVorher.getByRole("alert")).toContainText("schon gesendet, zurückgenommen oder entfallen");
  await seiteVorher.close();

  // Eine alte Seite zeigt den Eintrag noch; öffnet sie erst jetzt das Formular, sendet und plant sie trotzdem nichts
  const alteKarte = alteSeite.getByRole("region", { name: "Per E-Mail" });
  await alteKarte.getByRole("button", { name: "Ändern" }).click();
  await alteKarte.getByLabel("An", { exact: true }).fill("einkauf@rheinpixel.example");
  await alteKarte.getByRole("button", { name: "Später senden …" }).click();
  await alteKarte.getByRole("button", { name: "Versand planen" }).click();
  await expect(alteKarte.getByRole("alert")).toContainText("schon gesendet, zurückgenommen oder entfallen");
  await alteKarte.getByRole("button", { name: "Abbrechen" }).click();
  await expect(alteKarte.getByRole("button", { name: "Angebot senden" })).toBeFocused();
  await alteSeite.close();

  await karte.getByRole("button", { name: "Angebot senden" }).click();
  await formular.getByLabel("An", { exact: true }).fill("einkauf@rheinpixel.example");
  await formular.getByRole("button", { name: "Später senden …" }).click();
  await formular.getByRole("button", { name: "Versand planen" }).click();
  await expect(karte).toContainText(/Geplant für .*, 8 Uhr/);

  await page.getByRole("button", { name: "Abgelehnt", exact: true }).click();
  await expect(karte).toContainText("geplante Versand ist entfallen: Das Angebot ist abgelehnt.");
  await expect(karte.getByRole("button", { name: "Ändern" })).toHaveCount(0);

  // Ist das Angebot inzwischen ersetzt, zeigt es eine alte Seite nach der Ablehnung an
  const vorRevision = await page.context().newPage();
  await vorRevision.goto(page.url());
  await warteAufSeite(vorRevision);
  const karteVorRevision = vorRevision.getByRole("region", { name: "Per E-Mail" });
  await karteVorRevision.getByRole("button", { name: "Angebot senden" }).click();
  await karteVorRevision.getByLabel("An", { exact: true }).fill("einkauf@rheinpixel.example");
  const ersetzt = page.url();
  await page.getByRole("button", { name: "Neue Revision" }).click();
  await page.waitForURL((url) => /angebote\/[0-9a-f-]{36}$/.test(url.pathname) && url.href !== ersetzt);
  await warteAufSeite(page);
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(karte.getByRole("button", { name: "Angebot senden" })).toBeVisible({ timeout: 30_000 });
  await karteVorRevision.getByRole("button", { name: "Jetzt senden" }).click();
  await expect(karteVorRevision).toContainText("Ersetzt durch");
  await vorRevision.close();
});

test("Angebot nachfassen: Hinweis in „Zu erledigen“, eigene Vorlage, Tage einstellbar (#4052)", async () => {
  await go("/angebote/neu");
  await kundeWaehlen(page, "Rheinpixel GmbH · Köln");
  await bezeichnungFeld(page, 1).fill("Relaunch der Website");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("900,00");
  await page.getByLabel("Gültig bis").fill(addDays(currentDay(), 5));
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/angebote\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  await page.getByRole("button", { name: "Festschreiben" }).click();
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByRole("region", { name: /Antwort des Kunden/ })).toContainText("Offen", { timeout: 30_000 });
  const pfad = new URL(page.url()).pathname;
  const nummer = (await page.getByRole("heading", { level: 1 }).textContent())!.replace("Angebot ", "").trim();

  await go("/");
  const aufgabe = page.getByRole("region", { name: "Zu erledigen" }).getByRole("link", { name: `Angebot ${nummer} läuft in 5 Tagen ab` });
  await expect(aufgabe).toContainText("Rheinpixel GmbH · gültig bis");
  await aufgabe.click();
  await page.waitForURL((url) => url.pathname === pfad && url.hash === "#mail-heading");
  await warteAufSeite(page);

  // Abbrechen führt zurück zu den beiden Knöpfen
  const karte = page.getByRole("region", { name: "Per E-Mail" });
  await karte.getByRole("button", { name: "Nachfassen" }).click();
  const formular = karte.getByRole("form", { name: "Zum Angebot nachfassen" });
  await expect(formular.getByLabel("Betreff")).toHaveValue(new RegExp(`^Angebot ${nummer}: gültig bis `));
  await expect(formular.getByLabel("An", { exact: true })).toBeFocused();
  expect(await axeVerstoesse(page)).toEqual([]);
  await formular.getByRole("button", { name: "Abbrechen" }).click();
  await expect(karte.getByRole("button", { name: "Angebot senden" })).toBeVisible();
  await expect(karte.getByRole("button", { name: "Nachfassen" })).toBeFocused();

  // Kein Mailserver: Der Versand scheitert, deshalb bleibt der Hinweis. Den gelungenen prüft quote-reminder.test.ts
  await karte.getByRole("button", { name: "Nachfassen" }).click();
  await formular.getByLabel("An", { exact: true }).fill("einkauf@rheinpixel.example");
  await formular.getByLabel("Text", { exact: true }).fill("Passt das Angebot so?");
  // Jeder Versuch steht gleich im Protokoll; Text und Meldung bleiben, obwohl es über dem Formular wächst
  for (const versuche of [1, 2]) {
    await formular.getByRole("button", { name: "Jetzt senden" }).click();
    await expect(karte.getByText("Fehlgeschlagen", { exact: true })).toHaveCount(versuche);
    await expect(formular.getByRole("alert")).toContainText("Nicht gesendet");
    await expect(formular.getByLabel("Text", { exact: true })).toHaveValue("Passt das Angebot so?");
  }
  await formular.getByRole("button", { name: "Abbrechen" }).click();
  await expect(karte).not.toContainText("Noch nicht per E-Mail versendet");
  await go("/");
  await expect(aufgabe).toBeVisible();

  // Drei Tage vorher ist es bei fünf noch zu früh
  await go("/einstellungen?bereich=rechnungen");
  const einstellung = page.getByRole("form", { name: "Ablaufende Angebote" });
  await expect(einstellung.getByLabel("Tage vor dem Ablauf")).toHaveValue("7");
  await einstellung.getByLabel("Tage vor dem Ablauf").fill("91");
  await einstellung.getByRole("button", { name: "Speichern" }).click();
  await expect(einstellung.getByLabel("Tage vor dem Ablauf")).toHaveAttribute("aria-invalid", "true");
  await einstellung.getByLabel("Tage vor dem Ablauf").fill("3");
  await einstellung.getByRole("button", { name: "Speichern" }).click();
  await expect(einstellung.getByRole("status")).toHaveText("Erinnerung an Angebote gespeichert.");
  await go("/");
  await expect(page.getByRole("region", { name: "Zu erledigen" })).toBeVisible();
  await expect(aufgabe).toHaveCount(0);

  // Mit einer Antwort des Kunden geht Nachfassen nicht mehr
  await go(pfad);
  await page.getByRole("button", { name: "Abgelehnt", exact: true }).click();
  await expect(page.getByRole("region", { name: /Antwort des Kunden/ })).toContainText("Abgelehnt");
  await expect(karte.getByRole("button", { name: "Nachfassen" })).toHaveCount(0);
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

test("Wiederkehrende Rechnung: Anhänge für jede und für die nächste Rechnung kommen am Termin an die Rechnung (#2165)", async () => {
  await go("/rechnungen/wiederkehrend/neu");
  await page.getByLabel("Name der Vorlage", { exact: true }).fill("Wartung mit Anhängen");
  await kundeWaehlen(page, "Alpenblick Media AG · München");
  await page.getByLabel("Nächste Rechnung am").fill(day(0));
  await bezeichnungFeld(page, 1).fill("Wartung {monat}");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("80,00");
  // Erst an der gespeicherten Vorlage, wie am Entwurf
  await expect(page.getByRole("region", { name: "Anhänge an jeder Rechnung" })).toHaveCount(0);
  await page.getByRole("button", { name: "Vorlage anlegen" }).click();
  await page.waitForURL(/\/rechnungen\/wiederkehrend\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  const vorlage = page.url();

  // Hochladen baut das Formular nicht neu auf: Getipptes bleibt stehen
  const name = page.getByLabel("Name der Vorlage", { exact: true });
  await name.fill("Wartung mit zwei Anhängen");
  const jede = await editorAbschnittOeffnen(page, "Anhänge an jeder Rechnung");
  await jede.getByLabel("PDF-Anhänge auswählen").setInputFiles([{ name: "AGB.pdf", mimeType: "application/pdf", buffer: attachmentPdf("AGB Serie") }]);
  await expect(jede.getByText("AGB.pdf: angehängt.")).toBeVisible();
  const naechste = await editorAbschnittOeffnen(page, "Anhänge an der nächsten Rechnung");
  const auswahl = naechste.getByLabel("PDF-Anhänge auswählen");
  await auswahl.setInputFiles([
    { name: "Nachweis.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Nachweis Serie") },
    { name: "falsch.pdf", mimeType: "application/pdf", buffer: attachmentPdf("Falsch Serie") },
  ]);
  await expect(editorAbschnittKopf(page, "Anhänge an der nächsten Rechnung")).toContainText("2 Dateien");
  await auswahl.setInputFiles([{ name: "AGB-Kopie.pdf", mimeType: "application/pdf", buffer: attachmentPdf("AGB Serie") }]);
  await expect(naechste.getByText("AGB-Kopie.pdf: hängt schon an dieser Vorlage.")).toBeVisible();
  await naechste.getByRole("button", { name: "falsch.pdf entfernen" }).click();
  await bestaetigen(page, "Entfernen");
  await expect(naechste.getByText("falsch.pdf: entfernt.")).toBeVisible();
  await expect(name).toHaveValue("Wartung mit zwei Anhängen");
  expect(await axeVerstoesse(page)).toEqual([]);
  const datei = await page.request.get((await jede.getByRole("link", { name: "AGB.pdf herunterladen" }).getAttribute("href"))!);
  expect((await datei.body()).toString()).toContain("AGB Serie");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByText("Gespeichert.", { exact: true })).toBeVisible();

  await go("/rechnungen/wiederkehrend");
  await page.getByRole("button", { name: "1 fällige jetzt anlegen" }).click();
  await expect(page.getByRole("button", { name: /fällige jetzt anlegen/ })).toHaveCount(0);

  // An der Vorlage bleibt nur, was jede Rechnung bekommt
  await go(vorlage);
  await expect(editorAbschnittKopf(page, "Anhänge an jeder Rechnung")).toContainText("1 Datei");
  await expect(editorAbschnittKopf(page, "Anhänge an der nächsten Rechnung")).not.toContainText("Datei");
  await page
    .getByRole("region", { name: "Erzeugte Rechnungen" })
    .getByRole("link", { name: /Entwurf/ })
    .click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  const entwurf = await editorAbschnittOeffnen(page, "Anhänge");
  for (const anhang of ["AGB.pdf", "Nachweis.pdf"]) await expect(entwurf.getByRole("button", { name: `${anhang} entfernen` })).toBeVisible();

  // Aufräumen, damit die folgenden Tests weder Entwurf noch Vorlage finden
  await editorMenue(page, "Entwurf löschen");
  await bestaetigen(page, "Entwurf löschen");
  await page.waitForURL(/\/rechnungen(?:\?.*)?$/);
  await go(vorlage);
  await editorMenue(page, "Vorlage löschen");
  await bestaetigen(page, "Vorlage löschen");
  await page.waitForURL(/\/rechnungen\/wiederkehrend(?:\?.*)?$/);
  expect(pageErrors).toEqual([]);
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

test("Ratenzahlung: Raten vereinbaren, Schreiben senden, Rest fällig stellen und aufheben (#4065)", async () => {
  await rechnungFestschreiben(page, { customer: "Rheinpixel GmbH · Köln", date: day(-30), lines: [["Umzug der Website", "1", "1.000,00"]], gross: "1.190,00" });
  const adresse = new URL(page.url()).pathname;
  await page.getByRole("region", { name: "Zahlungen" }).getByRole("link", { name: "Ratenzahlung vereinbaren" }).click();
  await page.waitForURL(`${adresse}/raten`);
  await warteAufSeite(page);
  const anzahl = page.getByLabel("Aufteilen in: Anzahl der Raten");
  await anzahl.fill("4");
  const termin = naechsterWerktag(currentDay(), "BY");
  await page.getByLabel("Erster Termin").fill(termin);
  const rate = (nr: number) => page.getByRole("group", { name: `Rate ${nr}`, exact: true });
  await expect(rate(4).getByLabel("Betrag (€)")).toHaveValue("297,50");
  await expect(rate(1).getByLabel("Fällig am")).toHaveValue(termin.split("-").reverse().join("."));

  // Die Raten müssen den offenen Betrag ergeben: der Fehler steht an der letzten Rate, der Fokus dort
  await rate(1).getByLabel("Betrag (€)").fill("300,00");
  await expect(page.getByText(/^Das sind 2,50\s€ mehr als offen\.$/)).toBeVisible();
  const vereinbaren = page.getByRole("button", { name: "Ratenzahlung vereinbaren" });
  await vereinbaren.click();
  await expect(rate(4).getByLabel("Betrag (€)")).toBeFocused();
  await expect(rate(4).getByLabel("Betrag (€)")).toHaveAccessibleDescription(/2,50\s€ mehr als offen/);
  expect(await axeVerstoesse(page)).toEqual([]);
  // Eine Anzahl, aus der keine Raten werden, hält das Speichern auf; danach rechnet Haben neu und ersetzt die Änderung von Hand
  await expect(page.getByText(/rechnet Haben alle Raten neu/)).toBeVisible();
  await anzahl.fill("100");
  await vereinbaren.click();
  await expect(anzahl).toBeFocused();
  await expect(anzahl).toHaveAccessibleDescription(/Trag 2 bis 60 Raten ein\./);
  await anzahl.fill("5");
  await expect(rate(5).getByLabel("Betrag (€)")).toHaveValue("238,00");
  // Nach dem Entfernen steht der Fokus an der Rate, die nachrückt
  await rate(2).getByRole("button", { name: "Rate 2 entfernen" }).click();
  await expect(rate(2).getByRole("button", { name: "Rate 2 entfernen" })).toBeFocused();
  await rate(1).getByLabel("Betrag (€)").fill("300,00");
  await rate(4).getByLabel("Betrag (€)").fill("414,00");
  await vereinbaren.click();
  await page.waitForURL(new RegExp(`${adresse}$`));

  const karte = page.getByRole("region", { name: "Ratenzahlung" });
  await expect(karte.getByText(/^Rate \d von 4/)).toHaveCount(4);
  await expect(page.locator(".page-head")).toContainText("Rate 1 von 4 fällig");
  const schreiben = karte.getByRole("link", { name: /^Vereinbarung vom/ });
  const pdf = await page.request.get((await schreiben.getAttribute("href"))!);
  expect(pdf.headers()["content-disposition"]).toMatch(/Ratenzahlung-\d{4}-\d{3}-/);
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  await karte.getByRole("button", { name: "per E-Mail" }).click();
  const formular = karte.getByRole("form", { name: "Ratenzahlung per E-Mail senden" });
  await expect(formular.getByLabel("Betreff", { exact: true })).toHaveValue(/^Ratenzahlung zur Rechnung \d{4}-\d{3}$/);
  await expect(formular.getByLabel("Text", { exact: true })).toHaveValue(/in 4 Raten über zusammen 1\.190,00\s€/);
  expect(await axeVerstoesse(page)).toEqual([]);

  await karte.getByRole("button", { name: "Rest fällig stellen" }).click();
  // Am Wochenende und an Feiertagen liegt auch der erste Termin noch vor uns
  await expect(page.getByRole("dialog")).toContainText(termin > currentDay() ? /1\.190,00\s€/ : /890,00\s€/);
  await bestaetigen(page, "Rest fällig stellen");
  await expect(karte.getByRole("status")).toContainText("Der Rest ist heute fällig");
  await expect(karte.getByRole("button", { name: "Rest fällig stellen" })).toHaveCount(0);

  await karte.getByRole("button", { name: "Aufheben" }).click();
  await bestaetigen(page, "Ratenzahlung aufheben");
  await expect(karte.getByText(/^aufgehoben am/)).toBeVisible();
  await expect(karte.getByText(/^Rate \d von 4/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Ratenzahlung vereinbaren" })).toBeVisible();
});

test("Zahlungserinnerung vorbereiten lassen: am Kunden einschalten, freigeben, gescheiterten Versand wiederholen (#4064)", async () => {
  await kontaktAnlegen(page, { name: "Kaiwerk Logistik GmbH", street: "Am Kai 3", zip: "20457", city: "Hamburg" });
  await weitereAngabenOeffnen(page);
  await page.getByRole("checkbox", { name: "Zahlungserinnerungen vorbereiten" }).check();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByText(/Version 2/).first()).toBeVisible();
  await rechnungFestschreiben(page, { customer: "Kaiwerk Logistik GmbH · Hamburg", date: day(-30), lines: [["Lagerkonzept", "1", "500,00"]], gross: "595,00" });
  const adresse = new URL(page.url()).pathname;

  // Haben hat die Rechnung nicht gesendet und kennt das Konto nicht: angehalten mit Grund statt vorbereitet
  await go("/rechnungen/mahnwesen/freigeben");
  const vorbereitet = page.getByRole("region", { name: /^Vorbereitet/ });
  await expect(vorbereitet).toContainText("Zurzeit wartet keine Zahlungserinnerung auf deine Freigabe.");
  await expect(page.getByRole("region", { name: "Angehalten (1)" })).toContainText("Kaiwerk Logistik GmbH");

  // Der Durchlauf hat weder Mailserver noch Bank: gesendete Rechnung und Abruf von heute stehen nur in der Datenbank
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  try {
    await sql`insert into mail_log (kind, recipient, invoice_id, subject, ok) values ('rechnung', 'buchhaltung@kaiwerk.example', ${adresse.split("/").pop()!}, 'Rechnung', true)`;
    await sql`with konto as (insert into bank_accounts (name, iban) values ('Geschäftskonto', 'DE89370400440532013000') returning id)
      insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, added, skipped)
      select id, 'Abruf', ${"0".repeat(64)}, 'camt053', ${day(-30)}, ${day(0)}, 0, 1 from konto`;
  } finally {
    await sql.end();
  }
  await go("/rechnungen/mahnwesen");
  await page.locator(".banner", { hasText: "1 wartet auf deine Freigabe" }).getByRole("link", { name: "Ansehen" }).click();
  await expect(vorbereitet).toContainText("buchhaltung@kaiwerk.example");
  await expect(vorbereitet).toContainText("595,00");
  expect(await axeVerstoesse(page)).toEqual([]);

  await vorbereitet.getByRole("button", { name: "Eine Zahlungserinnerung senden" }).click();
  await expect(page.getByRole("dialog")).toContainText("buchhaltung@kaiwerk.example");
  await bestaetigen(page, "Senden");
  // Der Mailserver aus beforeAll ist nicht erreichbar: Die Erinnerung bleibt liegen, eine zweite entsteht nicht
  const gescheitert = page.getByRole("region", { name: "Nicht gesendet (1)" });
  await expect(gescheitert).toContainText("Kaiwerk Logistik GmbH");
  await gescheitert.getByRole("button", { name: "Eine Zahlungserinnerung erneut senden" }).click();
  await bestaetigen(page, "Senden");
  await expect(gescheitert).toBeVisible();
  await expect(page.getByText("Keine Zahlungserinnerung gesendet. 1 nicht gesendet.").first()).toBeVisible();
  await go(adresse);
  // Eine Mahnung, beide Versuche im Protokoll
  await expect(page.getByRole("region", { name: "Mahnungen" }).getByText("von Haben vorbereitet")).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Per E-Mail" }).getByText("von Haben vorbereitet")).toHaveCount(2);
});

test("Seiten mit den Daten dieses Abschnitts ohne axe-Verstöße", async () => {
  await ohneAxeVerstoesse(page, ["/angebote", "/rechnungen", "/rechnungen/mahnwesen/freigeben"]);
});

test("Keine Fehler im Browser", async () => {
  expect(pageErrors).toEqual([]);
});
