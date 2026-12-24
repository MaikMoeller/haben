import { ASSET_METHODS, TAX_TREATMENTS } from "@haben/core";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { SESSION, YEAR } from "./daten.ts";
import { editorAbschnittOeffnen } from "./editor-abschnitte.ts";
import { hinweisErscheint, hinweisPlatz, leerOhneAbstand } from "./hinweis-ansage.ts";
import { pickOption } from "./pick-option.ts";
import { gehe, warteAufHydrierung } from "./warten.ts";

// #3173: Die Hinweise ändern sich im schon vorhandenen Knoten. Ein echter Screenreader ist dafür weiterhin die Gegenprobe.
test.use({ storageState: SESSION });

test("Abschreibung verweist nur auf die Erklärung der gewählten Methode", async ({ page }) => {
  await gehe(page, "/anlagen/neu");
  const methode = page.getByRole("combobox", { name: "Abschreibung", exact: true });
  const platz = page.locator("#method-hint");
  await expect(methode).toHaveAttribute("aria-describedby", "asset-depreciation-hint");
  await leerOhneAbstand(platz);
  await hinweisErscheint(platz, () => pickOption(methode, ASSET_METHODS.gwg), /geringwertiges Wirtschaftsgut/, [methode]);
  await pickOption(methode, ASSET_METHODS.sammelposten);
  await expect(platz).toHaveAttribute("data-e2e-vorher", "");
  await expect(methode).toHaveAccessibleDescription(/über fünf Jahre/);
  await pickOption(methode, ASSET_METHODS.linear);
  await expect(platz).toBeEmpty();
  await expect(methode).toHaveAttribute("aria-describedby", "asset-depreciation-hint");
});

test("Abgang erklärt die Wahl am Datum und an der Art des Abgangs", async ({ page }) => {
  await gehe(page, "/anlagen/neu");
  const datum = page.getByRole("textbox", { name: /^Abgang/ });
  const platz = page.locator("#disposal-hint");
  await expect(datum).toHaveAccessibleDescription(/Restbuchwert in die Ausgaben/);
  await leerOhneAbstand(platz);
  await hinweisErscheint(platz, () => datum.fill(`${YEAR}-10-15`), /Einen Verkauf stellst du als Rechnung/, []);
  const art = page.getByRole("group", { name: "Art des Abgangs" });
  await art.getByLabel("Entnahme ins Privatvermögen").check();
  await expect(platz).toHaveAttribute("data-e2e-vorher", "");
  await expect(platz).toContainText("Der Entnahmewert zählt");
  for (const feld of [datum, art]) await expect(feld).toHaveAccessibleDescription(/Der Entnahmewert zählt/);
  await art.getByLabel("Verkauf oder Verschrottung").check();
  await expect(art).toHaveAccessibleDescription(/Restbuchwert in die Ausgaben/);
});

test("Lohn bietet keine interne Abrechnung für sozialversicherungspflichtig Beschäftigte an", async ({ page }) => {
  await gehe(page, "/lohn/mitarbeiter/neu");
  const art = page.getByLabel("Art der Beschäftigung");
  await expect(art.getByRole("option", { name: /Sozialversicherungspflichtig/ })).toHaveCount(0);
  await art.selectOption("minijob");
  await expect(page.getByLabel("Personengruppe")).toBeVisible();
  await expect(page.getByLabel("Betriebsnummer der Krankenkasse")).toHaveCount(0);
  await expect(page.getByLabel("Arbeitgeber nimmt am U1-Verfahren teil")).toBeVisible();
});

test("Ohne eigene Fußzeile erfährt man am Kästchen, was auf dem Blatt steht", async ({ page }) => {
  await gehe(page, "/einstellungen?bereich=gestaltung");
  const eigene = page.getByLabel("Eigene Fußzeile");
  const platz = page.locator("#footer-own-hint");
  await eigene.check();
  await expect(eigene).not.toHaveAttribute("aria-describedby");
  await leerOhneAbstand(platz);
  await hinweisErscheint(platz, () => eigene.uncheck(), /Haben setzt die Fußzeile aus den Firmendaten zusammen/, [eigene]);
});

test("Umsatzsteuer nennt die noch fehlende Bestätigung und entfernt sie beim Wechsel", async ({ page }) => {
  await gehe(page, "/rechnungen/neu");
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  const steuer = page.getByLabel("Umsatzsteuer", { exact: true });
  const platz = page.locator(".field-errors[aria-live]");
  await leerOhneAbstand(platz);
  await hinweisErscheint(platz, () => pickOption(steuer, TAX_TREATMENTS.eu_sonstige.label), /Für die sonstige EU-Leistung bitte/, [steuer]);
  await expect(steuer).toHaveAccessibleDescription(/Kein B2B-Reverse-Charge/);
  await pickOption(steuer, TAX_TREATMENTS.regulaer.label);
  await expect(platz).toBeEmpty();
  // „Regulär“ hat einen Hinweis (#3407): Er allein beschreibt das Feld, die Meldung ist weg
  await expect(steuer).toHaveAccessibleDescription(/^19 % oder 7 % nach § 12 Abs\. 1 und 2 UStG\..*Haben meldet sie in Kz 87\.$/);
});

test("Nach einem gescheiterten Speichern wird auch das erste Problem der neuen Steuerwahl angesagt", async ({ page }) => {
  await gehe(page, "/rechnungen/neu");
  await page.getByLabel("Menge Position 1").fill("2");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.locator('[aria-invalid="true"]').first()).toBeVisible();
  await editorAbschnittOeffnen(page, "Steuer und Währung");
  const steuer = page.getByLabel("Umsatzsteuer", { exact: true });
  const platz = page.locator(".field").filter({ has: steuer }).locator(':scope > [id$="-error"][aria-live]');
  await leerOhneAbstand(platz);
  const problem = /Für die sonstige EU-Leistung bitte/;
  await hinweisErscheint(platz, () => pickOption(steuer, TAX_TREATMENTS.eu_sonstige.label), problem, [steuer]);
  await expect(steuer).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator('[aria-live="polite"]').filter({ hasText: problem })).toHaveCount(1);
});

test("Der Kundensatz steht erst nach der Wahl des Kunden am Stundensatz", async ({ page }) => {
  await gehe(page, "/leistungen");
  await page.locator(".page-head").getByRole("button", { name: "Neuer Eintrag" }).click();
  const formular = page.getByRole("form", { name: "Neuer Eintrag" });
  const satz = page.getByLabel("Stundensatz (€, optional)", { exact: true });
  const kunde = formular.getByLabel("Kunde");
  await expect(satz).not.toHaveAttribute("aria-describedby");
  await hinweisErscheint(hinweisPlatz(satz), () => kunde.selectOption({ index: 1 }).then(() => undefined), /Stundensatz/, [satz]);
});

test("Eine Auswahl behält die erste Wahl nach der Meldung „fehlt“ (#3857)", async ({ page }) => {
  await gehe(page, "/leistungen");
  await page.locator(".page-head").getByRole("button", { name: "Neuer Eintrag" }).click();
  const formular = page.getByRole("form", { name: "Neuer Eintrag" });
  const kunde = formular.getByLabel("Kunde");
  await formular.getByRole("button", { name: "Anlegen" }).click();
  await expect(kunde).toHaveAccessibleDescription("Kunde fehlt.");
  // Eine Taste statt selectOption: Nur bei einer echten Eingabe zeichnet Redact zwischen input und change neu
  const erster = kunde.locator("option:not([disabled])").first();
  await kunde.press(((await erster.textContent()) ?? "").trim().slice(0, 1));
  await expect(kunde).not.toHaveValue("");
  await expect(kunde).toHaveAccessibleDescription("");
});

test("Eine vor der Hydration gewählte Rolle bleibt am Kontakt, wenn danach getippt wird (#3857)", async ({ page }) => {
  // Langsames Netz: Das Formular vom Server ist bedienbar, bevor die Skripte da sind
  const skripte = Promise.withResolvers<void>();
  await page.route(/\.js(\?|$)/, async (route) => {
    await skripte.promise;
    await route.continue();
  });
  await page.goto("/kontakte/neu", { waitUntil: "commit" });
  const lieferant = page.getByLabel("Lieferant", { exact: true });
  await lieferant.click();
  await expect(lieferant).toBeChecked();
  skripte.resolve();
  await warteAufHydrierung(page);
  await page.getByLabel("Name oder Firma").fill("Langsames Netz GmbH");
  await expect(lieferant).toBeChecked();
});

test("Die Einstellungen verwenden aria-label nur an Elementen, die einen Namen tragen dürfen", async ({ page }) => {
  await gehe(page, "/einstellungen");
  const { violations, incomplete } = await new AxeBuilder({ page }).withRules(["aria-prohibited-attr"]).analyze();
  expect([...violations, ...incomplete].flatMap((befund) => befund.nodes.map((node) => node.target))).toEqual([]);
  // Der umgebende Bereich darf auch nicht denselben Namen wie die Karte tragen.
  await gehe(page, "/einstellungen?bereich=konten");
  await expect(page.getByRole("region", { name: "Eigene Konten", exact: true })).toHaveCount(1);
});

test("Die Wahl von e.K. erklärt die Vorgabe für die Einkunftsart", async ({ page }) => {
  await gehe(page, "/einstellungen");
  const rechtsform = page.getByLabel("Rechtsform", { exact: true });
  const art = page.getByLabel("Einkunftsart", { exact: true });
  await art.selectOption("selbstaendig");
  const hinweis = page.locator("#rechtsform-ek-hint");
  await hinweisErscheint(hinweis, () => rechtsform.selectOption("ek").then(() => undefined), /Einkunftsart.*Gewerbebetrieb/, [rechtsform, art]);
  await expect(art).toHaveValue("gewerbe");
  await rechtsform.selectOption("einzelunternehmen");
  await expect(art).not.toHaveAccessibleDescription(/Gewerbebetrieb/);
});
