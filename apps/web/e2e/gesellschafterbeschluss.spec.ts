import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { testClient } from "../src/server/test-db-client.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { einrichten } from "./einrichtung.ts";
import { gehe } from "./warten.ts";

test("Beschlussvorlage, unterschriebenes PDF und frühere Fassungen bleiben beim abgeschlossenen Jahr", async ({ page }) => {
  const dateiname = "Gesellschafterbeschluss_2025_unterschrieben_Nordlicht_GmbH.pdf";
  await einrichten(page);
  const firma = page.getByRole("form", { name: "Firmendaten" });
  await firma.getByLabel("Rechtsform").selectOption("gmbh");
  await firma.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Firmendaten gespeichert.")).toBeVisible();
  const sql = testClient(databaseUrlFuer("gesellschafterbeschluss"), { max: 1 });
  try {
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'e2e-beschluss', true)`;
      await tx`update company set name='Nordlicht GmbH', sitz='Bremen', registergericht='Amtsgericht Bremen', registernummer='HRB 12345 HB' where id=1`;
      const [buchung] = await tx`insert into journal_entries(date, description, source_type, source_id, kontenrahmen)
        values('2025-01-01','Eröffnung für die Darstellung größerer Beträge','eroeffnung',gen_random_uuid(),'SKR03') returning id`;
      await tx`insert into journal_lines(entry_id, account, debit, credit) values
        (${buchung!.id},'1200',14845678,0), (${buchung!.id},'0800',0,2500000), (${buchung!.id},'0860',0,12345678)`;
      await tx`update journal_entries set locked_at=now() where id=${buchung!.id}`;
    });
  } finally {
    await sql.end();
  }
  await gehe(page, "/abschluss/2025");
  const bereich = page.getByRole("region", { name: "Gesellschafterprotokoll" });
  await expect(bereich.getByRole("button", { name: "Beschlussvorlage erstellen" })).toHaveCount(0);
  await page.getByRole("button", { name: "2025 abschließen", exact: true }).click();
  const schliessen = page.getByRole("dialog");
  await schliessen.getByRole("checkbox").check();
  await schliessen.getByRole("button", { name: "2025 abschließen", exact: true }).click();
  await bereich.getByRole("button", { name: "Beschlussvorlage erstellen" }).click();
  const dialog = page.getByRole("dialog", { name: "Beschlussvorlage 2025" });
  const beschlussDatum = await dialog.getByLabel("Beschlusstag", { exact: true }).inputValue();
  await dialog.getByLabel("Alleingesellschafter", { exact: true }).fill("Erika Muster");
  await dialog.getByRole("button", { name: "PDF erstellen", exact: true }).click();
  await expect(dialog.getByText("Bestätige die alleinige Beteiligung.")).toBeVisible();
  await dialog.getByRole("checkbox", { name: "Ich halte sämtliche Geschäftsanteile der GmbH." }).check();
  await dialog.getByRole("checkbox", { name: "Ich habe den vollständigen Jahresabschluss und den Ergebnisvortrag geprüft." }).check();
  await page.setViewportSize({ width: 320, height: 812 });
  await expect(dialog.getByRole("button", { name: "PDF erstellen", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(dialog.locator("dd").first()).toContainText("123.456,78");
  expect(await dialog.locator("dl").evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  await dialog.getByRole("button", { name: "PDF erstellen", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByLabel("Tag der Feststellung", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Tag der Feststellung", { exact: true })).toBeEditable();
  const url = await bereich.getByRole("link", { name: "Vorlage als PDF öffnen" }).getAttribute("href");
  const response = await page.request.get(url!);
  expect(response.status()).toBe(200);
  const original = await response.body();
  expect(original.subarray(0, 5).toString()).toBe("%PDF-");
  const scanSeite = await page.context().newPage();
  await scanSeite.setContent("<p>Unterschriebenes Testexemplar – Nordlicht GmbH 2025</p>");
  const scan = await scanSeite.pdf();
  await bereich.getByRole("button", { name: "Unterschriebenes Protokoll ablegen" }).click();
  const upload = page.getByRole("dialog", { name: "Unterschriebenes Protokoll ablegen" });
  await upload.getByLabel("Unterschriebenes PDF", { exact: true }).setInputFiles({ name: dateiname, mimeType: "application/pdf", buffer: scan });
  await upload.getByRole("checkbox").check();
  await upload.getByRole("button", { name: "Protokoll ablegen", exact: true }).click();
  await expect(bereich.getByText("Unterschrieben abgelegt", { exact: true })).toBeVisible();
  const feststellung = page.getByLabel("Tag der Feststellung", { exact: true });
  await expect(feststellung).toHaveValue(beschlussDatum);
  await expect(feststellung).not.toBeEditable();
  const hinterlegung = await page.request.get("/api/hinterlegung/2025");
  expect(hinterlegung.status()).toBe(200);
  expect((await hinterlegung.body()).subarray(0, 5).toString()).toBe("%PDF-");
  await expect(bereich.getByRole("link", { name: `${dateiname} (öffnet in neuem Tab)`, exact: true })).toBeVisible();
  await bereich.getByRole("button", { name: "Weitere Fassung ablegen" }).click();
  await scanSeite.setContent("<p>Lesbareres unterschriebenes Testexemplar – Nordlicht GmbH 2025</p>");
  await upload
    .getByLabel("Unterschriebenes PDF", { exact: true })
    .setInputFiles({ name: "protokoll-neu.pdf", mimeType: "application/pdf", buffer: await scanSeite.pdf() });
  await upload.getByRole("checkbox").check();
  await upload.getByRole("button", { name: "Protokoll ablegen", exact: true }).click();
  await expect(upload.getByText("Erläutere die weitere Fassung.")).toBeVisible();
  await upload.getByLabel("Grund der weiteren Fassung").fill("Besser lesbarer Scan");
  await upload.getByRole("button", { name: "Protokoll ablegen", exact: true }).click();
  await expect(upload).not.toBeVisible();
  await scanSeite.close();
  await page.reload();
  await expect(feststellung).toHaveValue(beschlussDatum);
  await expect(bereich.getByRole("link", { name: /\.pdf \(öffnet in neuem Tab\)$/ })).toHaveCount(2);
  expect(await (await page.request.get(url!)).body()).toEqual(original);
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    expect(await bereich.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  }
  await page.getByLabel("Jahr", { exact: true }).selectOption("2026");
  await expect(bereich.getByRole("link", { name: "Vorlage als PDF öffnen" })).toHaveCount(0);
});
