import { expect, type Page, test } from "@playwright/test";
import { testClient } from "../src/server/test-db-client.ts";
import { gehe, serverAufrufe, warteAufHydrierung } from "./warten.ts";
import { type Durchlauf, databaseUrlFuer } from "./durchlaeufe.ts";
import {
  artikelInPosition,
  bestaetigen,
  durchlaufSeite,
  editorMenue,
  kundeWaehlen,
  neuenKontaktOeffnen,
  ohneAxeVerstoesse,
  randImDialog,
  weitereAngabenOeffnen,
} from "./einrichtung.ts";
import { editorAbschnittKopf, editorAbschnittOeffnen } from "./editor-abschnitte.ts";
import { abzugEinspielen } from "./abzug.ts";
import { TAX_TREATMENTS } from "@haben/core";
import { pickOption } from "./pick-option.ts";
import { bezeichnungFeld } from "./positionen.ts";

/**
 * Abschnitt von rechnungen (#1742) mit eigenem Server und eigener Datenbank, parallel zu den anderen Abschnitten:
 * Rechnungsentwurf (Grundstücksleistung, steuerfrei mit Vorsteuerabzug, § 35a EStG, Gliederung, Hinweise,
 * Teilleistung/Abschlag, Kunden im Dialog anlegen, abweichender Zahlungsempfänger, Fehler am Feld).
 * Kontakte und DATEV-Personenkonten prüft rechnungen-kontakte.spec.ts, REST-API und CSV-Import
 * rechnungen-schnittstellen.spec.ts, Lieferanschriften, Löschen und Rechnungsliste rechnungen-liste.spec.ts.
 * Beginnt mit dem Abzug nach der Einrichtung mit drei Kunden und einer festgeschriebenen Rechnung in rechnungen.spec.ts
 * (e2e/abzug.ts).
 */

const DURCHLAUF = "rechnungen-entwurf" satisfies Durchlauf;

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

test("Grundstücksleistung: fester Aufbewahrungshinweis, Speichern und erneut laden (#718)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Terrassenrenovierung");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("1200");
  // Der Haken steht eingeklappt unter „Steuer und Währung“, eingeschaltet nennt ihn die Überschrift (#355)
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  const haken = page.getByRole("checkbox", { name: "Leistung an einem Grundstück für einen Privatkunden (§ 14 Abs. 4 Nr. 9 UStG)" });
  const vorschau = page.getByLabel("Vorschau der Rechnung");
  await expect(haken).not.toBeChecked();
  await expect(vorschau).not.toContainText("zwei Jahre aufzubewahren");
  await haken.focus();
  await page.keyboard.press("Space");
  await expect(haken).toBeChecked();
  await expect(vorschau).toContainText("zwei Jahre aufzubewahren");
  await expect(editorAbschnittKopf(page, "Steuer und Währung")).toContainText("Leistung am Grundstück");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page).toHaveURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  await page.reload();
  await warteAufHydrierung(page);
  await expect(editorAbschnittKopf(page, "Steuer und Währung")).toContainText("Leistung am Grundstück");
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  await expect(haken).toBeChecked();
  await haken.uncheck();
  await expect(vorschau).not.toContainText("zwei Jahre aufzubewahren");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Entwurf gespeichert." })).toBeVisible();
  await page.reload();
  await warteAufHydrierung(page);
  await expect(editorAbschnittKopf(page, "Steuer und Währung")).not.toContainText("Grundstück");
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  await expect(haken).not.toBeChecked();
  await editorMenue(page, "Entwurf löschen");
  await bestaetigen(page, "Entwurf löschen");
  await expect(page).toHaveURL(/\/rechnungen(?:\?.*)?$/);

  await go("/rechnungen/wiederkehrend/neu");
  await editorAbschnittOeffnen(page, "Steuer");
  await expect(haken).not.toBeChecked();
  await haken.check();
  await expect(haken).toBeChecked();
  await expect(haken).toHaveAccessibleDescription(/zweijährigen Aufbewahrung/);
  await go("/angebote/neu");
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  await expect(haken).toHaveCount(0);
});

test("Steuerfrei mit Vorsteuerabzug: die Vorschrift aus der Liste setzt den Hinweis, auch nach dem Laden (#2883)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Bordmagazin, Druck");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("1200");
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  await pickOption(page.getByLabel("Umsatzsteuer", { exact: true }), TAX_TREATMENTS.steuerfrei_vorsteuer.label);
  const vorschrift = page.getByLabel("Befreiungsvorschrift", { exact: true });
  const hinweis = page.getByLabel("Hinweis zur Steuerbefreiung", { exact: true });
  await vorschrift.selectOption("luftfahrt");
  await expect(hinweis).toHaveValue("Steuerfrei nach § 4 Nr. 2 i. V. m. § 8 Abs. 2 UStG.");
  await expect(hinweis).toHaveAttribute("readonly", "");
  await expect(page.getByLabel("Vorschau der Rechnung")).toContainText("Steuerfrei nach § 4 Nr. 2 i. V. m. § 8 Abs. 2 UStG.");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page).toHaveURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  await page.reload();
  await warteAufHydrierung(page);
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  await expect(vorschrift).toHaveValue("luftfahrt");
  await expect(hinweis).toHaveValue("Steuerfrei nach § 4 Nr. 2 i. V. m. § 8 Abs. 2 UStG.");
  // Eine andere Vorschrift (§ 4 Nr. 3 bis 7) trägt man selbst ein
  await vorschrift.selectOption("");
  await expect(hinweis).toHaveValue("");
  await expect(hinweis).not.toHaveAttribute("readonly", "");
  await editorMenue(page, "Entwurf löschen");
  await bestaetigen(page, "Entwurf löschen");
  await expect(page).toHaveURL(/\/rechnungen(?:\?.*)?$/);
});

test("§ 35a EStG: Artikel mit Arbeitskosten setzt den Haken, die Vorschau nennt den Anteil, Ausschalten nimmt das Kennzeichen (#712)", async () => {
  await go("/artikel");
  await page.locator(".page-head").getByRole("button", { name: "Neuer Artikel" }).click();
  const form = page.getByRole("form", { name: "Neuer Artikel" });
  await form.getByLabel("Bezeichnung").fill("Montage Rauchwarnmelder");
  await form.getByLabel("Preis (€)").fill("8,00");
  await form.getByLabel("Kosten für § 35a EStG").selectOption("ja");
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Artikel angelegt." })).toBeVisible();

  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Rauchwarnmelder");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("31,00");
  // Der Haken steht eingeklappt unter „Steuer und Währung“ (#355)
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  const haken = page.getByRole("checkbox", { name: "Anteil der Arbeits-, Maschinen- und Fahrtkosten ausweisen (§ 35a EStG)" });
  const kosten = (position: number) => page.getByLabel(`Kosten der Position ${position} für § 35a EStG`, { exact: true });
  const vorschau = page.getByLabel("Vorschau der Rechnung");
  await expect(haken).not.toBeChecked();
  await expect(kosten(1)).toHaveCount(0);
  await expect(vorschau).not.toContainText("Fahrtkosten");

  // Der Artikel bringt das Kennzeichen mit; der Haken geht damit an, jede Position zeigt ihre Auswahl
  await page.getByRole("button", { name: "Position hinzufügen", exact: true }).click();
  await artikelInPosition(page, 2, "Montage Rauchwarnmelder");
  await expect(haken).toBeChecked();
  await expect(kosten(1)).toHaveText("Material und Sonstiges");
  await expect(kosten(2)).toHaveText("Arbeit, Maschinen, Fahrt");
  await expect(vorschau).toContainText("Fahrtkosten");
  await expect(editorAbschnittKopf(page, "Steuer und Währung")).toContainText("Arbeitskosten ausgewiesen");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page).toHaveURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  await page.reload();
  await warteAufHydrierung(page);
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  await expect(haken).toBeChecked();
  await expect(kosten(2)).toHaveText("Arbeit, Maschinen, Fahrt");

  // „Teils Arbeit“ zählt nur den Anteil: 60 % von 31,00 €, dazu die Montage für 8,00 €, mit 19 % Umsatzsteuer (#3620)
  await pickOption(kosten(1), "Teils Arbeit");
  const anteil = page.getByLabel("Arbeitsanteil Position 1, Prozent oder Betrag je Einheit");
  await anteil.fill("60 %");
  await expect(vorschau).toContainText("Fahrtkosten von 31,65 €");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Entwurf gespeichert." })).toBeVisible();
  await page.reload();
  await warteAufHydrierung(page);
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  await expect(kosten(1)).toHaveText("Teils Arbeit");
  await expect(anteil).toHaveValue("60 %");

  // Ausschalten nimmt allen Positionen das Kennzeichen
  await haken.uncheck();
  await expect(kosten(2)).toHaveCount(0);
  await expect(vorschau).not.toContainText("Fahrtkosten");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Entwurf gespeichert." })).toBeVisible();
  await page.reload();
  await warteAufHydrierung(page);
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  await expect(haken).not.toBeChecked();
  await editorMenue(page, "Entwurf löschen");
  await bestaetigen(page, "Entwurf löschen");
  await expect(page).toHaveURL(/\/rechnungen(?:\?.*)?$/);
});

test("§ 35a EStG: Artikel mit „Teils Arbeit“ bringt seinen Anteil ins Angebot, auch nach dem Laden (#3620)", async () => {
  await go("/artikel");
  await page.locator(".page-head").getByRole("button", { name: "Neuer Artikel" }).click();
  const form = page.getByRole("form", { name: "Neuer Artikel" });
  await form.getByLabel("Bezeichnung").fill("Funkmelder mit Montage");
  await form.getByLabel("Preis (€)").fill("40,00");
  await form.getByLabel("Kosten für § 35a EStG").selectOption("teils");
  await form.getByLabel("Arbeitsanteil").fill("24,00");
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Artikel angelegt." })).toBeVisible();

  await go("/angebote/neu");
  await kundeWaehlen(page);
  await artikelInPosition(page, 1, "Funkmelder mit Montage");
  const kosten = page.getByLabel("Kosten der Position 1 für § 35a EStG", { exact: true });
  const anteil = page.getByLabel("Arbeitsanteil Position 1, Prozent oder Betrag je Einheit");
  await expect(kosten).toHaveText("Teils Arbeit");
  await expect(anteil).toHaveValue("24,00");
  await expect(page.getByLabel("Vorschau des Angebots")).toContainText("Fahrtkosten von 28,56 €");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page).toHaveURL(/\/angebote\/[0-9a-f-]{36}$/);
  await page.reload();
  await warteAufHydrierung(page);
  await expect(kosten).toHaveText("Teils Arbeit");
  await expect(anteil).toHaveValue("24,00");
  await editorMenue(page, "Entwurf löschen");
  await bestaetigen(page, "Entwurf löschen");
  await expect(page).toHaveURL(/\/angebote(?:\?.*)?$/);
});

test("Gliederung: Überschrift, ausgeblendeter Preis und Zwischensumme über das Menü der Position, entfernen am Mülleimer, in Vorschau und nach dem Laden (#2084)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Konzept");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("800,00");
  await page.getByRole("button", { name: "Position hinzufügen", exact: true }).click();
  await bezeichnungFeld(page, 2).fill("Schulung");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 2/).fill("90,00");
  const menue = async (position: number, punkt: string) => {
    await page.getByRole("button", { name: `Mehr zu Position ${position}` }).click();
    await page.getByRole("menuitem", { name: punkt }).click();
  };
  const ueberschrift = page.getByLabel("Überschrift über Position 1", { exact: true });
  const zwischensumme = page.locator(".line-subtotal");
  const vorschau = page.getByLabel("Vorschau der Rechnung");

  await menue(1, "Überschrift darüber einfügen");
  // Der Fokus springt ins neue Feld, nicht zurück auf ⋯ (#355)
  await expect(ueberschrift).toBeFocused();
  await ueberschrift.fill("Paket Website");
  // Unter „Preis ausblenden“ steht kurz, was die E-Rechnung dann nennt; beim Einblenden nichts (#355)
  await page.getByRole("button", { name: "Mehr zu Position 1" }).click();
  await expect(page.getByRole("menuitem", { name: /^Preis ausblenden/ })).toHaveText(
    "Preis ausblendenDie E-Rechnung (XML) fasst Positionen ohne Preis bis zur nächsten Überschrift oder Zwischensumme zusammen.",
  );
  await page.keyboard.press("Escape");
  await menue(1, "Preis ausblenden");
  await menue(1, "Zwischensumme darunter einfügen");
  // „Preis ausgeblendet“ steht in der Linie über der Position (#355)
  await expect(page.locator("[data-line-key] .line-header").first()).toContainText("Preis ausgeblendet");
  await page.getByRole("button", { name: "Mehr zu Position 1" }).click();
  await expect(page.getByRole("menuitem", { name: "Preis einblenden", exact: true })).toHaveText("Preis einblenden");
  await page.keyboard.press("Escape");
  // Das Menü ⋯ im klebenden Seitenkopf rollt die Seite beim Öffnen nicht: Solange es offen ist, gilt kein scroll-padding
  // an html, sonst rollte der Fokus auf seinem ersten Punkt die Seite um den Abstand unter dem Kopf (#355)
  const abstandOben = () => page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop);
  expect(await abstandOben()).not.toBe("0px");
  await page.locator(".main > .page-head").getByRole("button", { name: "Weitere Aktionen" }).click();
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  expect(await abstandOben()).toBe("0px");
  await page.keyboard.press("Escape");
  await expect(zwischensumme).toContainText("800,00");
  await expect(vorschau).toContainText("Paket Website");
  await expect(vorschau).toContainText(/Zwischensumme: 800,00\s€/);

  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page).toHaveURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  await page.reload();
  await warteAufHydrierung(page);
  await expect(ueberschrift).toHaveValue("Paket Website");
  await expect(zwischensumme).toContainText("800,00");

  // Zurücknehmen geht über den Mülleimer an der Zeile selbst, das Menü bietet es nicht mehr an
  await page.getByRole("button", { name: "Mehr zu Position 1" }).click();
  await expect(page.getByRole("menuitem", { name: "Preis einblenden" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^(Überschrift|Zwischensumme)/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Überschrift über Position 1 entfernen", exact: true }).click();
  await page.getByRole("button", { name: "Zwischensumme nach Position 1 entfernen", exact: true }).click();
  await expect(ueberschrift).toHaveCount(0);
  await expect(zwischensumme).toHaveCount(0);
  await expect(vorschau).not.toContainText("Zwischensumme");
  // Der Knopf unter der Liste setzt die Zwischensumme hinter die letzte Position; danach fehlt er, statt gesperrt dazustehen
  const zwischensummeKnopf = page.getByRole("button", { name: "Zwischensumme nach der letzten Position hinzufügen" });
  await zwischensummeKnopf.click();
  await expect(zwischensumme).toContainText("890,00");
  await expect(zwischensummeKnopf).toHaveCount(0);
  await editorMenue(page, "Entwurf löschen");
  await bestaetigen(page, "Entwurf löschen");
  await expect(page).toHaveURL(/\/rechnungen(?:\?.*)?$/);
});

test("Rechnungskopf: Hinweise zu Leistungszeitraum, Format, Fremdwährung und Festschreiben (#1253)", async () => {
  await go("/rechnungen/neu");
  // Der Leistungszeitraum steht oben, Format und Währung eingeklappt unter den Positionen (#355)
  for (const feld of ["Leistung von", "Leistung bis"]) {
    // Playwright trennt den absolut positionierten Tab-Hinweis mit einem Leerzeichen vom folgenden Punkt.
    await expect(page.getByLabel(feld, { exact: true })).toHaveAccessibleDescription(
      /^Leer gilt das Rechnungsdatum \(\d{2}\.\d{2}\.\d{4}\)\. Erst mit Leistungstag erkennt Haben eine Vorauszahlung \(öffnet in neuem Tab\) \.$/,
    );
  }
  await editorAbschnittOeffnen(page, "Rechnungsart, E-Rechnung und Sprache");
  await expect(page.getByLabel("E-Rechnungsformat", { exact: true })).toHaveAccessibleDescription(
    /^ZUGFeRD passt für die meisten Kunden\. XRechnung nur, wenn der Kunde sie verlangt.*Leitweg-ID/,
  );
  const festschreiben = page.getByRole("button", { name: "Festschreiben", exact: true }).first();
  // Die Rückfrage sagt ausführlich, was folgt; am Knopf genügt die Kurzform (#355)
  await expect(festschreiben).toHaveAccessibleDescription("Danach nicht mehr änderbar, Haben vergibt die Nummer");
  await expect(festschreiben).toHaveAttribute("title", "Danach nicht mehr änderbar, Haben vergibt die Nummer");
  await expect(page.getByText("Gebucht wird in Euro")).toHaveCount(0);
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  await page.getByLabel("Währung", { exact: true }).fill("USD");
  await expect(page.getByLabel("Währung", { exact: true })).toHaveAccessibleDescription(
    /^Beträge in USD, die Umsatzsteuer zusätzlich in Euro\. Gebucht wird in Euro; leerer Kurs = Umsatzsteuer-Umrechnungskurs des Leistungsmonats, sobald veröffentlicht\. Kein GiroCode, keine Mahnung; Abschläge nur ohne deutsche Steuer oder als Teilleistung\. Rechnungen in Fremdwährung \(öffnet in neuem Tab\)$/,
  );
  await expect(page.getByRole("link", { name: "Rechnungen in Fremdwährung" })).toHaveAttribute("href", /\/rechnungen\.html#rechnungen-in-fremdw/);
  // Das Vorauszahlungsverfahren gibt es nur für Euro; in Fremdwährung gilt der allgemeine Hinweis
  await expect(page.getByLabel("Leistung von", { exact: true })).toHaveAccessibleDescription(/^Leer gilt das Rechnungsdatum \(\d{2}\.\d{2}\.\d{4}\)\.$/);
  // Eingetragen nennt der Hinweis den Tag selbst (#355)
  await page.getByLabel("Leistung von", { exact: true }).fill("18.12.2026");
  await page.getByLabel("Leistung bis", { exact: true }).fill("19.08.2027");
  await page.getByLabel("Leistung bis", { exact: true }).blur();
  await expect(page.getByLabel("Leistung von", { exact: true })).toHaveAccessibleDescription("Leistungszeitraum 18.12.2026 bis 19.08.2027.");
});

test("Angebot: Hinweis zum Leistungszeitraum nennt kein Rechnungsdatum (#1253)", async () => {
  await go("/angebote/neu");
  const hinweis = await page.getByLabel("Leistung von", { exact: true }).evaluate((el) => el.getAttribute("aria-describedby"));
  expect(hinweis).not.toBeNull();
  await expect(page.getByLabel("Leistung von", { exact: true })).not.toHaveAccessibleDescription(/Rechnungsdatum/);
});

test("Teilleistung: nur „Leistung von“ ist Pflicht, „Leistung bis“ ist nicht als Pflicht beschrieben (#1253)", async () => {
  await go("/rechnungen/neu");
  await editorAbschnittOeffnen(page, "Rechnungsart, E-Rechnung und Sprache");
  await pickOption(page.getByLabel("Rechnungsart", { exact: true }), "Abschlagsrechnung");
  await page.getByRole("checkbox", { name: "Teilleistung bereits erbracht" }).check();
  const bis = page.getByLabel("Leistung bis", { exact: true });
  await expect(bis).not.toHaveAttribute("required");
  await expect(bis).not.toHaveAccessibleDescription(/Pflicht/);
  await expect(page.getByLabel("Leistung von", { exact: true })).toHaveAccessibleDescription("Tag der erbrachten Teilleistung, Pflicht.");
  await expect(bis).toHaveAccessibleDescription(/Nur bei einem Zeitraum/);
});

test("Abschlag: Anzahlung ist Vorgabe, erbrachte Teilleistung braucht ein Leistungsdatum (#622)", async () => {
  await go("/rechnungen/neu");
  await editorAbschnittOeffnen(page, "Rechnungsart, E-Rechnung und Sprache");
  await pickOption(page.getByLabel("Rechnungsart", { exact: true }), "Abschlagsrechnung");
  const erbracht = page.getByRole("checkbox", { name: "Teilleistung bereits erbracht" });
  await expect(erbracht).not.toBeChecked();
  await expect(
    page.getByText("Umsatzsteuer entsteht bei Zahlungseingang; bei Soll-Versteuerung spätestens mit der Schlussleistung.", { exact: true }),
  ).toBeVisible();
  await erbracht.check();
  await expect(page.getByLabel("Leistung von", { exact: true })).toHaveAttribute("required", "");
  await expect(page.getByText("Bei Soll-Versteuerung entsteht die Umsatzsteuer mit der Teilleistung.", { exact: true })).toBeVisible();
  await erbracht.uncheck();
  await expect(page.getByLabel("Leistung von", { exact: true })).not.toHaveAttribute("required");
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  for (const treatment of ["reverse_charge", "ig_lieferung", "drittland"] as const) {
    await pickOption(page.getByLabel("Umsatzsteuer", { exact: true }), TAX_TREATMENTS[treatment].label);
    await expect(erbracht).toHaveAccessibleDescription(
      "Für diese Steuerbehandlung gelten die bisherigen Meldezeitpunkte; die Zahlungsregel für inländische Anzahlungen gilt hier nicht.",
    );
  }
  for (const treatment of ["ausfuhr", "steuerfrei"] as const) {
    await pickOption(page.getByLabel("Umsatzsteuer", { exact: true }), TAX_TREATMENTS[treatment].label);
    await expect(erbracht).toHaveAccessibleDescription(
      "Steuerfreie Anzahlung ohne Umsatzsteuerausweis. Der Meldezeitpunkt richtet sich nach Zahlung und Schlussleistung.",
    );
  }
  await pickOption(page.getByLabel("Umsatzsteuer", { exact: true }), TAX_TREATMENTS.regulaer.label);
});

test("Kunden im Rechnungsentwurf anlegen, ohne die Eingaben zu verlieren (#330)", async () => {
  await go("/rechnungen/neu");
  await bezeichnungFeld(page, 1).fill("Workshop Barrierefreiheit");
  const dialog = page.getByRole("dialog", { name: "Neuen Kunden anlegen" });
  await neuenKontaktOeffnen(page);
  await expect(dialog).toBeVisible();
  await randImDialog(dialog, [dialog.getByLabel("Name oder Firma"), dialog.getByRole("button", { name: "Kunden anlegen" })]);
  await expect(dialog.getByLabel("Kunde", { exact: true })).toBeChecked();
  await expect(dialog.getByLabel("Lieferant", { exact: true })).not.toBeChecked();
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(dialog).toBeHidden();
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Workshop Barrierefreiheit");

  await neuenKontaktOeffnen(page);
  await dialog.getByLabel("Name oder Firma").fill("Dialogkunde GmbH");
  await dialog.getByLabel("Ort").fill("Bremen");
  await dialog.getByRole("button", { name: "Kunden anlegen" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("combobox", { name: "Kunde", exact: true })).toHaveValue("Dialogkunde GmbH · Bremen");
  await expect(bezeichnungFeld(page, 1)).toHaveValue("Workshop Barrierefreiheit");

  // Nicht speichern; den Kunden archivieren, damit die folgenden Tests mit den bisherigen Kunden rechnen
  await go("/kontakte");
  await page.getByRole("link", { name: /Dialogkunde GmbH/ }).click();
  await page.getByRole("button", { name: "Archivieren" }).click();
  await expect(page.getByRole("button", { name: "Wiederherstellen" })).toBeVisible();
});

test("Rechnungsentwurf: Kunden im Dialog anlegen speichert den Entwurf nicht mit (#1835)", async () => {
  // Gespeichert, danach eine Änderung: Ein Absenden des Entwurfs würde wirklich speichern
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Beratung");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("500");
  const speichern = page.getByRole("button", { name: "Speichern", exact: true });
  await speichern.click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  await expect(speichern).toBeDisabled();
  const id = page.url().split("/").pop()!;
  await bezeichnungFeld(page, 1).fill("Beratung geändert");
  await expect(speichern).toBeEnabled();

  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  try {
    const stand = async () => (await sql`select contact_id, updated_at from invoices where id = ${id}`)[0];
    const vorher = await stand();
    const dialog = page.getByRole("dialog", { name: "Neuen Kunden anlegen" });
    await neuenKontaktOeffnen(page);
    await dialog.getByLabel("Name oder Firma").fill("Dialogkunde Süd GmbH");
    await dialog.getByLabel("Ort").fill("Passau");
    const aufrufe = serverAufrufe(page);
    await dialog.getByRole("button", { name: "Kunden anlegen" }).click();
    await expect(dialog).toBeHidden();
    await aufrufe.fertig();
    // Der neue Kunde steht im Feld, die Änderung bleibt ungespeichert
    await expect(page.getByRole("combobox", { name: "Kunde", exact: true })).toHaveValue("Dialogkunde Süd GmbH · Passau");
    await expect(bezeichnungFeld(page, 1)).toHaveValue("Beratung geändert");
    await expect(speichern).toBeEnabled();
    expect(await stand()).toEqual(vorher);
  } finally {
    await sql.end();
  }

  // Den Entwurf löschen und den Kunden archivieren, damit die folgenden Tests mit den bisherigen Kunden rechnen
  await editorMenue(page, "Entwurf löschen");
  await bestaetigen(page, "Entwurf löschen");
  await expect(page).toHaveURL(/\/rechnungen(?:\?.*)?$/);
  await go("/kontakte");
  await page.getByRole("link", { name: /Dialogkunde Süd GmbH/ }).click();
  await page.getByRole("button", { name: "Archivieren" }).click();
  await expect(page.getByRole("button", { name: "Wiederherstellen" })).toBeVisible();
});

test("Kontakt: Schnellanlage und Bearbeiten speichern auch zugeklappte Weitere Angaben, ungeänderte bleiben (#1253)", async () => {
  await go("/rechnungen/neu");
  const dialog = page.getByRole("dialog", { name: "Neuen Kunden anlegen" });
  await neuenKontaktOeffnen(page);
  await dialog.getByLabel("Name oder Firma").fill("Dialog Amt");
  await dialog.getByText("Weitere Angaben").click();
  await dialog.getByLabel("DATEV-Debitor").fill("10077");
  await dialog.getByLabel("Stundensatz (€, optional)").fill("95,50");
  await dialog.getByLabel("Leitweg-ID").fill("991-01234-44");
  await dialog.getByLabel("Standardformat für Rechnungen").selectOption("xrechnung-ubl");
  await dialog.getByRole("combobox", { name: /^Skonto/ }).selectOption("eigen");
  await dialog.getByRole("button", { name: "Skontostufe hinzufügen" }).click();
  await dialog.getByLabel("Stufe 1: Skonto in %").fill("2,5");
  await dialog.getByLabel("Stufe 1: Frist in Tagen").fill("10");
  await dialog.getByText("Weitere Angaben").click();
  await expect(dialog.locator("details.weitere-angaben")).toHaveJSProperty("open", false);
  await dialog.getByRole("button", { name: "Kunden anlegen" }).click();
  await expect(dialog).toBeHidden();

  await go("/kontakte");
  await page.getByRole("link", { name: /Dialog Amt/ }).click();
  const bereich = page.locator("details.weitere-angaben");
  await expect(bereich.locator("summary")).toContainText("DATEV-Debitor 10077 · Stundensatz 95,50 € · Leitweg-ID gesetzt");
  await expect(bereich.locator("summary")).toContainText("Skonto 2,50 % in 10 Tagen");
  // Nur den Namen ändern, Bereich bleibt zu
  await page.getByLabel("Name oder Firma").fill("Dialog Amt Nord");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Version 2", { exact: true })).toBeVisible();
  await weitereAngabenOeffnen(page);
  await expect(page.getByLabel("DATEV-Debitor")).toHaveValue("10077");
  await expect(page.getByLabel("Stundensatz (€, optional)")).toHaveValue("95,50");
  await expect(page.getByLabel("Leitweg-ID")).toHaveValue("991-01234-44");
  await expect(page.getByLabel("Standardformat für Rechnungen")).toHaveValue("xrechnung-ubl");
  await expect(page.getByLabel("Stufe 1: Skonto in %")).toHaveValue("2,50");
  await page.getByRole("button", { name: "Archivieren" }).click();
  await expect(page.getByRole("button", { name: "Wiederherstellen" })).toBeVisible();
});

test("Abweichender Zahlungsempfänger: prüfen, im Entwurf behalten und wieder entfernen (#1966)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await bezeichnungFeld(page, 1).fill("Beratungsleistung");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100");
  const section = await editorAbschnittOeffnen(page, "Zahlung");
  const toggle = section.getByRole("checkbox", { name: "Abweichender Zahlungsempfänger" });
  const name = section.getByLabel("Name des Zahlungsempfängers");
  const iban = section.getByLabel("IBAN des Zahlungsempfängers");
  const kontoinhaber = section.getByLabel("Kontoinhaber des Zahlungskontos (optional)");
  const vermerk = section.getByLabel("Abtretungsvermerk");
  const speichern = page.getByRole("button", { name: "Speichern", exact: true });
  const text = "Die Forderung ist an Muster Factoring abgetreten.";
  const vorschau = page.getByLabel("Vorschau der Rechnung");

  await expect(toggle).not.toBeChecked();
  await toggle.focus();
  await page.keyboard.press("Space");
  await erwartenValidierung();
  await name.fill("Muster Factoring GmbH");
  await iban.fill("DE88370400440532013000");
  await kontoinhaber.fill("Muster Factoring Zahlstelle");
  await vermerk.fill(text);
  await speichern.click();
  await expect(iban).toBeFocused();
  await expect(iban).toHaveAccessibleDescription(/gültige IBAN/);
  await iban.fill("DE89370400440532013000");
  await expect(vorschau).toContainText(text);
  await speichern.click();
  await expect(page).toHaveURL(/\/rechnungen\/[0-9a-f-]{36}$/);

  await go(new URL(page.url()).pathname);
  await editorAbschnittOeffnen(page, "Zahlung");
  await expect(toggle).toBeChecked();
  await expect(name).toHaveValue("Muster Factoring GmbH");
  await expect(iban).toHaveValue("DE89 3704 0044 0532 0130 00");
  await expect(kontoinhaber).toHaveValue("Muster Factoring Zahlstelle");
  await expect(vermerk).toHaveValue(text);

  await toggle.uncheck();
  await expect(vorschau).not.toContainText(text);
  await speichern.click();
  await expect(page.getByText("Entwurf gespeichert.")).toBeVisible();
  await go(new URL(page.url()).pathname);
  await editorAbschnittOeffnen(page, "Zahlung");
  await expect(toggle).not.toBeChecked();
  await expect(name).toHaveCount(0);

  async function erwartenValidierung() {
    await editorAbschnittKopf(page, "Zahlung").click();
    await speichern.click();
    await expect(name).toBeFocused();
    await expect(name).toHaveAccessibleDescription(/Namen des Zahlungsempfängers/);
    await expect(page).toHaveURL(/\/rechnungen\/neu$/);
  }
});

test("Teilleistung ohne Leistungsdatum: Entwurf speichern nennt das Feld (Review #974)", async () => {
  await go("/rechnungen/neu");
  await kundeWaehlen(page);
  await editorAbschnittOeffnen(page, "Rechnungsart, E-Rechnung und Sprache");
  await pickOption(page.getByLabel("Rechnungsart", { exact: true }), "Abschlagsrechnung");
  await page.getByRole("checkbox", { name: "Teilleistung bereits erbracht" }).check();
  await bezeichnungFeld(page, 1).fill("1. Abschlag");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("1000");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  // Bisher hielt der Browser über required an; mit noValidate nennt useSubmitCheck das Feld
  await expect(page.getByLabel("Leistung von", { exact: true })).toBeFocused();
  await expect(page.getByLabel("Leistung von", { exact: true })).toHaveAccessibleDescription(/Teilleistung/);
  await expect(page).toHaveURL(/\/rechnungen\/neu$/);
});

test("Festschreiben ohne Kunden nennt den Kunden am Feld statt der Rückfrage (Review #974)", async () => {
  await go("/rechnungen/neu");
  await bezeichnungFeld(page, 1).fill("Beratung");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100");
  await page.locator(".main > .page-head").getByRole("button", { name: "Festschreiben" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Kunde", exact: true })).toBeFocused();
  await expect(page.getByRole("combobox", { name: "Kunde", exact: true })).toHaveAccessibleDescription("Wähle den Kunden.");
});

test("Entwurf speichern nennt bei einem anderen Fehler nicht den fehlenden Kunden, Festschreiben schon", async () => {
  await go("/rechnungen/neu");
  await bezeichnungFeld(page, 1).fill("Beratung");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100");
  await editorAbschnittOeffnen(page, "Zahlung");
  const ziel = page.getByLabel("Zahlungsziel in Tagen", { exact: true });
  await page.getByLabel("Rechnungsdatum", { exact: true }).fill("2026-12-10");
  await expect(ziel).toHaveAttribute("type", "number");
  await expect(ziel).toHaveAttribute("min", "0");
  await expect(ziel).toHaveAttribute("max", "120");
  await expect(ziel).toHaveAttribute("step", "1");
  const vorschau = page.getByLabel("Vorschau der Rechnung");
  await ziel.fill("0");
  await expect(ziel).toHaveAccessibleDescription("fällig 10.12.2026");
  await expect(vorschau).toContainText("bis zum 10.12.2026");
  await ziel.fill("120");
  await expect(ziel).toHaveAccessibleDescription("fällig 09.04.2027");
  await expect(vorschau).toContainText("bis zum 09.04.2027");
  for (const wert of ["121", "-5", "1.5"]) {
    await ziel.fill(wert);
    await expect(ziel).toHaveAttribute("aria-invalid", "true");
    await expect(ziel).not.toHaveAccessibleDescription(/fällig/);
    await expect(ziel).toHaveAccessibleDescription("Ganze Tage von 0 bis 120.");
    await expect(vorschau).not.toContainText("Bitte überweisen");
  }
  await ziel.fill("14");
  await expect(ziel).toHaveAccessibleDescription("fällig 24.12.2026");
  await expect(vorschau).toContainText("bis zum 24.12.2026");
  // Die Überschrift des Abschnitts nennt Zahlungsart, Ziel und Fälligkeit, mit Komma getrennt (#355)
  await expect(editorAbschnittKopf(page, "Zahlung")).toContainText("Überweisung, 14 Tage, fällig 24.12.2026");
  await ziel.fill("200");
  // Über 120 Tage bleibt die Fälligkeit leer, statt auf das Rechnungsdatum zu springen (#2849)
  await expect(ziel).not.toHaveAccessibleDescription(/fällig/);
  const kunde = page.getByRole("combobox", { name: "Kunde", exact: true });
  // Ein Entwurf darf ohne Kunden gespeichert werden: der Kunde ist dabei kein Fehler, nur das Zahlungsziel
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(ziel).toBeFocused();
  await expect(ziel).toHaveAccessibleDescription(/ganzen Tagen von 0 bis 120/);
  await expect(kunde).not.toHaveAttribute("aria-invalid", "true");
  await expect(kunde).not.toHaveAccessibleDescription(/Wähle den Kunden/);
  // Festschreiben braucht den Kunden: jetzt steht er am Feld
  await page.locator(".main > .page-head").getByRole("button", { name: "Festschreiben" }).click();
  await expect(kunde).toHaveAccessibleDescription("Wähle den Kunden.");
  await expect(page).toHaveURL(/\/rechnungen\/neu$/);
});

test("Zahlungsziel mit unvollständiger negativer Zahl bleibt ungültig", async () => {
  await go("/rechnungen/neu");
  await bezeichnungFeld(page, 1).fill("Beratung");
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100");
  await editorAbschnittOeffnen(page, "Zahlung");
  const ziel = page.getByLabel("Zahlungsziel in Tagen", { exact: true });
  await ziel.fill("");
  await ziel.pressSequentially("-");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page).toHaveURL(/\/rechnungen\/neu$/);
  await expect(ziel).toBeFocused();
  await expect(ziel).toHaveAccessibleDescription(/ganzen Tagen von 0 bis 120/);
});

test("Seiten mit den Daten dieses Abschnitts ohne axe-Verstöße", async () => {
  await ohneAxeVerstoesse(page, ["/kontakte", "/rechnungen"]);
});

test("Keine Fehler im Browser", async () => {
  expect(pageErrors).toEqual([]);
});
