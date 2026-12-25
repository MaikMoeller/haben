import { expect, type Page, test } from "@playwright/test";
import { umsatzWaehlen } from "./bank-panel.ts";
import { databaseUrlFuer, portFuer } from "./durchlaeufe.ts";
import { axeVerstoesse, durchlaufSeite, einrichten } from "./einrichtung.ts";
import { pickOption } from "./pick-option.ts";
import { gehe, mitServerAufrufen, warteAufSeite } from "./warten.ts";

/**
 * Standardkonto der Bankseite (#3755): Ohne Wahl zeigt „Bank“ alle Konten, mit Wahl unter Einstellungen › Bank das gewählte;
 * die Adresse geht vor. Stilllegen und Ausschließen nehmen die Wahl zurück. „Umsätze importieren“ der Schnellsuche führt
 * auch unter „Alle Konten“ zum Dateiimport. Zuletzt dasselbe PayPal-Konto privat geführt, ausgeschlossen und wieder
 * aufgenommen (#2864).
 */

const DURCHLAUF = "bank-standardkonto";
const ACTOR = "system:bank-standardkonto-e2e";

let page: Page;
let pageErrors: string[];
let depotUmsatz: string;

async function kontenAnlegen() {
  const url = databaseUrlFuer(DURCHLAUF);
  if (!new URL(url).pathname.endsWith("bank_standardkonto_e2e")) throw new Error("Eigene E2E-Datenbank fehlt.");
  Object.assign(process.env, {
    DATABASE_URL: url,
    BETTER_AUTH_URL: `http://localhost:${portFuer(DURCHLAUF)}`,
    BETTER_AUTH_SECRET: "e2e-geheimnis-mindestens-zweiunddreissig-zeichen",
    HABEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  });
  const bank = await import("../src/server/modules/bank/index.ts");
  const depot = await bank.createAccount(ACTOR, { name: "Depot-Verrechnung", iban: "DE45 1203 0000 1234 5678 90" });
  const kopf = `"Girokonto";"DE45 1203 0000 1234 5678 90"\n""\n"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  const zeile = `"01.12.26";"01.12.26";"Gebucht";"Mustermann IT";"Musterdepot";"Depotgebühr";"Ausgang";"";"-9,90";"";"";""\n`;
  await bank.importStatement(ACTOR, { bytes: new TextEncoder().encode(`﻿${kopf}${zeile}`), filename: "depot.csv" }, null);
  const { db, schema } = await import("../src/server/db/index.ts");
  const rows = await db.select({ id: schema.bankTransactions.id, konto: schema.bankTransactions.bankAccountId }).from(schema.bankTransactions);
  depotUmsatz = rows.find((r) => r.konto === depot.id)!.id;
  await bank.createAccount(ACTOR, { name: "Geschäftskonto", iban: "DE89 3704 0044 0532 0130 00" });
  await bank.createProviderAccount(ACTOR, { name: "PayPal", provider: "paypal" });
}

const kachel = (name: string) => page.getByRole("navigation", { name: "Konten" }).getByRole("link", { name });
const gewaehlt = async (name: string) => expect(kachel(name)).toHaveAttribute("aria-current", "page");

const WAHL = "Beim Öffnen von Bank zeigen";
const menue = (konto: string) => page.getByRole("button", { name: `Weitere Aktionen für ${konto}` });
const wahlpunkt = () => page.getByRole("menuitemcheckbox", { name: WAHL });

async function zeilenAktion(konto: string, punkt: string) {
  await gehe(page, "/einstellungen?bereich=bank");
  await menue(konto).click();
  await page.getByRole(punkt === WAHL ? "menuitemcheckbox" : "menuitem", { name: punkt }).click();
}

const zeile = (konto: string) => page.getByRole("row").filter({ hasText: konto });
const KENNZEICHEN = "Wird beim Öffnen von Bank gezeigt";

async function alsStandard(konto: string) {
  await zeilenAktion(konto, WAHL);
  await expect(zeile(konto)).toContainText(KENNZEICHEN);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  ({ page, pageErrors } = await durchlaufSeite(browser));
  await einrichten(page);
  await kontenAnlegen();
});

test.afterAll(async () => {
  const { closeDatabase } = await import("../src/server/db/index.ts");
  await closeDatabase();
  await page.context().close();
});

test("ohne Wahl zeigt „Bank“ alle Konten", async () => {
  await gehe(page, "/bank");
  await gewaehlt("Alle Konten");
});

test("„Umsätze importieren“ fragt unter „Alle Konten“ nach dem Konto und öffnet die Dateiauswahl", async () => {
  await gehe(page, "/bank?neu=1");
  const dialog = page.getByRole("dialog", { name: "Datei importieren" });
  await pickOption(dialog.getByRole("combobox", { name: "Konto" }), "Geschäftskonto");
  const [auswahl] = await Promise.all([page.waitForEvent("filechooser"), dialog.getByRole("button", { name: "Weiter" }).click()]);
  expect(auswahl.isMultiple()).toBe(true);
  await expect(dialog).toBeHidden();
  await expect(page).not.toHaveURL(/neu=1/);
});

test("das gewählte Konto ist beim nächsten Öffnen ausgewählt, die Adresse geht vor", async () => {
  await alsStandard("Geschäftskonto");
  await gehe(page, "/bank");
  await gewaehlt("Geschäftskonto");
  await gehe(page, "/bank?konto=alle");
  await gewaehlt("Alle Konten");
  await kachel("Depot-Verrechnung").click();
  await gewaehlt("Depot-Verrechnung");
});

test("auch ein Zahlungsdienstleister lässt sich wählen und zurücknehmen", async () => {
  await alsStandard("PayPal");
  await expect(zeile("Geschäftskonto")).not.toContainText(KENNZEICHEN);
  await gehe(page, "/bank");
  await gewaehlt("PayPal");
  await zeilenAktion("PayPal", WAHL);
  await expect(zeile("PayPal")).not.toContainText(KENNZEICHEN);
  await gehe(page, "/bank");
  await gewaehlt("Alle Konten");
});

test("Links auf offene Umsätze führen am Standardkonto vorbei zu allen Konten", async () => {
  await alsStandard("Geschäftskonto");
  await gehe(page, "/");
  const zuordnen = page.getByRole("region", { name: "Zu erledigen" }).locator('a[href^="/bank"]');
  await expect(zuordnen).toHaveAttribute("href", "/bank?konto=alle");
  // Ein Link nur mit Umsatz eines anderen Kontos zeigt alle und schreibt das in die Adresse
  await gehe(page, `/bank?umsatz=${depotUmsatz}`);
  await expect(page).toHaveURL(/konto=alle/);
  await gewaehlt("Alle Konten");
  await expect(page.getByRole("heading", { name: "Musterdepot" })).toBeVisible();
});

test("Menü und Kennzeichnung am Handy, hell und dunkel, ohne axe-Verstöße", async () => {
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 812 });
  // Die Wahl „Geschäftskonto“ steht noch aus dem vorigen Test
  for (const modus of ["hell", "dunkel"]) {
    // Modus setzen und neu laden: Während des Umschaltens laufen die Übergänge noch, und axe mäße Zwischenfarben
    await page.evaluate((m) => localStorage.setItem("haben-modus", m), modus);
    await gehe(page, "/einstellungen?bereich=bank");
    await expect(zeile("Geschäftskonto")).toContainText(KENNZEICHEN);
    await menue("Geschäftskonto").click();
    await expect(wahlpunkt()).toHaveAttribute("aria-checked", "true");
    expect(await axeVerstoesse(page), `Menü ${modus}`).toEqual([]);
    await page.keyboard.press("Escape");
  }
  await page.evaluate(() => localStorage.removeItem("haben-modus"));
  await page.setViewportSize(desktop);
});

test("nach dem Stilllegen des Standardkontos zeigt „Bank“ wieder alle Konten", async () => {
  await zeilenAktion("Geschäftskonto", "Konto stilllegen …");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /stilllegen/i }).click();
  await expect(dialog).toBeHidden();
  await gehe(page, "/bank");
  await gewaehlt("Alle Konten");
});

test("nach dem Ausschließen des Standardkontos zeigt „Bank“ wieder alle Konten", async () => {
  await alsStandard("Depot-Verrechnung");
  await zeilenAktion("Depot-Verrechnung", "Konto ausschließen …");
  const dialog = page.getByRole("dialog");
  // Der Dialog schließt vor der Antwort; ohne Warten lädt „Bank“ noch die alte Wahl
  await mitServerAufrufen(page, () => dialog.getByRole("button", { name: /ausschließen/i }).click());
  await expect(dialog).toBeHidden();
  await gehe(page, "/bank");
  await gewaehlt("Alle Konten");
  expect(pageErrors).toEqual([]);
});

/** Aktivitäten eines privat genutzten PayPal-Kontos: ein privater Einkauf, wie PayPal ihn als CSV schreibt */
const PAYPAL_CSV = [
  '"Datum","Uhrzeit","Zeitzone","Name","Typ","Status","Währung","Brutto","Gebühr","Netto","Transaktionscode","Auswirkung auf Guthaben"',
  '"01.12.2026","10:00:00","Europe/Berlin","Blumen Beispiel","PayPal Express-Zahlung","Abgeschlossen","EUR","-34,90","0,00","-34,90","1AA00000AA0000001","Soll"',
].join("\n");

test("ein PayPal-Konto als Privatkonto: ohne Saldo, private Umsätze lassen sich kennzeichnen (#2864)", async () => {
  await zeilenAktion("PayPal", "Name und Zweck …");
  const dialog = page.getByRole("dialog", { name: "Name und Zweck" });
  await expect(dialog).toContainText("Zahlungsdienstleister · Verrechnungskonto 1361");
  await dialog.getByLabel("Zweck", { exact: true }).selectOption("privat");
  // Ein privates Konto hat kein Sachkonto und keinen Anfangsbestand, Haben bucht dort nichts von selbst
  await expect(dialog.getByLabel("Sachkonto")).toHaveCount(0);
  await expect(dialog.getByLabel("Anfangsbestand")).toHaveCount(0);
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await mitServerAufrufen(page, () => dialog.getByRole("button", { name: "Speichern" }).click());
  await expect(dialog).toBeHidden();

  await gehe(page, "/bank");
  await kachel("PayPal").click();
  await gewaehlt("PayPal");
  // Die Kachel ist schon markiert, bevor das Konto geladen ist; so lange fragt „Datei importieren“ noch nach dem Konto
  await warteAufSeite(page);
  await page.getByRole("button", { name: "Datei importieren" }).click();
  const importDialog = page.getByRole("dialog", { name: "Datei importieren: PayPal" });
  await importDialog.locator("input[type=file]").setInputFiles({ name: "paypal.csv", mimeType: "text/csv", buffer: Buffer.from(PAYPAL_CSV) });
  await expect(importDialog).toBeHidden();
  const einkauf = page.locator(".tx-wrap").filter({ hasText: "Blumen Beispiel" });
  await umsatzWaehlen(einkauf.locator(".tx-row"));
  await expect(kachel("PayPal")).not.toContainText("€");
  // Ohne Warten bräche das Neuladen das Kennzeichnen ab
  const kennzeichnen = page.getByRole("complementary", { name: "Zuordnung" }).getByRole("button", { name: "Privat, kein Betriebsvorgang" });
  await mitServerAufrufen(page, () => kennzeichnen.click());
  await gehe(page, "/bank?filter=alle");
  await expect(einkauf).toContainText("kein Betriebsvorgang");
  await expect(kachel("PayPal")).not.toContainText("offen");
});

test("ein PayPal-Konto ohne Buchungen lässt sich ausschließen und wieder aufnehmen (#2864)", async () => {
  await zeilenAktion("PayPal", "Konto ausschließen …");
  const dialog = page.getByRole("dialog");
  await mitServerAufrufen(page, () => dialog.getByRole("button", { name: /ausschließen/i }).click());
  await expect(dialog).toBeHidden();
  await gehe(page, "/bank");
  await expect(kachel("PayPal")).toHaveCount(0);

  await gehe(page, "/einstellungen?bereich=bank");
  const ausgeschlossen = page.getByRole("region", { name: "Ausgeschlossene Konten" }).getByRole("listitem").filter({ hasText: "PayPal" });
  await expect(ausgeschlossen).toContainText("1 Umsatz");
  await mitServerAufrufen(page, () => ausgeschlossen.getByRole("button", { name: "PayPal wieder aufnehmen" }).click());
  await gehe(page, "/bank");
  await expect(kachel("PayPal")).toBeVisible();
  expect(pageErrors).toEqual([]);
});
