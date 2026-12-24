import { expect, type Page, test } from "@playwright/test";
import { EASYBANK_TEST_IBAN, easybankDatei } from "@haben/import/easybank-testdatei";
import { testClient } from "../src/server/test-db-client.ts";
import { abzugEinspielen } from "./abzug.ts";
import { direktBuchen, umsatzWaehlen } from "./bank-panel.ts";
import { day } from "./daten.ts";
import { type Durchlauf, databaseUrlFuer } from "./durchlaeufe.ts";
import { durchlaufSeite, kontoVerbinden, ohneAxeVerstoesse } from "./einrichtung.ts";
import { gehe } from "./warten.ts";

/**
 * Abschnitt von belege-steuern (#1742) mit eigenem Server und eigener Datenbank: Kreditkarte anlegen, Sammelabbuchung als
 * Geldtransit und Import der easybank-Datei. Getrennt von belege-steuern-bank, damit beide unter 240 s bleiben
 * (e2e/dauern.ts). Beginnt mit dem Abzug nach Einrichtung und Steuerdaten in belege-steuern.spec.ts (e2e/abzug.ts).
 */

const DURCHLAUF = "belege-steuern-karte" satisfies Durchlauf;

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

test("Firmenkreditkarte anlegen: ohne IBAN, auf der Kreditkartenabrechnung, danach unter Name und Zweck (#2615)", async () => {
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  const { kontenrahmen } = (await sql<{ kontenrahmen: string }[]>`select kontenrahmen from company`.finally(() => sql.end()))[0]!;
  const abrechnung = kontenrahmen === "SKR03" ? "1730" : "3610";
  await go("/bank");
  await kontoVerbinden(page, "Konto ohne Abruf anlegen");
  const neuesKonto = page.locator("form", { has: page.getByRole("button", { name: "Konto anlegen" }) });
  await neuesKonto.getByLabel("Name", { exact: true }).fill("Firmenkarte");
  await neuesKonto.getByLabel("Zweck").selectOption("kreditkarte");
  await expect(neuesKonto.getByLabel("Sachkonto")).toHaveValue("");
  await neuesKonto.getByLabel("Sachkonto").selectOption({ label: `${abrechnung} Kreditkartenabrechnung` });
  await neuesKonto.getByLabel("Letzte vier Ziffern (freiwillig)").fill("12");
  await neuesKonto.getByRole("button", { name: "Konto anlegen" }).click();
  await expect(neuesKonto.getByText("Trag nur die letzten vier Ziffern der Karte ein.")).toBeVisible();
  await neuesKonto.getByLabel("Letzte vier Ziffern (freiwillig)").fill("4711");
  await neuesKonto.getByRole("button", { name: "Konto anlegen" }).click();
  await expect(page.getByRole("navigation", { name: "Konten" }).locator('[aria-current="page"]')).toContainText("Firmenkarte");

  await page.getByRole("button", { name: "Aktionen für Firmenkarte" }).click();
  await page.getByRole("menuitem", { name: "Name und Zweck …" }).click();
  const dialog = page.getByRole("dialog", { name: "Name und Zweck" });
  await expect(dialog.getByText(`Kreditkarte · Sachkonto ${abrechnung} · Karte •••• 4711`)).toBeVisible();
  await expect(dialog.getByLabel("Sachkonto").locator("option:checked")).toHaveText(`${abrechnung} Kreditkartenabrechnung`);
  // Ohne IBAN bleibt es eine Karte
  await expect(dialog.getByLabel("Zweck", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
});

test("Sammelabbuchung der Kreditkarte: beide Seiten in einem Schritt als Geldtransit (#521)", async () => {
  // Das Geschäftskonto der Abbuchung
  await go("/bank");
  await kontoVerbinden(page, "Konto ohne Abruf anlegen");
  const neuesKonto = page.locator("form", { has: page.getByRole("button", { name: "Konto anlegen" }) });
  await neuesKonto.getByLabel("Name", { exact: true }).fill("Geschäftskonto Karte");
  await neuesKonto.getByLabel("IBAN").fill("DE45120300001234567890");
  await neuesKonto.getByRole("button", { name: "Konto anlegen" }).click();
  await expect(page.getByRole("navigation", { name: "Konten" }).locator('[aria-current="page"]')).toContainText("Geschäftskonto Karte");
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  try {
    const konten = await sql<{ id: string; name: string }[]>`
      select id, name from bank_accounts where excluded_at is null and (name = 'Firmenkarte' or purpose = 'geschaeft') order by name = 'Firmenkarte' desc, created_at`;
    const [karte, giro] = [konten[0]!.id, konten[1]!.id];
    for (const [konto, betrag, zweck] of [
      [karte, 73_100, "Ausgleich Kreditkarte gem. Abrechnung"],
      [giro, -73_100, "Kreditkartenabrechnung 521"],
    ] as const) {
      const [abruf] = await sql<{ id: string }[]>`
        insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
        values (${konto}, 'karte521.csv', ${(betrag > 0 ? "5" : "6").repeat(64)}, 'csv-zuordnung', 1, 0) returning id`;
      await sql`
        insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
        values (${konto}, ${abruf!.id}, ${day(0)}, ${betrag}, '', ${zweck}, ${`e2e-521-${betrag}`})`;
    }
  } finally {
    await sql.end();
  }
  await go("/bank?konto=alle&filter=alle");
  const panel = page.getByRole("complementary", { name: "Zuordnung" });
  const zeile = page.locator(".tx-wrap").filter({ hasText: "Kreditkartenabrechnung 521" });
  await umsatzWaehlen(zeile.locator(".tx-row"));
  await direktBuchen(panel);
  await expect(panel.getByText("Gegenbuchung vom", { exact: false })).toContainText("731,00");
  await panel.getByRole("button", { name: "Beide Seiten als Geldtransit buchen" }).click();
  await expect(zeile).toContainText("Zugeordnet");
  await expect(page.locator(".tx-wrap").filter({ hasText: "Ausgleich Kreditkarte gem. Abrechnung" })).toContainText("Zugeordnet");
});

test("easybank-Kreditkarte: IBAN nachtragen und die Excel-Datei importieren (#3864)", async () => {
  await go("/bank");
  await kontoVerbinden(page, "Konto ohne Abruf anlegen");
  const neuesKonto = page.locator("form", { has: page.getByRole("button", { name: "Konto anlegen" }) });
  await neuesKonto.getByLabel("Name", { exact: true }).fill("easybank Karte");
  await neuesKonto.getByLabel("Zweck").selectOption("kreditkarte");
  await neuesKonto.getByRole("button", { name: "Konto anlegen" }).click();
  await expect(page.getByRole("navigation", { name: "Konten" }).locator('[aria-current="page"]')).toContainText("easybank Karte");

  await page.getByRole("button", { name: "Aktionen für easybank Karte" }).click();
  await page.getByRole("menuitem", { name: "Name und Zweck …" }).click();
  const dialog = page.getByRole("dialog", { name: "Name und Zweck" });
  await dialog.getByLabel("IBAN (freiwillig)").fill("DE38201306002000123456");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog.getByLabel("IBAN (freiwillig)")).toHaveAttribute("aria-invalid", "true");
  await dialog.getByLabel("IBAN (freiwillig)").fill(EASYBANK_TEST_IBAN);
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toHaveCount(0);

  await page
    .locator('input[type=file][aria-label="Kontoauszugsdateien"]')
    .setInputFiles([
      { name: "Umsätze.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(easybankDatei()) },
    ]);
  await expect(page.getByText("Umsätze.xlsx: 4 neue Umsätze für easybank Karte.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("1 vorgemerkter Umsatz wurde übersprungen.")).toBeVisible();
});

test("Seiten mit den Daten dieses Abschnitts ohne axe-Verstöße", async () => {
  await ohneAxeVerstoesse(page, ["/bank"]);
});

test("Keine Fehler im Browser", async () => {
  expect(pageErrors).toEqual([]);
});
