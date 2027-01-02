import { expect, type Page } from "@playwright/test";
import { kundeWaehlen, landWaehlen } from "./einrichtung.ts";
import { pickOption } from "./pick-option.ts";
import { TAX_TREATMENTS } from "@haben/core";
import { editorAbschnittOeffnen } from "./editor-abschnitte.ts";
import { hinweisErscheint, leerOhneAbstand } from "./hinweis-ansage.ts";
import { kombinationen } from "./nacht.ts";
import { bezeichnungFeld } from "./positionen.ts";
import { gehe, warteAufHydrierung } from "./warten.ts";
import { mitKonto } from "./konto-name.ts";

/** Die Umsatzsteuer steht im eingeklappten Abschnitt (#355): „Steuer und Währung“, in der Serie „Steuer“ */
async function steuerOeffnen(page: Page, route: string) {
  await editorAbschnittOeffnen(page, route.startsWith("/rechnungen/wiederkehrend") ? "Steuer" : "Steuer und Währung");
}

/** Im schmalen Raster steht das Sondergebiet vor dem ersten Datum (#3173). */
async function hinweisUnterKunde(page: Page) {
  const vorher = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 812 });
  const raster = page.locator(".editor-kopf-grid");
  await expect(raster).toHaveAttribute("data-breite", "schmal");
  const kunde = raster.locator(".ek-kunde");
  await expect(kunde.getByRole("combobox", { name: "Kunde", exact: true })).toHaveAccessibleDescription(/Kanarische Inseln/);
  const oben = (await kunde.boundingBox())!;
  const hinweis = (await raster.locator("#invoice-territory-hint").boundingBox())!;
  const datum = (await raster.locator(".ek-datum").first().boundingBox())!;
  expect(hinweis.y).toBeGreaterThanOrEqual(oben.y + oben.height);
  expect(hinweis.y + hinweis.height).toBeLessThanOrEqual(datum.y);
  await page.setViewportSize(vorher);
}

/** Die PLZ erklärt das Sondergebiet; die ausdrücklich gewählte Behandlung bleibt in beiden Editoren erhalten. */
export async function sondergebietePruefen(page: Page) {
  const name = `Inselhandel ${crypto.randomUUID().slice(0, 8)}`;
  const hint = page.getByText("Kanarische Inseln: umsatzsteuerlich Drittland. Anschrift und gewählte Umsatzsteuer-Behandlung prüfen. Anhand der PLZ erkannt.", {
    exact: true,
  });
  await gehe(page, "/kontakte/neu");
  await page.getByLabel("Name oder Firma").fill(name);
  await page.getByLabel("Straße und Hausnummer").fill("Beispielweg 7");
  await page.getByLabel("PLZ", { exact: true }).fill("38001");
  await page.getByLabel("Ort", { exact: true }).fill("Santa Cruz de Tenerife");
  // Der Hinweis erscheint in einer Live-Region, die leer schon dastand, damit der Screenreader ihn ansagt (#3156)
  const platz = page.getByRole("region", { name: "Anschrift", exact: true }).locator(":scope > .field-hint[aria-live]");
  await leerOhneAbstand(platz);
  await hinweisErscheint(platz, () => landWaehlen(page, "ES"), /Kanarische Inseln: umsatzsteuerlich Drittland/, [
    page.getByLabel("PLZ", { exact: true }),
    page.getByRole("combobox", { name: "Land", exact: true }),
  ]);
  await expect(hint).toBeVisible();
  await page.getByRole("button", { name: "Kontakt anlegen", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Versionen" })).toBeVisible();
  const contactUrl = new URL(page.url()).pathname;
  await expect(hint).toBeVisible();

  // Im Pull Request die Rechnung, in der Nacht jeder Editor (nacht.ts)
  for (const route of kombinationen(["/rechnungen/neu", "/angebote/neu"], (editor) => editor === "/rechnungen/neu")) {
    await gehe(page, route);
    await steuerOeffnen(page, route);
    const treatment = page.getByLabel("Umsatzsteuer", { exact: true });
    await pickOption(treatment, TAX_TREATMENTS.ig_lieferung.label);
    // Steht leer unter Kunde und Datum, bevor der Kunde im Sondergebiet gewählt ist (#3156)
    const platz = page.locator("#invoice-territory-hint");
    await leerOhneAbstand(platz);
    await hinweisErscheint(platz, () => kundeWaehlen(page, `${name} · Santa Cruz de Tenerife`), /Kanarische Inseln: umsatzsteuerlich Drittland/, [treatment]);
    await hinweisUnterKunde(page);
    // Der Hinweis betrifft die Anschrift: Er steht oben unter dem Kunden, nicht nur im aufgeklappten Abschnitt „Steuer“
    await expect(
      page.getByRole("region", { name: /^(Rechnungsdaten|Angebotsdaten)$/ }).getByText(/^Kanarische Inseln: umsatzsteuerlich Drittland/),
    ).toBeVisible();
    await expect(treatment).toHaveAccessibleDescription(/Kanarische Inseln: umsatzsteuerlich Drittland/);
    await expect(treatment).toHaveText(mitKonto(TAX_TREATMENTS.ig_lieferung.kurz));
    await bezeichnungFeld(page, 1).fill("Beispielware");
    await page.getByLabel("Menge Position 1", { exact: true }).fill("1");
    await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100,00");
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await page.waitForURL(/\/[0-9a-f-]{36}$/);
    const draftUrl = new URL(page.url()).pathname;
    await gehe(page, contactUrl);
    await page.getByLabel("PLZ", { exact: true }).fill("28001");
    await expect(hint).toHaveCount(0);
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await expect(page.getByText("Gespeichert. Die vorige Fassung bleibt als Version erhalten.")).toBeVisible();
    await gehe(page, draftUrl);
    await expect(treatment).toHaveText(mitKonto(TAX_TREATMENTS.ig_lieferung.kurz));
    await expect(page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/)).toHaveValue("100,00");
    await expect(hint).toHaveCount(0);
    await gehe(page, contactUrl);
    await page.getByLabel("PLZ", { exact: true }).fill("38001");
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await expect(page.getByText("Gespeichert. Die vorige Fassung bleibt als Version erhalten.")).toBeVisible();
    await gehe(page, draftUrl);
    await steuerOeffnen(page, route);
    await expect(hint).toBeVisible();
    await expect(treatment).toHaveText(mitKonto(TAX_TREATMENTS.ig_lieferung.kurz));
  }
}

/** Tatsächlicher Ort bleibt eine eigene Angabe und eine Adressänderung bestätigt keine ausländische Steuerbehandlung. */
export async function sondergebietsLeistungsortPruefen(page: Page) {
  const name = `Berliner Kunde ${crypto.randomUUID().slice(0, 8)}`;
  await gehe(page, "/kontakte/neu");
  await page.getByLabel("Name oder Firma").fill(name);
  await page.getByLabel("Straße und Hausnummer").fill("Beispielweg 7");
  await page.getByLabel("PLZ", { exact: true }).fill("10115");
  await page.getByLabel("Ort", { exact: true }).fill("Berlin");
  await page.getByRole("button", { name: "Kontakt anlegen", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Versionen" })).toBeVisible();
  // Im Pull Request die Rechnung, in der Nacht jeder Editor (nacht.ts)
  for (const route of kombinationen(["/rechnungen/neu", "/angebote/neu", "/rechnungen/wiederkehrend/neu"], (editor) => editor === "/rechnungen/neu")) {
    const series = route.includes("wiederkehrend");
    await gehe(page, route);
    await steuerOeffnen(page, route);
    await kundeWaehlen(page, `${name} · Berlin`);
    await pickOption(page.getByLabel("Umsatzsteuer", { exact: true }), TAX_TREATMENTS.drittland.label);
    const country = page.getByLabel("Land des tatsächlichen Leistungsorts");
    const postalCode = page.getByLabel("PLZ des tatsächlichen Leistungsorts (optional)");
    // Eine Auswahl wie die übrigen Felder der Steuer (#355), kein natives select mehr. Über den Namen, nicht die Rolle:
    // Nach dem Neuladen steht der Abschnitt zu, und den Text prüft der Test trotzdem
    const confirmation = page.getByLabel("Ausländische Umsatzsteuer", { exact: true });
    await expect(country).toHaveValue("");
    await country.fill("DE");
    await expect(postalCode).toHaveValue("");
    await postalCode.fill("27498");
    await expect(country).toHaveAccessibleDescription(/Helgoland: umsatzsteuerlich Drittland/);
    await expect(postalCode).toHaveAccessibleDescription(/Helgoland: umsatzsteuerlich Drittland/);
    await pickOption(confirmation, "Geprüft");
    await postalCode.fill("10115");
    await expect(confirmation).toHaveText("Noch nicht bestätigt");
    await postalCode.fill("27498");
    await pickOption(confirmation, "Geprüft");
    await country.fill("ES");
    await expect(confirmation).toHaveText("Noch nicht bestätigt");
    await expect(postalCode).toHaveValue("");
    await country.fill("DE");
    await postalCode.fill("27498");
    await pickOption(confirmation, "Geprüft");
    if (series) await page.getByLabel("Name der Vorlage", { exact: true }).fill(`Helgoland ${name}`);
    await bezeichnungFeld(page, 1).fill("Beispielleistung auf Helgoland");
    await page.getByLabel("Menge Position 1", { exact: true }).fill("1");
    await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100,00");
    await page.getByRole("button", { name: series ? "Vorlage anlegen" : "Speichern", exact: true }).click();
    await page.waitForURL(/\/[0-9a-f-]{36}$/);
    await page.reload();
    await warteAufHydrierung(page);
    await expect(country).toHaveValue("DE");
    await expect(postalCode).toHaveValue("27498");
    await expect(confirmation).toHaveText("Geprüft: keine ausländische Umsatzsteuer");
    await expect(page.getByLabel("Umsatzsteuer", { exact: true })).toHaveText(mitKonto(TAX_TREATMENTS.drittland.kurz));
  }
}

export async function manuelleSondergebietePruefen(page: Page) {
  const name = `Inselhandel ${crypto.randomUUID().slice(0, 8)}`;
  await gehe(page, "/kontakte/neu");
  await page.getByLabel("Name oder Firma").fill(name);
  const postalCode = page.getByLabel("PLZ", { exact: true });
  await postalCode.fill("27499");
  await page.getByLabel("Ort", { exact: true }).fill("Helgoland");
  await page.getByLabel("Umsatzsteuerliches Sondergebiet", { exact: true }).selectOption({ label: "Helgoland" });
  const bestaetigung = page.getByLabel("Sondergebiet bestätigen", { exact: true });
  const speichern = page.getByRole("button", { name: "Kontakt anlegen", exact: true });
  await speichern.click();
  await expect(bestaetigung).toBeFocused();
  await expect(bestaetigung).toHaveAttribute("aria-invalid", "true");
  await bestaetigung.selectOption("ja");
  await postalCode.fill("");
  await expect(bestaetigung).toHaveValue("");
  await postalCode.fill("27499");
  await bestaetigung.selectOption("ja");
  await speichern.click();
  await expect(page.getByRole("heading", { name: "Versionen" })).toBeVisible();
  await expect(bestaetigung).toHaveValue("ja");
  await expect(postalCode).toHaveAccessibleDescription(/Ausdrücklich angegeben und bestätigt/);

  // Im Pull Request die Rechnung, in der Nacht jeder Editor (nacht.ts)
  for (const route of kombinationen(["/rechnungen/neu", "/angebote/neu"], (editor) => editor === "/rechnungen/neu")) {
    await gehe(page, route);
    await steuerOeffnen(page, route);
    const treatment = page.getByLabel("Umsatzsteuer", { exact: true });
    await pickOption(treatment, TAX_TREATMENTS.drittland.label);
    await kundeWaehlen(page, `${name} · Helgoland`);
    await expect(treatment).toHaveAccessibleDescription(/Helgoland.*Ausdrücklich angegeben und bestätigt/);
    await expect(treatment).toHaveText(mitKonto(TAX_TREATMENTS.drittland.kurz));

    const land = page.getByLabel("Land des tatsächlichen Leistungsorts");
    const gebiet = page.getByLabel("Umsatzsteuerliches Sondergebiet des Leistungsorts");
    const auslaendischeUmsatzsteuer = page.getByLabel("Ausländische Umsatzsteuer", { exact: true });
    await land.fill("IT");
    await gebiet.selectOption({ label: "Luganer See (italienischer Teil)" });
    await expect(auslaendischeUmsatzsteuer).toHaveText("Noch nicht bestätigt");
    await pickOption(auslaendischeUmsatzsteuer, "Geprüft");
    await expect(land).toHaveAccessibleDescription(/Luganer See.*Ausdrücklich angegeben und bestätigt/);
    await gebiet.selectOption({ label: "Livigno / Trepalle" });
    await expect(auslaendischeUmsatzsteuer).toHaveText("Noch nicht bestätigt");
    await gebiet.selectOption({ label: "Luganer See (italienischer Teil)" });
    await pickOption(auslaendischeUmsatzsteuer, "Geprüft");

    await bezeichnungFeld(page, 1).fill("Beispielleistung am Luganer See");
    await page.getByLabel("Menge Position 1", { exact: true }).fill("1");
    await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill("100,00");
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await page.waitForURL(/\/[0-9a-f-]{36}$/);
    await page.reload();
    await warteAufHydrierung(page);
    await expect(gebiet).toHaveValue("luganer-see");
    await expect(auslaendischeUmsatzsteuer).toHaveText("Geprüft: keine ausländische Umsatzsteuer");
    await expect(land).toHaveAccessibleDescription(/Luganer See.*Ausdrücklich angegeben und bestätigt/);
  }
}
