import { expect, type Locator, type Page } from "@playwright/test";
import { currentDay, currentYear } from "./daten.ts";
import { axeVerstoesse, bestaetigen, editorMenue, faktenZeigen, kontaktAnlegen, kundeWaehlen } from "./einrichtung.ts";
import { editorAbschnittOeffnen } from "./editor-abschnitte.ts";
import { bezeichnungFeld } from "./positionen.ts";
import { gehe, warteAufSeite } from "./warten.ts";
import { pickOption } from "./pick-option.ts";

const CUSTOMER = { name: "Klintwerk Digital GmbH", street: "Werkstraße 8", zip: "24103", city: "Kiel" };
type Invoice = { number: string; path: string };

function receivablesKpi(page: Page): Locator {
  return page
    .locator(".card")
    .filter({ has: page.locator(".kpi-label").filter({ hasText: /^Offene Forderungen$/ }) })
    .locator(".kpi-value");
}

function position(page: Page, title: string, invoice: Invoice): Locator {
  return page
    .getByRole("region", { name: title, exact: true })
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: invoice.number, exact: true }) });
}

async function finalize(page: Page, title: "Abschlagsrechnung" | "Schlussrechnung"): Promise<Invoice> {
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  await page.getByRole("button", { name: "Festschreiben", exact: true }).click();
  await faktenZeigen(page, "Nummer", "Kunde", "Betrag");
  await bestaetigen(page, "Festschreiben");
  await expect(page.getByText(/Festgeschrieben/).first()).toBeVisible({ timeout: 30_000 });
  const heading = (await page.getByRole("heading", { level: 1 }).textContent()) ?? "";
  expect(heading).toMatch(new RegExp(`^${title} .+`));
  return { number: heading.slice(title.length).trim(), path: new URL(page.url()).pathname };
}

async function request(page: Page, price: string, description: string): Promise<Invoice> {
  await gehe(page, "/rechnungen/neu");
  await editorAbschnittOeffnen(page, "Rechnungsart, E-Rechnung und Sprache");
  await pickOption(page.getByLabel("Rechnungsart", { exact: true }), "Abschlagsrechnung");
  await kundeWaehlen(page, `${CUSTOMER.name} · ${CUSTOMER.city}`);
  await page.getByLabel("Rechnungsdatum", { exact: true }).fill(currentDay());
  await expect(page.getByRole("checkbox", { name: "Teilleistung bereits erbracht" })).not.toBeChecked();
  await bezeichnungFeld(page, 1).fill(description);
  await page.getByLabel("Menge Position 1").fill("1");
  await page.getByLabel(/Einzelpreis (?:netto |brutto )?Position 1/).fill(price);
  return finalize(page, "Abschlagsrechnung");
}

async function finalInvoice(page: Page, advance: Invoice): Promise<Invoice> {
  await gehe(page, advance.path);
  await page.getByRole("link", { name: "Schlussrechnung erstellen", exact: true }).click();
  await page.waitForURL(/\/rechnungen\/neu\?schluss=/);
  await warteAufSeite(page);
  await expect(page.getByLabel("Kunde", { exact: true })).toHaveValue(`${CUSTOMER.name} · ${CUSTOMER.city}`);
  const deduction = page.getByRole("checkbox", { name: `Abschlagsrechnung ${advance.number}` });
  await expect(deduction).toBeChecked();
  await page.getByLabel("Rechnungsdatum", { exact: true }).fill(currentDay());
  // Der Leistungszeitraum steht oben in den Rechnungsdaten (#355)
  await page.getByLabel("Leistung von", { exact: true }).fill(currentDay());
  for (const [nr, text, preis] of [
    [1, "Entwurf und Konzeption", "600,00"],
    [2, "Umsetzung", "310,00"],
    [3, "Abnahme", "100,00"],
  ] as const) {
    if (nr > 1) await page.getByRole("button", { name: "Position hinzufügen", exact: true }).click();
    await bezeichnungFeld(page, nr).fill(text);
    await page.getByLabel(`Menge Position ${nr}`).fill("1");
    await page.getByLabel(`Einzelpreis netto Position ${nr}`).fill(preis);
  }
  await page.getByLabel("Rabatt Position 2, Prozent oder Betrag").fill("10");
  await page.getByRole("button", { name: "Mehr zu Position 3" }).click();
  await page.getByRole("menuitem", { name: "Überschrift darüber einfügen" }).click();
  await page.getByLabel("Überschrift über Position 3", { exact: true }).fill("Abschluss");
  await page.getByLabel("Positionen nach Überschriften nummerieren (1, 2.1, 2.2)").check();
  return finalize(page, "Schlussrechnung");
}

/** #3222: Der Abschlag steht nur im Rest der Schlussrechnung. Der Entwurf bleibt bis zum Speichern bearbeitbar. */
async function korrekturPruefen(page: Page, schluss: Invoice) {
  const anlegen = page.getByRole("button", { name: "Rechnungskorrektur anlegen" });
  await expect(anlegen).toHaveAccessibleDescription(/Die Abschläge bleiben abgezogen/);
  await anlegen.click();
  const zeile = await korrekturZeilen(page, schluss);
  const zuViel = page.getByText(/Die Korrektur überschreitet den Rechnungsrest um/);
  await expect(zeile("Schlussrechnung nach Abschlägen")).toHaveText("833,00 €");
  await expect(zuViel).toContainText("357,00 € brutto");
  for (const nr of ["3.1", "2"]) await page.getByRole("button", { name: `Position ${nr} entfernen`, exact: true }).click();
  const preis = page.getByLabel("Einzelpreis netto Position 1");
  await preis.fill("-701,00");
  await expect(zuViel).toContainText("1,19 € brutto");
  await preis.fill("-200,00");
  await expect(zuViel).toHaveCount(0);
  await expect(zeile("Diese Korrektur")).toHaveText("-238,00 €");
  await expect(zeile("Verbleibender Rechnungsbetrag")).toHaveText("595,00 €");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByText("Entwurf gespeichert.", { exact: true })).toBeVisible();
  await expect(zeile("Verbleibender Rechnungsbetrag")).toHaveText("595,00 €");
  await expect(page.getByLabel("Vorschau der Rechnung")).not.toContainText("Abzüglich Abschlagsrechnung");
  await entwurfLoeschen(page);
}

async function entwurfLoeschen(page: Page) {
  await editorMenue(page, "Entwurf löschen");
  await bestaetigen(page, "Entwurf löschen");
  await page.waitForURL(/\/rechnungen$/);
}

async function korrekturZeilen(page: Page, schluss: Invoice) {
  await page.waitForURL((url) => url.pathname !== schluss.path && /\/rechnungen\/[0-9a-f-]{36}$/.test(url.pathname));
  await warteAufSeite(page);
  const rest = page.getByRole("table", { name: "Stand der Schlussrechnung in Bruttobeträgen" });
  const zeile = (name: string) => rest.getByRole("row").filter({ hasText: name }).getByRole("cell");
  return zeile;
}

/** #3229: Am Desktop per Tastatur, am Handy über die sichtbaren Schaltflächen; `entwurfPruefen` prüft den Entwurf danach. */
async function korrekturWeg(page: Page, schluss: Invoice, tastatur: boolean, rest: boolean, entwurfPruefen = true) {
  await gehe(page, schluss.path);
  const pfeil = page.getByRole("button", { name: "Weitere Korrekturmöglichkeiten" });
  const punkt = page.getByRole("menuitem", { name: rest ? /Gesamten Restbetrag korrigieren/ : "Positionen auswählen" });
  if (tastatur) {
    await pfeil.press(rest ? "ArrowUp" : "ArrowDown");
    await expect(punkt).toBeFocused();
  } else await pfeil.click();
  if (rest) await expect(punkt).toContainText("833,00 € brutto");
  if (tastatur) await page.keyboard.press("Enter");
  else await punkt.click();
  if (!rest) {
    const dialog = page.getByRole("dialog", { name: "Positionen auswählen" });
    const entwurf = dialog.getByRole("button", { name: "Entwurf anlegen" });
    await expect(entwurf).toBeDisabled();
    await expect(dialog.getByRole("checkbox")).toHaveCount(3);
    await expect(dialog.getByRole("checkbox").last()).toHaveAccessibleName(/^3\.1\. Abnahme/);
    expect(await axeVerstoesse(page)).toEqual([]);
    for (const name of ["Umsetzung", "Abnahme"]) {
      const zeile = dialog.getByRole("checkbox", { name });
      if (tastatur) await zeile.press("Space");
      else await zeile.check();
    }
    await expect(dialog.getByRole("status")).toHaveText("2 von 3 ausgewählt");
    if (tastatur) await entwurf.press("Enter");
    else await entwurf.click();
  }
  const zeile = await korrekturZeilen(page, schluss);
  await expect(zeile("Diese Korrektur")).toHaveText(rest ? "-833,00 €" : "-476,00 €");
  await expect(zeile("Verbleibender Rechnungsbetrag")).toHaveText(rest ? "0,00 €" : "357,00 €");
  if (tastatur && entwurfPruefen) {
    const preis = page.getByLabel("Einzelpreis netto Position 1");
    await expect(preis).toHaveValue(rest ? "-700,00" : "-310,00");
    await expect(preis).toBeEditable();
    if (!rest) {
      await expect(bezeichnungFeld(page, 1)).toHaveValue("Umsetzung");
      const rabatt = page.getByLabel("Rabatt Position 1, Prozent oder Betrag");
      await expect(rabatt).toHaveValue("10,00");
      await preis.fill("-210,00");
      await expect(zeile("Diese Korrektur")).toHaveText("-357,00 €");
      await page.getByRole("button", { name: "Speichern", exact: true }).click();
      await expect(page.getByText("Entwurf gespeichert.", { exact: true })).toBeVisible();
      await page.reload();
      await warteAufSeite(page);
      await expect(preis).toHaveValue("-210,00");
      await expect(rabatt).toHaveValue("10,00");
      await expect(zeile("Diese Korrektur")).toHaveText("-357,00 €");
      await expect(bezeichnungFeld(page, "2.1")).toHaveValue("Abnahme");
      await expect(bezeichnungFeld(page, 3)).toHaveCount(0);
    }
  }
  await entwurfLoeschen(page);
}

async function auswahlPruefen(page: Page, schluss: Invoice) {
  const vorher = { viewport: page.viewportSize(), modus: await page.evaluate(() => localStorage.getItem("haben-modus")) };
  try {
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 812 });
      for (const modus of ["hell", "dunkel"]) {
        // Vom Modus hängt nur axe im Dialog ab; dunkel wiederholt Rest und Speichern nicht
        const hell = modus === "hell";
        await page.evaluate((wert) => localStorage.setItem("haben-modus", wert), modus);
        await korrekturWeg(page, schluss, width === 1280, false, hell);
        await expect(page.locator("html")).toHaveAttribute("data-mode", hell ? "light" : "dark");
        if (hell) await korrekturWeg(page, schluss, width === 1280, true);
      }
    }
  } finally {
    if (vorher.viewport) await page.setViewportSize(vorher.viewport);
    await page.evaluate((modus) => {
      if (modus === null) localStorage.removeItem("haben-modus");
      else localStorage.setItem("haben-modus", modus);
    }, vorher.modus);
  }
}

async function cancelFinalInvoice(page: Page, invoice: Invoice): Promise<void> {
  await gehe(page, invoice.path);
  await page.getByRole("button", { name: "Stornieren", exact: true }).click();
  await faktenZeigen(page, "Nummer", "Kunde", "Betrag");
  await bestaetigen(page, "Stornieren");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Stornorechnung /, { timeout: 30_000 });
}

async function outstandingClaims(page: Page, advance: Invoice, final: Invoice, newRequest: Invoice): Promise<void> {
  const claims = page.getByRole("region", { name: "Offene Forderungen", exact: true });
  const requests = page.getByRole("region", { name: "Offene Anzahlungsanforderungen", exact: true });
  await expect(position(page, "Offene Forderungen", advance)).toContainText("357,00");
  const earned = position(page, "Offene Forderungen", final);
  await expect(earned).toContainText(CUSTOMER.name);
  await expect(earned).toContainText("833,00");
  await expect(earned).toContainText("Ersatzrechnung offen");
  await expect(earned.getByRole("link", { name: final.number, exact: true })).toHaveAttribute("href", final.path);
  await expect(position(page, "Offene Anzahlungsanforderungen", newRequest)).toContainText("59,50");
  await expect(requests.getByRole("link", { name: advance.number, exact: true })).toHaveCount(0);
  await expect(claims.getByRole("link", { name: newRequest.number, exact: true })).toHaveCount(0);
}

async function checkReports(page: Page, advance: Invoice, final: Invoice, newRequest: Invoice): Promise<void> {
  const previous = page.viewportSize();
  try {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await gehe(page, `/auswertungen?jahr=${currentYear()}`);
      await outstandingClaims(page, advance, final, newRequest);
      expect(await axeVerstoesse(page), `Anzahlungs-OPOS bei ${width} px`).toEqual([]);
      if (width === 390) {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, "Offene Posten sind am Handy nicht breiter als die Seite").toBeLessThanOrEqual(1);
      }
    }
    await position(page, "Offene Forderungen", final).getByRole("link", { name: final.number, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${final.path}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Schlussrechnung ${final.number}`);
  } finally {
    if (previous) await page.setViewportSize(previous);
  }
}

/** Eigene Belege im bestehenden GmbH-Durchlauf; keine Zahlungen oder Änderungen an dessen bisherigen Belegen. */
export async function anzahlungsbilanzPruefen(page: Page): Promise<void> {
  await kontaktAnlegen(page, CUSTOMER);
  await gehe(page, `/auswertungen?jahr=${currentYear()}`);
  const before = (await receivablesKpi(page).textContent()) ?? "";
  const advance = await request(page, "300,00", "Anzahlung Projekt Klintwerk vor Leistung");
  await gehe(page, `/auswertungen?jahr=${currentYear()}`);
  await expect(page.getByRole("region", { name: "Offene Anzahlungsanforderungen", exact: true })).toBeVisible();
  await expect(position(page, "Offene Anzahlungsanforderungen", advance)).toContainText("357,00");
  await expect(page.getByRole("region", { name: "Offene Forderungen", exact: true }).getByRole("link", { name: advance.number, exact: true })).toHaveCount(0);
  await expect(receivablesKpi(page)).toHaveText(before);
  const final = await finalInvoice(page, advance);
  await korrekturPruefen(page, final);
  await auswahlPruefen(page, final);
  await cancelFinalInvoice(page, final);
  const newRequest = await request(page, "50,00", "Anzahlung weiteres Klintwerk-Projekt vor Leistung");
  await checkReports(page, advance, final, newRequest);
}
