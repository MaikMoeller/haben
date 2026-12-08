import { expect, type Page, test } from "@playwright/test";
import { abzugEinspielen } from "./abzug.ts";
import { axeVerstoesse, bestaetigen, CUSTOMERS, editorMenue, enterFreeText, kundeWaehlen } from "./einrichtung.ts";
import { pickOption } from "./pick-option.ts";
import { gehe, warteAufHydrierung } from "./warten.ts";

/** Positionskopien in den drei Editoren, mit eigenem Server und dem Abzug aus rechnungen.spec.ts. */
let sitzung: string;
let page: Page;
test.describe.configure({ mode: "serial" });
test.beforeAll(async ({ browser }) => {
  sitzung = await abzugEinspielen("rechnungen", "rechnungen-positionen");
  page = await browser.newPage({ storageState: sitzung });
});
test.afterAll(async () => {
  await page?.context().close();
});

const positionen = (page: Page) => page.getByRole("region", { name: "Positionen", exact: true });
const beschreibung = (page: Page, nr: string) => positionen(page).getByLabel(`Bezeichnung Position ${nr}`, { exact: true });
const preis = (page: Page, nr: string) => positionen(page).getByLabel(new RegExp(`^Einzelpreis (?:netto |brutto )?Position ${nr} in Euro$`));
const menue = (page: Page, nr: string) => positionen(page).getByRole("button", { name: `Mehr zu Position ${nr}`, exact: true });

async function kopieren(page: Page, nr: string) {
  await menue(page, nr).click();
  await page.getByRole("menuitem", { name: "Duplizieren", exact: true }).click();
}

test("Angebot: Hauptposition und Alternative getrennt kopieren, Summe und Nummern prüfen", async () => {
  await gehe(page, "/angebote/neu");
  await beschreibung(page, "1").fill("Beratung");
  await preis(page, "1").fill("100,00");
  await page.getByRole("button", { name: "Alternative hinzufügen zu Position 1" }).click();
  await beschreibung(page, "1a").fill("Beratung vor Ort");
  await preis(page, "1a").fill("150,00");

  await kopieren(page, "1");
  await expect(beschreibung(page, "2")).toHaveValue("Beratung");
  await expect(beschreibung(page, "1a")).toHaveValue("Beratung vor Ort");
  await kopieren(page, "1a");
  await expect(beschreibung(page, "1b")).toHaveValue("Beratung vor Ort");
  await expect(positionen(page).getByText("Alternative", { exact: true })).toHaveCount(2);
  await expect(positionen(page).locator(".summen-gesamt")).toContainText(/238,00\s*€/);
});

test("Rechnung: eine Position kopieren, unabhängig bearbeiten und als Entwurf speichern", async () => {
  await gehe(page, "/rechnungen/neu");
  await kundeWaehlen(page, `${CUSTOMERS[0]!.name} · ${CUSTOMERS[0]!.city}`);
  await beschreibung(page, "1").fill("Wartung");
  await positionen(page).getByLabel("Artikelnummer Position 1 (optional)").fill("W-42");
  await positionen(page).getByLabel("Menge Position 1").fill("2,5");
  await preis(page, "1").fill("120,00");
  await pickOption(positionen(page).getByLabel("Einheit Position 1", { exact: true }), "Std.");
  await pickOption(positionen(page).getByLabel("Steuersatz Position 1", { exact: true }), "7 %");
  await page.getByRole("button", { name: "Beschreibung ergänzen zu Position 1" }).click();
  await positionen(page).getByLabel("Beschreibung zu Position 1 (optional)").fill("Fernwartung\nund Bericht");
  await positionen(page).getByLabel("Rabatt Position 1, Prozent oder Betrag").fill("10 %");

  await menue(page, "1").click();
  await page.getByRole("menuitem", { name: "Überschrift darüber einfügen" }).click();
  await positionen(page).getByLabel("Überschrift über Position 1", { exact: true }).fill("Service");
  await menue(page, "1").click();
  await page.getByRole("menuitem", { name: "Zwischensumme darunter einfügen" }).click();
  await kopieren(page, "1");
  await expect(positionen(page).getByRole("textbox", { name: /Überschrift über Position/ })).toHaveCount(1);
  await expect(positionen(page).locator(".line-subtotal")).toHaveText(/Zwischensumme\s*270,00\s*€/);
  await expect(beschreibung(page, "2")).toHaveValue("Wartung");
  await expect(positionen(page).getByLabel("Artikelnummer Position 2 (optional)")).toHaveValue("W-42");
  await expect(positionen(page).getByLabel("Menge Position 2")).toHaveValue("2,5");
  await expect(preis(page, "2")).toHaveValue("120,00");
  await expect(positionen(page).getByLabel("Einheit Position 2", { exact: true })).toHaveText("Std.");
  await expect(positionen(page).getByLabel("Steuersatz Position 2", { exact: true })).toHaveText("7 %");
  await expect(positionen(page).getByLabel("Beschreibung zu Position 2 (optional)")).toHaveValue("Fernwartung\nund Bericht");
  await expect(positionen(page).getByLabel("Rabatt Position 2, Prozent oder Betrag")).toHaveValue("10 %");
  await expect(positionen(page).locator(".line-net-value")).toHaveText([/270,00\s*€/, /270,00\s*€/]);

  await beschreibung(page, "2").fill("Wartung vor Ort");
  await expect(beschreibung(page, "1")).toHaveValue("Wartung");
  await kopieren(page, "2");
  await positionen(page).getByRole("button", { name: "Position 3 entfernen" }).click();
  await expect(beschreibung(page, "3")).toHaveCount(0);
  await expect(positionen(page).locator(".line-subtotal")).toHaveText(/Zwischensumme\s*270,00\s*€/);

  const serverFunktion = /\/_serverFn\//;
  const antwort = Promise.withResolvers<void>();
  await page.route(serverFunktion, async (route) => {
    if (route.request().method() === "POST") await antwort.promise;
    await route.fallback();
  });
  try {
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await expect(menue(page, "1")).toBeDisabled();
  } finally {
    antwort.resolve();
  }
  await page.waitForURL(/\/rechnungen\/[0-9a-f-]{36}$/);
  await page.unroute(serverFunktion);
  await page.reload();
  await warteAufHydrierung(page);
  await expect(beschreibung(page, "1")).toHaveValue("Wartung");
  await expect(beschreibung(page, "2")).toHaveValue("Wartung vor Ort");
  await editorMenue(page, "Entwurf löschen");
  await bestaetigen(page, "Entwurf löschen");
  await page.waitForURL(/\/rechnungen(?:\?|$)/);
});

test("Wiederkehrende Rechnung: Menü am Handy per Tastatur und Touch bedienen", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, storageState: sitzung, viewport: { width: 375, height: 812 }, hasTouch: true });
  try {
    const page = await context.newPage();
    await gehe(page, "/rechnungen/wiederkehrend/neu");
    await enterFreeText(beschreibung(page, "1"), "Monatliche Wartung");
    await preis(page, "1").fill("80,00");
    await menue(page, "1").press("Enter");
    const aktion = page.getByRole("menuitem", { name: "Duplizieren", exact: true });
    await expect(aktion).toBeFocused();
    expect(await axeVerstoesse(page, ["aria-required-children", "aria-required-parent", "button-name"])).toEqual([]);
    await aktion.press("Enter");
    await expect(menue(page, "1")).toBeFocused();
    await expect(beschreibung(page, "2")).toHaveValue("Monatliche Wartung");
    await expect(preis(page, "2")).toHaveValue("80,00");

    await menue(page, "2").tap();
    await aktion.tap();
    await expect(beschreibung(page, "3")).toHaveValue("Monatliche Wartung");

    await page.locator("summary").filter({ hasText: "Am Termin" }).click();
    await page.getByLabel("Vorlage aktiv", { exact: true }).uncheck();
    await page.getByLabel("Name der Vorlage", { exact: true }).fill("Monatlicher Support");
    await kundeWaehlen(page, `${CUSTOMERS[0]!.name} · ${CUSTOMERS[0]!.city}`);
    await page.getByRole("button", { name: "Vorlage anlegen" }).click();
    await page.waitForURL(/\/rechnungen\/wiederkehrend\/[0-9a-f-]{36}$/);
    await page.reload();
    await warteAufHydrierung(page);
    await expect(beschreibung(page, "3")).toHaveValue("Monatliche Wartung");
    await editorMenue(page, "Vorlage löschen");
    await bestaetigen(page, "Vorlage löschen");
    await page.waitForURL(/\/rechnungen\/wiederkehrend(?:\?|$)/);
  } finally {
    await context.close();
  }
});
