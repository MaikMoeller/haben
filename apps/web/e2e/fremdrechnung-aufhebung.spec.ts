import { buildEInvoice } from "@haben/dokumente";
import { expect, type Page, test } from "@playwright/test";
import { sampleDocument } from "../../../packages/dokumente/src/samples.ts";
import { day } from "./daten.ts";
import { axeVerstoesse, CUSTOMERS, durchlaufSeite, einrichten, kontaktAnlegen, kundeWaehlen } from "./einrichtung.ts";
import { axeInAllenAnsichten, datei, formularOeffnen, rueckfrage, uebernehmen } from "./fremdrechnung-formular.ts";
import { gehe } from "./warten.ts";

let page: Page;
test.beforeAll(async ({ browser }) => {
  ({ page } = await durchlaufSeite(browser));
});

const leistung = { issueDate: day(-20), dueDate: day(-6), serviceFrom: day(-20), serviceTo: day(-20) };
const artikel = (description: string) => ({ description, quantity: 1000, unit: "Psch." as const, unitPrice: 5_000, taxRate: 1900 as const });
const pdf = async (doc: Parameters<typeof buildEInvoice>[0]) => Buffer.from((await buildEInvoice(doc)).pdf);
const gutschrift = (number: string, position: string, tage: number) =>
  pdf({
    ...sampleDocument({ kind: "korrektur", number, lines: [artikel(position)] }),
    ...leistung,
    issueDate: day(tage),
    corrects: { number: "SHOP-1042", issueDate: day(-20) },
  });

async function hochladen(name: string, buffer: Buffer) {
  await formularOeffnen(page);
  await page.locator("input[type=file]").setInputFiles({ name, mimeType: "application/pdf", buffer });
}

test("Korrektur aus dem Fremdsystem, die den Rest aufhebt: angekündigt, verrechnet, Rechnung aufgehoben (#4612)", async () => {
  // Buchungen, Steuer und Grenzen prüft fremdkorrektur-aufhebung.test.ts
  await einrichten(page);
  await kontaktAnlegen(page, CUSTOMERS[0]!);
  await formularOeffnen(page);
  const rechnung = { ...sampleDocument({ number: "SHOP-1042", lines: [artikel("Artikel A"), artikel("Artikel B")] }), ...leistung };
  await datei(page, "SHOP-1042.pdf", await pdf(rechnung));
  await kundeWaehlen(page, `${CUSTOMERS[0]!.name} · ${CUSTOMERS[0]!.city}`);
  await uebernehmen(page);
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  const url = new URL(page.url()).pathname;

  await hochladen("SHOP-G-0077.pdf", await gutschrift("SHOP-G-0077", "Artikel B", -5));
  await uebernehmen(page, "Korrektur übernehmen");
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);

  await hochladen("SHOP-G-0078.pdf", await gutschrift("SHOP-G-0078", "Artikel A", -2));
  const form = page.getByRole("form", { name: "Korrektur aus dem Fremdsystem" });
  const folge = "SHOP-G-0078 hebt den Rest der Rechnung SHOP-1042 auf";
  await expect(form).toContainText(folge);
  await form.locator("summary", { hasText: "So wird gebucht" }).click();
  await expect(page.getByRole("region", { name: "So wird gebucht" })).toContainText("Verrechnung · Rechnung SHOP-1042 mit Korrektur SHOP-G-0078");
  await axeInAllenAnsichten(page, "Formular");
  const dialog = await rueckfrage(page, "Korrektur übernehmen");
  await expect(dialog).toContainText(folge);
  await axeInAllenAnsichten(page, "Rückfrage");
  await dialog.getByRole("button", { name: "Korrektur übernehmen" }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);

  await gehe(page, url);
  await expect(page.getByText("durch SHOP-G-0078").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Korrekturen" })).toContainText("SHOP-G-0078");
  await expect(page.getByRole("heading", { name: "Korrigieren" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stornieren" })).toHaveCount(0);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  expect(await axeVerstoesse(page), "Rechnung aufgehoben, Handy dunkel").toEqual([]);
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
  await page.setViewportSize({ width: 1280, height: 900 });

  await gehe(page, "/rechnungen");
  await expect(page.getByRole("main").getByText("Aufgehoben", { exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByText("durch SHOP-G-0078")).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  expect(await axeVerstoesse(page), "Liste, Handy dunkel").toEqual([]);
});
