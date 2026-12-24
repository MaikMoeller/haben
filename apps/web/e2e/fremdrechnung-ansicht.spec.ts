import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { buildEInvoice } from "@haben/dokumente";
import { sampleDocument } from "../../../packages/dokumente/src/samples.ts";
import { testClient } from "../src/server/test-db-client.ts";
import { day } from "./daten.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { axeVerstoesse, CUSTOMERS, durchlaufSeite, einrichten, kontaktAnlegen, kundeWaehlen } from "./einrichtung.ts";
import { datei, formularOeffnen, fremdesPdf, uebernehmen } from "./fremdrechnung-formular.ts";
import { gehe } from "./warten.ts";

/**
 * Das PDF neben den Formularen beim Übernehmen aus einem Fremdsystem (#3753): vor dem Buchen, auch bei „Zu übernehmen“ und
 * bei Storno und Korrektur; am Handy hinter „Beleg“, ohne Eingaben zu verlieren. Buchung und Formulare prüft
 * fremdrechnung.spec.ts, die Regeln der Quelle uebernahme-quelle.test.ts.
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
/** Die angeheftete Spalte samt Kopf (Name, „Vergrößern“) */
const spalte = () => page.locator("section.preview-pane");
const karte = () => page.getByRole("region", { name: "Ausgangsrechnung hochladen" });
const seite = (ort = spalte()) => ort.getByRole("img", { name: "Seite 1" });
const geladen = async (ort = spalte()) =>
  expect.poll(() => seite(ort).evaluate((bild: HTMLImageElement) => bild.naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0);

async function datenbank<T>(run: (sql: ReturnType<typeof testClient>) => Promise<T>): Promise<T> {
  const sql = testClient(databaseUrlFuer("fremdrechnung-ansicht"), { max: 1, onnotice: () => {} });
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

const rechnungen = () => datenbank(async (sql) => (await sql`select count(*)::int as n from invoices`)[0]!.n as number);

async function imPostfachAblegen(nummer: string): Promise<void> {
  const pdf = await fremdesPdf(page, nummer);
  const sha256 = createHash("sha256").update(pdf).digest("hex");
  const verzeichnis = join(`${process.env.E2E_DOCUMENTS_DIR ?? "test-results/e2e-belege"}-fremdrechnung-ansicht`, sha256.slice(0, 2));
  await mkdir(verzeichnis, { recursive: true });
  await writeFile(join(verzeichnis, sha256), pdf);
  await datenbank(
    (sql) => sql`
      insert into inbox_outgoing (sha256, filename, mime_type, size, sender, subject, received_at)
      values (${sha256}, ${`Rechnung-${nummer}.pdf`}, 'application/pdf', ${pdf.byteLength}, 'Webshop <rechnung@shop.example>', ${`Rechnung ${nummer}`}, now())`,
  );
}

async function angaben(nummer: string): Promise<void> {
  await page.getByLabel("Rechnungsnummer").fill(nummer);
  await page.getByLabel("Rechnungsdatum").fill(day(-20));
  await page.getByLabel("Fällig am").fill(day(-6));
  await page.getByLabel("Netto 1 (€)").fill("100,00");
  await page.getByLabel("Steuer 1 (€)").fill("19,00");
  await kundeWaehlen(page, KUNDE);
}

/** axe auf der Karte und dem, was zum PDF gehört, hell und dunkel */
async function axeHellUndDunkel(zustand: string, ort: string): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    expect.soft(await axeVerstoesse(page, undefined, ort), `${zustand}, ${colorScheme}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
}

test("Einrichtung mit einem Kunden", async () => {
  await einrichten(page);
  await kontaktAnlegen(page, CUSTOMERS[0]!);
});

test("Nach der Wahl steht das PDF neben dem Formular, bevor etwas gebucht ist", async () => {
  await formularOeffnen(page);
  await expect(spalte()).toHaveCount(0);
  await datei(page, "FA-1.pdf", await fremdesPdf(page, "FA-1"));
  await geladen();
  const [bild, formular] = [(await spalte().boundingBox())!, (await karte().boundingBox())!];
  expect(bild.x + bild.width).toBeLessThanOrEqual(formular.x);
  await expect(spalte().getByRole("link", { name: /Öffnen/ })).toHaveAttribute("href", /^blob:/);
  expect(await rechnungen()).toBe(0);
  await axeHellUndDunkel("Desktop", ".preview-layout");

  await angaben("FA-1");
  await spalte()
    .getByRole("button", { name: /Vergrößern/ })
    .click();
  const blatt = page.getByRole("dialog");
  await geladen(blatt);
  await blatt.getByRole("searchbox").fill("Webdesign");
  await blatt.getByRole("searchbox").press("Enter");
  await expect(blatt.getByText("1 von 1")).toBeVisible();
  await blatt.getByRole("button", { name: "Schließen" }).click();
  await expect(page.getByLabel("Rechnungsnummer")).toHaveValue("FA-1");
});

test("„Öffnen“ zeigt die gewählte Datei immer als PDF, auch wenn der Browser sie anders einordnet", async () => {
  await formularOeffnen(page);
  await page.locator("input[type=file]").setInputFiles({ name: "FA-12.pdf", mimeType: "text/html", buffer: await fremdesPdf(page, "FA-12") });
  await geladen();
  const adresse = (await spalte()
    .getByRole("link", { name: /Öffnen/ })
    .getAttribute("href"))!;
  expect(await page.evaluate(async (url) => (await (await fetch(url)).blob()).type, adresse)).toBe("application/pdf");
});

test("Ausgeblendet steht „Vorschau“ neben der Überschrift und bekommt den Fokus", async () => {
  await formularOeffnen(page);
  await datei(page, "FA-7.pdf", await fremdesPdf(page, "FA-7"));
  await geladen();
  await spalte().getByRole("button", { name: "Ausblenden" }).click();
  await expect(karte().getByRole("button", { name: "Vorschau", exact: true })).toBeFocused();
  // Wieder anheften: Die Wahl gilt für alle Seiten mit Beleg, die folgenden Tests brauchen die Spalte
  await karte().getByRole("button", { name: "Weitere Vorschau-Optionen" }).click();
  await page.getByRole("menuitem").first().click();
  await expect(spalte()).toBeVisible();
});

test("Am Handy (375 × 812) öffnet und schließt „Beleg“ das PDF, ohne Eingaben zu verlieren", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  try {
    await formularOeffnen(page);
    await datei(page, "FA-2.pdf", await fremdesPdf(page, "FA-2"));
    await angaben("FA-2");
    await expect(spalte()).toBeHidden();
    // Ein Feld, das gerade hinter der Leiste liegt, rollt beim Fokussieren darüber (WCAG 2.4.11)
    const faellig = page.getByLabel("Fällig am");
    await faellig.evaluate((feld: HTMLInputElement) => {
      window.scrollBy(0, feld.getBoundingClientRect().top - (window.innerHeight - 40));
      feld.focus();
    });
    const unterkante = await faellig.evaluate((feld) => feld.getBoundingClientRect().bottom);
    expect(unterkante).toBeLessThanOrEqual((await page.locator(".form-card > .action-bar").boundingBox())!.y);
    await karte().getByRole("button", { name: "Beleg" }).click();
    const blatt = page.getByRole("dialog");
    await geladen(blatt);
    await axeHellUndDunkel("Handy, Überblendung", "dialog[open]");
    await blatt.getByRole("button", { name: "Schließen" }).click();
    await expect(blatt).toHaveCount(0);
    await expect(page.getByLabel("Rechnungsnummer")).toHaveValue("FA-2");
    await expect(page.getByLabel("Netto 1 (€)")).toHaveValue("100,00");
    await axeHellUndDunkel("Handy, Karte", "section[aria-labelledby=fremdrechnung-heading]");

    // Bei offener Kundenliste gilt der Rollabstand nicht (DESIGN.md, Auswahllisten)
    // 800 px: Die Leiste steht noch, die Kundenliste ist kein Blatt mehr
    await page.setViewportSize({ width: 800, height: 812 });
    const rollabstand = () => page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingBottom);
    expect(await rollabstand()).toBe("80px");
    await page.getByRole("combobox", { name: "Kunde", exact: true }).click();
    await expect(page.locator(".combobox-popup:popover-open")).toBeVisible();
    expect(await rollabstand()).toBe("0px");
    await page.keyboard.press("Escape");

    // Über die Breite der Leiste hinweg geht der Fokus auf den Knopf im Kartenkopf (WCAG 2.4.3)
    await karte().getByRole("button", { name: "Beleg" }).focus();
    await page.setViewportSize({ width: 900, height: 812 });
    await expect(karte().getByRole("button", { name: "Vorschau", exact: true })).toBeFocused();
  } finally {
    await page.setViewportSize({ width: 1280, height: 720 });
  }
});

test("Zu übernehmen: die Vorschau wechselt in der Reihe mit dem Eintrag", async () => {
  await imPostfachAblegen("FA-3");
  await imPostfachAblegen("FA-4");
  await gehe(page, "/rechnungen");
  await page.getByRole("region", { name: "Zu übernehmen" }).getByRole("button", { name: "Alle übernehmen" }).click();
  await expect(page.getByRole("form", { name: "Angaben zur Rechnung" })).toBeVisible();
  await geladen();
  await expect(spalte()).toContainText("Rechnung-FA-3.pdf");
  const erste = await seite().getAttribute("src");
  await angaben("FA-3");
  await uebernehmen(page);
  await expect(spalte()).toContainText("Rechnung-FA-4.pdf");
  await geladen();
  expect(await seite().getAttribute("src")).not.toBe(erste);
});

test("Zwei offene Karten: nur die erste heftet ihr PDF an, die zweite hat „Vorschau“", async () => {
  await imPostfachAblegen("FA-5");
  await gehe(page, "/rechnungen");
  const wartend = page.getByRole("region", { name: "Zu übernehmen" });
  await wartend.getByRole("button", { name: "Übernehmen FA-5" }).click();
  await geladen();
  await page.getByRole("button", { name: "Ausgangsrechnung hochladen" }).click();
  await page.locator("input[type=file]").setInputFiles({ name: "FA-6.pdf", mimeType: "application/pdf", buffer: await fremdesPdf(page, "FA-6") });
  const zweite = page.locator("section.form-card").filter({ has: page.locator("input[type=file]") });
  await zweite.getByRole("button", { name: "Vorschau" }).click();
  const blatt = page.getByRole("dialog");
  await expect(blatt).toContainText("FA-6.pdf");
  await geladen(blatt);
  await blatt.getByRole("button", { name: "Schließen" }).click();
  await expect(spalte()).toHaveCount(1);
});

test("Zwei offene Karten: die Reihe behält ihre angeheftete Vorschau beim nächsten Eintrag", async () => {
  await imPostfachAblegen("FA-8");
  await gehe(page, "/rechnungen");
  await page.getByRole("region", { name: "Zu übernehmen" }).getByRole("button", { name: "Alle übernehmen" }).click();
  await geladen();
  const erste = (await spalte().textContent())!.match(/Rechnung-FA-\d+\.pdf/)![0];
  await angaben(erste.slice("Rechnung-".length, -".pdf".length));
  await page.getByRole("button", { name: "Ausgangsrechnung hochladen" }).click();
  await page.locator("input[type=file]").setInputFiles({ name: "FA-9.pdf", mimeType: "application/pdf", buffer: await fremdesPdf(page, "FA-9") });
  const reihe = page.locator("section.form-card").filter({ hasNot: page.locator("input[type=file]") });
  await reihe.getByRole("button", { name: "Übernehmen", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Übernehmen", exact: true }).click();
  await expect(reihe).not.toContainText(erste);
  await expect(spalte()).toContainText(/Rechnung-FA-\d+\.pdf/);
  await expect(spalte()).not.toContainText(erste);
  await expect(spalte()).toHaveCount(1);
});

test("Storno und Korrektur zeigen das PDF", async () => {
  const leistung = { issueDate: day(-20), dueDate: day(-6), serviceFrom: day(-20), serviceTo: day(-20) };
  const bezug = { number: "FA-R1", issueDate: day(-20) };
  const eRechnung = async (nummer: string, angabenDerDatei: object) =>
    Buffer.from((await buildEInvoice({ ...sampleDocument({ number: nummer }), ...leistung, ...angabenDerDatei })).pdf);
  await formularOeffnen(page);
  await datei(page, "FA-R1.pdf", await eRechnung("FA-R1", {}));
  await kundeWaehlen(page, KUNDE);
  await uebernehmen(page);
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);

  const korrektur = {
    ...sampleDocument({ kind: "korrektur", number: "FA-G1", lines: [{ description: "Teil", quantity: 1000, unit: "Psch.", unitPrice: 1000, taxRate: 1900 }] }),
    ...leistung,
    issueDate: day(-4),
    corrects: bezug,
  };
  const storno = { ...sampleDocument({ kind: "storno", number: "FA-S1" }), ...leistung, issueDate: day(-5), corrects: bezug };
  for (const [nummer, inhalt, formular] of [
    ["FA-G1", korrektur, "Korrektur aus dem Fremdsystem"],
    ["FA-S1", storno, "Storno aus dem Fremdsystem"],
  ] as const) {
    await formularOeffnen(page);
    await page
      .locator("input[type=file]")
      .setInputFiles({ name: `${nummer}.pdf`, mimeType: "application/pdf", buffer: Buffer.from((await buildEInvoice(inhalt)).pdf) });
    await expect(page.getByRole("form", { name: formular })).toBeVisible();
    await geladen();
    await expect(spalte()).toContainText(`${nummer}.pdf`);
  }
});

test("Zwei offene Karten: ausgeblendet bleibt ausgeblendet, auch wenn die erste Karte schließt", async () => {
  await imPostfachAblegen("FA-10");
  await gehe(page, "/rechnungen");
  await page.getByRole("button", { name: "Ausgangsrechnung hochladen" }).click();
  await page.locator("input[type=file]").setInputFiles({ name: "FA-11.pdf", mimeType: "application/pdf", buffer: await fremdesPdf(page, "FA-11") });
  await expect(spalte()).toContainText("FA-11.pdf");
  await page.getByRole("region", { name: "Zu übernehmen" }).getByRole("button", { name: "Übernehmen FA-10" }).click();
  const zweite = page.locator("section.form-card").filter({ hasNot: page.locator("input[type=file]") });
  await expect(zweite.getByRole("button", { name: "Vorschau", exact: true })).toBeVisible();
  await spalte().getByRole("button", { name: "Ausblenden" }).click();
  await expect(spalte()).toHaveCount(0);
  const erste = page.locator("section.form-card").filter({ has: page.locator("input[type=file]") });
  await erste.getByRole("button", { name: "Abbrechen" }).click();
  await expect(erste).toHaveCount(0);
  // Den Pfeil zum Anheften hat die zweite Karte erst auf dem ersten Platz
  await expect(zweite.getByRole("button", { name: "Weitere Vorschau-Optionen" })).toBeVisible();
  await expect(spalte()).toHaveCount(0);
});

test("Keine Seitenfehler im ganzen Durchlauf", () => {
  expect(pageErrors).toEqual([]);
});
