import { abzugSichern } from "./abzug.ts";
import { expect, test, type Page } from "@playwright/test";
import { fragenUeberspringen } from "./einrichtung.ts";
import { currentYear, vorschauAnheften } from "./daten.ts";
import { gehe } from "./warten.ts";

/**
 * Eine GmbH in eigener, leerer Datenbank (Projekt „gmbh“ in playwright.config.ts, eigener Server): einrichten mit
 * Rechtsform und SKR04 und den Abzug sichern, mit dem gmbh-buchhaltung.spec.ts und gmbh-lohn.spec.ts beginnen
 * (e2e/abzug.ts). Der Durchlauf in app.spec.ts ist ein Einzelunternehmen.
 */

test.describe.configure({ mode: "serial" });

const SETUP_CODE = "e2e-einrichtungscode";
const USER = { name: "Erika Gesellschafter", email: "erika@example.com", password: "ein-sehr-langes-gmbh-passwort" };

let page: Page;
const pageErrors: string[] = [];

test.beforeAll(async ({ browser }) => {
  // Eigener Kontext, dessen Sitzung abzugSichern für die Abschnitte sichert
  const context = await browser.newContext();
  await vorschauAnheften(context);
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
});

test.afterAll(async () => {
  expect(pageErrors).toEqual([]);
  await page.context().close();
});

const go = (path: string) => gehe(page, path);

test("Einrichtung als GmbH mit SKR04", async () => {
  await go("/");
  await page.getByLabel("Einrichtungscode").fill(SETUP_CODE);
  await page.getByLabel("Name").fill(USER.name);
  await page.getByLabel("E-Mail").fill(USER.email);
  await page.getByLabel(/Passwort/).fill(USER.password);
  await page.getByRole("button", { name: "Konto anlegen" }).click();
  await page.getByRole("link", { name: "Später" }).click();
  await fragenUeberspringen(page);

  // Noch ohne Firmendaten: der Hinweis vor dem Festschreiben steht einmal da, mit einem Link direkt in die Firmendaten (#1254)
  await go("/rechnungen/neu");
  const vorFestschreiben = page.locator(".banner", { hasText: "Vor dem Festschreiben" });
  await expect(vorFestschreiben).toContainText("Firmendaten: Firmenname fehlt");
  expect((await vorFestschreiben.textContent())?.match(/Vor dem Festschreiben/g)).toHaveLength(1);
  await expect(vorFestschreiben.getByRole("link", { name: "Firmendaten ergänzen" })).toHaveAttribute("href", "/einstellungen?bereich=firma");
  // Die Jahreserklärung führt mit „Zu den Firmendaten“ direkt ins erste leere Feld, auch weiter unten ins Bild
  await go("/jahreserklaerung");
  await page.getByRole("link", { name: "Zu den Firmendaten" }).first().click();
  const firma = page.getByRole("form", { name: "Firmendaten" });
  await expect(firma.getByLabel("Name", { exact: true })).toBeFocused();
  await go("/einstellungen?bereich=firma&feld=steuernummer");
  await expect(firma.getByLabel(/^Steuernummer/)).toBeFocused();
  await expect(firma.getByLabel(/^Steuernummer/)).toBeInViewport();
  await go("/einstellungen");

  // Leere Felder, die ELSTER braucht, sagen es am Feld, ohne Rot; ein eigener Hinweis des Felds bleibt dahinter
  await expect(firma.getByLabel("Name", { exact: true })).toHaveAccessibleDescription("Nötig für ELSTER");
  await expect(firma.getByLabel(/^Steuernummer/)).toHaveAccessibleDescription("Nötig für ELSTER. Wie auf dem Bescheid oder 13-stellig wie in ELSTER");
  await expect(firma.getByLabel("Name", { exact: true })).not.toHaveAttribute("aria-invalid");
  // Ein Hinweis nennt, was ELSTER fehlt; jeder Feldname springt ins Feld, bei der Anschrift ins erste leere
  const luecken = firma.locator(".banner", { hasText: "Für ELSTER fehlen noch" });
  await expect(luecken).toContainText("Firmenname, Anschrift, Bundesland");
  await luecken.getByRole("button", { name: "Steuernummer" }).click();
  await expect(firma.getByLabel(/^Steuernummer/)).toBeFocused();
  await luecken.getByRole("button", { name: "Anschrift" }).click();
  await expect(firma.getByRole("region", { name: "Anschrift", exact: true }).getByLabel("Straße und Hausnummer")).toBeFocused();
  await firma.getByLabel("Name", { exact: true }).fill("Nordlicht Software GmbH");
  await expect(firma.getByLabel("Name", { exact: true })).toHaveAccessibleDescription("");
  await firma.getByLabel("E-Mail", { exact: true }).fill("rechnung@nordlicht.example");
  await firma.getByRole("region", { name: "Anschrift", exact: true }).getByLabel("Straße und Hausnummer").fill("Hafenallee 3");
  await firma.getByRole("region", { name: "Anschrift", exact: true }).getByLabel("PLZ").fill("28217");
  await firma.getByRole("region", { name: "Anschrift", exact: true }).getByLabel("Ort").fill("Bremen");
  await firma.getByLabel("Bundesland").selectOption("HB");
  // Bremen druckt Leerzeichen statt Schrägstrichen; Finanzamt und Bundesland kommen aus der Nummer
  await firma.getByLabel(/^Steuernummer/).fill("60/145/12347");
  await expect(firma.getByLabel(/^Steuernummer/)).toHaveValue("60 145 12347");
  await expect(firma.getByLabel(/^Steuernummer/)).toHaveAccessibleDescription("Wie auf dem Bescheid oder 13-stellig wie in ELSTER");
  await expect(firma.getByLabel("Finanzamt", { exact: true })).toHaveValue("Finanzamt Bremen");
  // Das Bundesland legt jetzt die Steuernummer fest; der Sprung geht deshalb in die Steuernummer statt ins Leere
  await luecken.getByRole("button", { name: "Bundesland" }).click();
  await expect(firma.getByLabel(/^Steuernummer/)).toBeFocused();
  await expect(firma.getByLabel("Finanzamt", { exact: true })).toBeDisabled();
  await firma.getByLabel("IBAN").fill("DE89370400440532013000");
  await firma.getByLabel("Rechtsform").selectOption("gmbh");
  // Wer zur GmbH wechselt, hat noch keine Pflichtangaben (§ 35a GmbHG): Das Handelsregister steht dann offen (#1253)
  await expect(firma.getByLabel("Registergericht")).toBeVisible();
  await firma.getByLabel(/^Kontenrahmen/).selectOption("SKR04");
  await firma.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Firmendaten gespeichert.")).toBeVisible();

  const nav = page.getByRole("navigation", { name: "Hauptnavigation" });
  await expect(nav.getByRole("link", { name: "Pauschalen" })).toHaveCount(0);
  await go(`/jahreserklaerung/${currentYear() - 1}`);
  await expect(page.getByRole("heading", { name: /^Umsatzsteuererklärung/ }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: /Anlage EÜR/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Einkommensteuererklärung/ })).toHaveCount(0);
});

test("Abzug für die Abschnitte sichern", async () => {
  await abzugSichern("gmbh", page.context());
});
