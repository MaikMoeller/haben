import { expect, type Page, type Request, test } from "@playwright/test";
import { buildEInvoice } from "@haben/dokumente";
import { sampleDocument } from "../../../packages/dokumente/src/samples.ts";
import { testClient } from "../src/server/test-db-client.ts";
import { day } from "./daten.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { CUSTOMERS, durchlaufSeite, einrichten, kontaktAnlegen, kundeWaehlen } from "./einrichtung.ts";
import { axeInAllenAnsichten, datei, formularOeffnen, fremdesPdf, uebernehmen } from "./fremdrechnung-formular.ts";

/**
 * „So wird gebucht“ vor dem Übernehmen aus einem Fremdsystem (#3743): zugeklappt, folgt dem Formular, bucht nichts und
 * zeigt dieselben Zeilen, die danach im Journal stehen. Die Rechnung selbst je Kontenrahmen und Versteuerung prüft
 * fremdrechnung-vorschau.test.ts.
 */
test.describe.configure({ mode: "serial" });

let page: Page;
let pageErrors: string[] = [];

test.beforeAll(async ({ browser }) => {
  ({ page, pageErrors } = await durchlaufSeite(browser));
});

test.afterAll(async () => {
  await page.context().close();
});

const KUNDE = `${CUSTOMERS[0]!.name} · ${CUSTOMERS[0]!.city}`;
const vorschau = () => page.getByRole("region", { name: "So wird gebucht" });
const aufklappen = () => page.locator("summary", { hasText: "So wird gebucht" }).click();

async function datenbank<T>(run: (sql: ReturnType<typeof testClient>) => Promise<T>): Promise<T> {
  const sql = testClient(databaseUrlFuer("fremdrechnung-vorschau"), { max: 1, onnotice: () => {} });
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

const gebucht = () => datenbank(async (sql) => (await sql`select count(*)::int as n from journal_entries`)[0]!.n as number);

test("Einrichtung mit einem Kunden", async () => {
  await einrichten(page);
  await kontaktAnlegen(page, CUSTOMERS[0]!);
});

test("Rechnung: zugeklappt, folgt den Eingaben, bucht nichts und stimmt mit dem Journal überein", async () => {
  await formularOeffnen(page);
  await datei(page, "FS-2001.pdf", await fremdesPdf(page, "FS-2001"));
  await expect(vorschau().getByRole("table")).toBeHidden();
  await aufklappen();
  await expect(vorschau()).toContainText("Trag Netto und Steuer je Satz ein");

  await page.getByLabel("Rechnungsnummer").fill("FS-2001");
  await page.getByLabel("Rechnungsdatum").fill(day(-20));
  await page.getByLabel("Fällig am").fill(day(-6));
  await page.getByLabel("Netto 1 (€)").fill("4.000,00");
  await page.getByLabel("Steuer 1 (€)").fill("760,00");
  await expect(vorschau()).toContainText("Der Kunde fehlt.");
  await kundeWaehlen(page, KUNDE);
  const tabelle = vorschau().getByRole("table");
  await expect(tabelle.locator("tfoot")).toContainText("4.760,00 €");

  await page.getByLabel("Netto 1 (€)").fill("1.000,00");
  await page.getByLabel("Steuer 1 (€)").fill("190,00");
  await expect(tabelle.locator("tfoot")).toContainText("1.190,00 €");
  expect(await gebucht()).toBe(0);
  await axeInAllenAnsichten(page, "So wird gebucht: Rechnung");

  const konten = await tabelle.locator("tbody tr td:first-child").allTextContents();
  await uebernehmen(page);
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  const journal = await datenbank((sql) => sql`select account from journal_lines order by account`);
  expect(journal.map((z) => z.account as string)).toEqual([...konten].sort());
});

test("Storno aus dem Fremdsystem zeigt die Gegenbuchung, ohne zu buchen", async () => {
  const leistung = { issueDate: day(-20), dueDate: day(-6), serviceFrom: day(-20), serviceTo: day(-20) };
  const rechnung = { ...sampleDocument({ number: "SHOP-R1" }), ...leistung };
  const storno = {
    ...sampleDocument({ kind: "storno", number: "SHOP-S1" }),
    ...leistung,
    issueDate: day(-5),
    corrects: { number: "SHOP-R1", issueDate: day(-20) },
  };
  await formularOeffnen(page);
  await datei(page, "SHOP-R1.pdf", Buffer.from((await buildEInvoice(rechnung)).pdf));
  await kundeWaehlen(page, KUNDE);
  await uebernehmen(page);
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  const vorher = await gebucht();

  await formularOeffnen(page);
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "SHOP-S1.pdf", mimeType: "application/pdf", buffer: Buffer.from((await buildEInvoice(storno)).pdf) });
  await aufklappen();
  await expect(vorschau()).toContainText("Storno SHOP-S1");
  await expect(vorschau().getByRole("table").locator("tfoot")).toContainText("17.409,58 €");
  expect(await gebucht()).toBe(vorher);
});

test("Vor dem Start: bei „offen“ steht, dass nichts gebucht wird, bei „bezahlt“ die Zeilen", async () => {
  const alt = `${Number(day(0).slice(0, 4)) - 2}-12-15`;
  const korrektur = {
    ...sampleDocument({
      kind: "storno",
      number: "SHOP-K1",
      lines: [{ description: "Widerruf Bestellung", quantity: 1000, unit: "Stk.", unitPrice: 25_13, taxRate: 1900 }],
    }),
    issueDate: day(-1),
    dueDate: day(-1),
    serviceFrom: alt,
    serviceTo: alt,
    corrects: { number: "SHOP-ALT-1", issueDate: alt },
  };
  await formularOeffnen(page);
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "SHOP-K1.pdf", mimeType: "application/pdf", buffer: Buffer.from((await buildEInvoice(korrektur)).pdf) });
  // Vor der Antwort gibt es keinen Abschnitt, bei „offen“ sagt er, dass nichts gebucht wird
  await expect(page.getByRole("radio", { name: "Ja, bezahlt" })).toBeVisible();
  await expect(vorschau()).toHaveCount(0);
  await page.getByRole("radio", { name: "Nein, noch offen" }).check();
  await aufklappen();
  await expect(vorschau()).toContainText("Haben bucht nichts");
  await page.getByRole("radio", { name: "Ja, bezahlt" }).check();
  await kundeWaehlen(page, KUNDE);
  await expect(vorschau().getByRole("table").locator("tfoot")).toContainText("29,90 €");
});

test("Die Vorschau folgt einem über den Stift geänderten Kunden", async () => {
  await formularOeffnen(page);
  await datei(page, "FS-9.pdf", await fremdesPdf(page, "FS-9"));
  await aufklappen();
  await page.getByLabel("Rechnungsnummer").fill("FS-9");
  await page.getByLabel("Rechnungsdatum").fill(day(-20));
  await page.getByLabel("Fällig am").fill(day(-6));
  await page.getByLabel("Netto 1 (€)").fill("100,00");
  await page.getByLabel("Steuer 1 (€)").fill("19,00");
  await kundeWaehlen(page, KUNDE);
  const titel = vorschau().locator(".buchungszeilen-titel").first();
  await expect(titel).toContainText(CUSTOMERS[0]!.name);

  await page.getByRole("button", { name: `${CUSTOMERS[0]!.name} bearbeiten` }).click();
  const dialog = page.getByRole("dialog", { name: "Kontakt bearbeiten" });
  await dialog.getByLabel("Name oder Firma").fill("Südwerk GmbH");
  await dialog.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(titel).toContainText("Südwerk GmbH");
});

test("Die Vorschau lädt das PDF nur einmal hoch", async () => {
  const mitDatei: boolean[] = [];
  const zaehle = (request: Request) => {
    if (request.method() !== "POST") return;
    // Eine Anfrage mit Datei meldet Playwright ohne Inhalt
    mitDatei.push(request.postDataBuffer() === null);
  };
  await formularOeffnen(page);
  await datei(page, "FS-10.pdf", await fremdesPdf(page, "FS-10"));
  await page.getByLabel("Rechnungsnummer").fill("FS-10");
  await page.getByLabel("Rechnungsdatum").fill(day(-20));
  await page.getByLabel("Fällig am").fill(day(-6));
  await page.getByLabel("Netto 1 (€)").fill("100,00");
  await page.getByLabel("Steuer 1 (€)").fill("19,00");
  // Der Test davor hat den Kunden umbenannt
  await kundeWaehlen(page, `Südwerk GmbH · ${CUSTOMERS[0]!.city}`);
  page.on("request", zaehle);
  await aufklappen();
  await expect(vorschau().locator("tfoot").first()).toContainText("119,00");
  await page.getByLabel("Netto 1 (€)").fill("200,00");
  await page.getByLabel("Steuer 1 (€)").fill("38,00");
  await expect(vorschau().locator("tfoot").first()).toContainText("238,00");
  page.off("request", zaehle);
  expect(mitDatei.length).toBeGreaterThan(1);
  expect(mitDatei.filter(Boolean)).toHaveLength(1);
});

test("Keine Seitenfehler im ganzen Durchlauf", () => {
  expect(pageErrors).toEqual([]);
});
