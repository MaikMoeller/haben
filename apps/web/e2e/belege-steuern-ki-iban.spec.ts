import { qrSvg } from "@haben/dokumente/qr";
import { expect, type Page, test } from "@playwright/test";
import { testClient } from "../src/server/test-db-client.ts";
import { belegPdf } from "../src/server/testdaten/beleg-pdf.ts";
import { abzugEinspielen } from "./abzug.ts";
import { bezahlungWaehlen, nettoEintragen } from "./beleg-positionen.ts";
import { day } from "./daten.ts";
import { type Durchlauf, databaseUrlFuer } from "./durchlaeufe.ts";
import {
  axeVerstoesse,
  bestaetigen,
  durchlaufSeite,
  kontoVerbinden,
  kontrasteInThemes,
  lieferantWaehlen,
  neuenLieferantenOeffnen,
  ohneAxeVerstoesse,
} from "./einrichtung.ts";
import { waehleKategorie } from "./kategorie.ts";
import { pickTaxRate } from "./pick-tax-rate.ts";
import { bilder, gehe, mitServerAufrufen, warteAufHydrierung, warteAufSeite } from "./warten.ts";

/**
 * Abschnitt von belege-steuern (#1742) mit eigenem Server und eigener Datenbank, parallel zu den anderen Abschnitten:
 * Hinweise am ungebuchten Beleg: eine von der KI gelesene IBAN, die von der des Kontakts abweicht (#487), und passende
 * Bankumsätze (#3876). Den Abgleich der E-Rechnung prüft
 * belege-steuern-bank.spec.ts. Beginnt mit dem Abzug nach Einrichtung und Steuerdaten in belege-steuern.spec.ts (e2e/abzug.ts).
 */

const DURCHLAUF = "belege-steuern-ki-iban" satisfies Durchlauf;

test.describe.configure({ mode: "serial" });

let page: Page;
let pageErrors: string[] = [];

test.beforeAll(async ({ browser }) => {
  ({ page, pageErrors } = await durchlaufSeite(browser, await abzugEinspielen("belege-steuern", DURCHLAUF)));
});

test.afterAll(async () => {
  await page.context().close();
});

const go = (path: string) => gehe(page, path);

/** Beleg mit abweichender, von der KI gelesener IBAN aus dem Test unten, für die Prüfung mit axe */
let kiIbanBeleg = "";
/** Ungebuchter Beleg mit passendem Bankumsatz, ebenso */
let umsatzBeleg = "";

const titelFrei = (seite: Page) =>
  seite.getByRole("heading", { name: "Bankverbindung prüfen" }).evaluate((h) => {
    const { left, top, height } = h.getBoundingClientRect();
    return h.contains(document.elementFromPoint(left + 40, top + height / 2));
  });

test("Abweichende IBAN auf einem PDF: Hinweis mit Fundstelle vor und nach dem Buchen, Überweisung an den Kontakt (#487)", async () => {
  await go("/kontakte/neu");
  await page.getByLabel("Name oder Firma").fill("Elbdruck GmbH");
  await page.getByLabel("Kunde", { exact: true }).uncheck();
  await page.getByLabel("Lieferant", { exact: true }).check();
  await page.getByLabel("IBAN").fill("DE75 5121 0800 1245 1261 99");
  await page.getByRole("button", { name: "Kontakt anlegen" }).click();
  await expect(page.getByRole("heading", { name: "Versionen" })).toBeVisible();
  // Auftraggeberkonto für Überweisungen
  await go("/bank");
  await kontoVerbinden(page, "Konto ohne Abruf anlegen");
  const konto = page.locator("form", { has: page.getByRole("button", { name: "Konto anlegen" }) });
  await konto.getByLabel("Name", { exact: true }).fill("Geschäftskonto");
  await konto.getByLabel("IBAN", { exact: true }).fill("DE45 1203 0000 1234 5678 90");
  await konto.getByRole("button", { name: "Konto anlegen" }).click();
  await expect(page.getByRole("navigation", { name: "Konten" })).toContainText("Geschäftskonto");

  await go("/belege");
  const pdf = belegPdf(["Elbdruck GmbH", "Rechnung ED-118", "Gesamt 1.480,00 €", "Bankverbindung: IBAN DE02 1203 0000 0000 2020 51"]);
  await page.locator("input[type=file][multiple]").setInputFiles([{ name: "elbdruck-ed-118.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) }]);
  await expect(page.getByText("elbdruck-ed-118.pdf: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /elbdruck-ed-118\.pdf/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  kiIbanBeleg = new URL(page.url()).pathname;
  // Der Durchlauf hat keinen KI-Dienst: die Auslesung, wie sie documents.extraction speichert
  const auslesung = { lieferantIban: "DE02 1203 0000 0000 2020 51", lieferantIbanFundstelle: "Bankverbindung: IBAN DE02 1203 0000 0000 2020 51" };
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  try {
    await sql`update documents set extracted_by = 'ki', extraction = ${sql.json(auslesung)} where id = ${kiIbanBeleg.split("/").at(-1)!}`;
  } finally {
    await sql.end();
  }
  await page.reload();
  await warteAufHydrierung(page);
  const pruefen = page.getByRole("region", { name: "Bankverbindung prüfen" });
  await expect(page.getByLabel("Rechnungsnummer")).toBeVisible();
  // Ohne Kontakt gibt es nichts zu vergleichen
  await expect(pruefen).toHaveCount(0);

  const hinweisSteht = async () => {
    await expect(pruefen).toContainText("DE75 5121 0800 1245 1261 99");
    await expect(pruefen).toContainText("„Bankverbindung: IBAN DE02 1203 0000 0000 2020 51“");
    await expect(pruefen).toContainText("Lesefehler");
    // Nur ein Hinweis: nichts zu entscheiden
    await expect(pruefen.getByRole("button")).toHaveCount(0);
  };
  await lieferantWaehlen(page, "Elbdruck GmbH");
  await page.getByLabel("Rechnungsnummer").fill("ED-118");
  await page.getByLabel("Belegdatum").fill(day(-3));
  await waehleKategorie(page.getByLabel("Kategorie Position 1"), "werbung");
  await nettoEintragen(page, "1.243,70");
  // Am Handy weit unten gespeichert: Der neue Hinweis holt sich ins Bild und wird kurz angesagt
  const desktop = page.viewportSize()!;
  const angesagt = page.getByRole("status").filter({ hasText: "andere IBAN auf dem Beleg" });
  await expect(angesagt).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await mitServerAufrufen(page, () => page.locator(".action-bar").getByRole("button", { name: "Speichern" }).click());
  await hinweisSteht();
  // Der Hinweis ist hier höher als der freie Platz: Der Titel steht unter dem stehenden Kopf, nicht dahinter
  await expect.poll(() => titelFrei(page)).toBe(true);
  await expect(angesagt).toHaveCount(1);
  // Beim Laden bleibt die Seite oben, auch wenn der Hinweis nicht ganz ins Fenster passt
  await page.setViewportSize({ width: 320, height: 480 });
  // Über die Liste: Dieselbe Adresse noch einmal geladen behielte die gescrollte Stelle
  await go("/belege");
  await go(kiIbanBeleg);
  await hinweisSteht();
  await expect(pruefen).not.toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  // Weit unten neu geladen bleibt die gescrollte Stelle: Ein Hinweis, der schon da war, holt sich nicht ins Bild
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await bilder(page);
  await page.reload();
  await warteAufHydrierung(page);
  await hinweisSteht();
  await bilder(page);
  expect(await titelFrei(page)).toBe(false);
  await page.setViewportSize(desktop);
  await page.locator(".page-head").getByRole("button", { name: "Buchen", exact: true }).click();
  await bestaetigen(page, "Buchen");
  await expect(page.getByText(/Gebucht .*festgeschrieben/)).toBeVisible();
  await hinweisSteht();
  // 12px zum nächsten Hinweis (DESIGN.md, Karten)
  await go(`${kiIbanBeleg}?geprueft=true`);
  const oben = (await pruefen.boundingBox())!;
  const unten = (await page.locator(".banner-ok").filter({ hasText: "Alle Belege geprüft" }).boundingBox())!;
  expect(Math.round(unten.y - oben.y - oben.height)).toBe(12);

  // Unter Überweisungen auswählbar, an die IBAN des Kontakts
  await go("/ueberweisungen");
  const zeile = page.locator(".table-row").filter({ hasText: "Elbdruck GmbH" });
  await expect(zeile.getByRole("checkbox")).toBeEnabled();
  await expect(zeile).toContainText("DE75 5121 0800 1245 1261 99");
  await expect(zeile).not.toContainText("DE02 1203 0000 0000 2020 51");
});

test("Passender Bankumsatz am ungebuchten Beleg: Gründe, falsches Jahr übernehmen, Link zum Umsatz (#3876)", async () => {
  const zahltag = day(-1);
  const richtig = day(-3);
  const falsch = `${Number(richtig.slice(0, 4)) - 3}${richtig.slice(4)}`;
  const deutsch = (iso: string) => iso.split("-").reverse().join(".");
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  try {
    await sql`with konto as (select id from bank_accounts where name = 'Geschäftskonto'),
      quelle as (insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
        select id, 'marktplatz.csv', ${"c".repeat(64)}, 'swan', 1, 0 from konto returning id, bank_account_id)
      insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
        select bank_account_id, id, ${zahltag}, -8560, 'Kartenzahlung Marktplatz', 'Einkauf', 'marktplatz' from quelle`;
  } finally {
    await sql.end();
  }
  await go("/belege");
  const pdf = belegPdf(["Fachbuch Musterstadt", "Rechnung F-2001", "Gesamt 85,60 €"]);
  await page.locator("input[type=file][multiple]").setInputFiles([{ name: "f-2001.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) }]);
  await expect(page.getByText("f-2001.pdf: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /f-2001\.pdf/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  umsatzBeleg = new URL(page.url()).pathname;
  await warteAufHydrierung(page);

  const hinweis = page.locator(".beleg-umsaetze");
  await expect(hinweis).toBeEmpty();
  await page.getByLabel("Belegdatum").fill(falsch);
  await waehleKategorie(page.getByLabel("Kategorie Position 1"), "literatur");
  await pickTaxRate(page.getByLabel("Satz Position 1"), "7");
  await nettoEintragen(page, "80,00");
  // Ohne zu speichern
  await expect(hinweis).toContainText(`${deutsch(zahltag)}, Kartenzahlung Marktplatz`);
  await expect(hinweis).toContainText("nur der Betrag passt, das kann Zufall sein");
  await expect(hinweis).toContainText(`Ist das Belegdatum der ${deutsch(richtig)} statt ${deutsch(falsch)}?`);
  expect(await axeVerstoesse(page)).toEqual([]);
  await hinweis.getByRole("button", { name: "übernehmen" }).press("Enter");
  await expect(page.getByLabel("Belegdatum")).toHaveValue(deutsch(richtig));
  await expect(page.getByLabel("Belegdatum")).toBeFocused();
  await expect(hinweis).toContainText("2 Tage nach dem Belegdatum");
  await expect(hinweis).not.toContainText("Ist das Belegdatum");

  // Bar bezahlt: Der Betrag allein genügt nicht, mit passendem Lieferanten fragt Haben nach der Bezahlung
  await bezahlungWaehlen(page, "kasse");
  await expect(hinweis).toBeEmpty();
  await page.getByRole("combobox", { name: "Lieferant" }).fill("Marktplatz Musterstadt");
  await expect(hinweis).toContainText("Auf dem Geschäftskonto gibt es dazu einen Umsatz. Stimmt die Bezahlung?");
  await bezahlungWaehlen(page, "bank");
  await expect(hinweis).toContainText("Name passt");
  await mitServerAufrufen(page, () => page.locator(".page-head").getByRole("button", { name: "Speichern" }).click());
  await hinweis.getByRole("link", { name: /Kartenzahlung Marktplatz/ }).click();
  await page.waitForURL(/\/bank\?/);
  await expect(page.getByRole("heading", { name: "Kartenzahlung Marktplatz" })).toBeVisible();
});

test("Seiten mit den Daten dieses Abschnitts ohne axe-Verstöße", async () => {
  await ohneAxeVerstoesse(page, [kiIbanBeleg, umsatzBeleg]);
  await kontrasteInThemes(page, [kiIbanBeleg, umsatzBeleg]);
});

test("Buchen und zuordnen scheitert: Der Fokus steht wieder auf dem Knopf (#3876)", async () => {
  await go(umsatzBeleg);
  const knopf = page.locator(".beleg-umsaetze").getByRole("button", { name: /^Buchen und zuordnen/ });
  await expect(knopf).toBeEnabled();
  await knopf.press("Enter");
  const rueckfrage = page.getByRole("dialog", { name: "Beleg buchen?" });
  await expect(rueckfrage).toBeVisible();
  // Ohne Verbindung zum Server
  await page.route("**/*", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await rueckfrage.getByRole("button", { name: "Buchen und zuordnen" }).press("Enter");
  await expect(page.locator(".banner-danger")).toBeVisible();
  await page.unroute("**/*");
  await expect(knopf).toBeFocused();
});

test("Buchen und zuordnen: Rückfrage nennt den Umsatz, danach ist der Beleg gebucht und bezahlt (#3876)", async () => {
  await go(umsatzBeleg);
  const hinweis = page.locator(".beleg-umsaetze");
  const knopf = hinweis.getByRole("button", { name: /^Buchen und zuordnen: .*Kartenzahlung Marktplatz, Geschäftskonto$/ });
  const rueckfrage = page.getByRole("dialog", { name: "Beleg buchen?" });
  await expect(knopf).toBeEnabled();

  // Eine noch nicht gespeicherte Änderung geht mit
  const nummer = page.getByLabel("Rechnungsnummer");
  await nummer.fill("F-2001-A");
  await knopf.click();
  await expect(rueckfrage).toContainText("Kartenzahlung Marktplatz, Geschäftskonto");
  await rueckfrage.getByRole("button", { name: "Abbrechen" }).click();
  // Der Umsatz galt nur für diese Rückfrage
  await page.locator(".page-head").getByRole("button", { name: "Buchen", exact: true }).click();
  await expect(rueckfrage).toBeVisible();
  await expect(rueckfrage).not.toContainText("Kartenzahlung Marktplatz");
  await rueckfrage.getByRole("button", { name: "Abbrechen" }).click();

  // Speichert die geänderte Nummer mit, bucht und bleibt auf dem Beleg
  await knopf.click();
  await rueckfrage.getByRole("button", { name: "Buchen und zuordnen" }).click();
  await expect(page.getByRole("region", { name: "Zahlungen" }).locator('a[href*="umsatz="]')).toHaveCount(1);
  await expect(page).toHaveURL(new RegExp(umsatzBeleg));
  await expect(nummer).toHaveValue("F-2001-A");
  await expect(nummer).toBeDisabled();
  await expect(hinweis).toBeEmpty();
});

test("Foto mit GiroCode ohne KI: Vorschlag am Entwurf, IBAN erst auf Klick im neuen Kontakt (#4305)", async () => {
  const foto = await page.context().newPage();
  const code = ["BCD", "002", "1", "SCT", "", "Musterbedarf GmbH", "DE02120300000000202051", "EUR119.90", "", "", "Rechnung TEST-147"].join("\n");
  await foto.setContent(
    `<main style="width:700px;height:930px;padding:60px"><h1>Rechnung TEST-147</h1><div style="width:200px">${qrSvg(code, 4)}</div></main>`,
  );
  const buffer = await foto.locator("main").screenshot({ type: "jpeg" });
  await foto.close();
  await go("/belege");
  await page.locator("input[type=file][multiple]").setInputFiles([{ name: "girocode.jpg", mimeType: "image/jpeg", buffer }]);
  await page
    .getByRole("link", { name: /girocode.jpg/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await warteAufSeite(page);
  const vorschlag = page.getByRole("region", { name: "Vorschlag aus dem GiroCode" });
  await expect(vorschlag).toContainText("Rechnung TEST-147");
  await expect(vorschlag).toContainText("DE02 1203 0000 0000 2020 51");
  const gesamt = page.getByLabel("Gesamt laut Beleg in Euro");
  await expect(gesamt).toHaveValue("119,90");
  await expect(gesamt).toHaveClass(/ausgelesen/);
  await expect(gesamt).toHaveAccessibleDescription(/so ausgelesen/);
  await expect(axeVerstoesse(page)).resolves.toEqual([]);
  await neuenLieferantenOeffnen(page);
  const dialog = page.getByRole("dialog", { name: "Neuen Lieferanten anlegen" });
  await expect(dialog.getByLabel("IBAN")).toHaveValue("");
  await expect(dialog).toContainText("aus dem GiroCode");
  await dialog.getByRole("button", { name: "IBAN übernehmen" }).click();
  await expect(dialog.getByLabel("IBAN")).toHaveValue("DE02 1203 0000 0000 2020 51");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Erst das Speichern zeigt die Abweichung. Sie muss auch vom Seitenende aus auffallen.
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 812 });
  await gesamt.fill("101,00");
  await expect(gesamt).not.toHaveClass(/ausgelesen/);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await mitServerAufrufen(page, () => page.locator(".action-bar").getByRole("button", { name: "Speichern" }).click());
  const warnung = vorschlag.getByText("Der Betrag weicht vom Beleg ab.", { exact: false });
  await expect(warnung).toBeVisible();
  await expect.soft(warnung).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("status").filter({ hasText: /GiroCode/ })).toContainText(/Betrag/);
  // Beide Warnungen entstehen gleichzeitig. Die Bankverbindung hat Vorrang.
  await gesamt.fill("119,90");
  await mitServerAufrufen(page, () => page.locator(".action-bar").getByRole("button", { name: "Speichern" }).click());
  await expect(warnung).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 568 });
  await lieferantWaehlen(page, "Elbdruck GmbH");
  await gesamt.fill("100,00");
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await mitServerAufrufen(page, () => page.locator(".action-bar").getByRole("button", { name: "Speichern" }).click());
  await expect(page.getByRole("status").filter({ hasText: /GiroCode/ })).toContainText(/Betrag/);
  await expect.poll(() => titelFrei(page)).toBe(true);
  await page.setViewportSize(desktop);
});

test("Keine Fehler im Browser", async () => {
  expect(pageErrors).toEqual([]);
});
