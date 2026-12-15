import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { textPdf } from "../src/server/modules/belege/test-text-pdf.ts";
import { testClient } from "../src/server/test-db-client.ts";
import { SESSION } from "./daten.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { LAPTOP } from "./kopfzeile.ts";
import { gehe } from "./warten.ts";

test.use({ storageState: SESSION, viewport: LAPTOP });

test("Archiv: Auftragsdokument zeigt Seiten und Text, ein defektes PDF bleibt herunterladbar (#2597)", async ({ page }) => {
  const sql = testClient(databaseUrlFuer());
  const lauf = randomUUID();
  const auftrag = randomUUID();
  try {
    await sql`insert into lexoffice_imports (id, status, progress) values (${lauf}, 'fertig', '{}')`;
    await sql`insert into legacy_order_documents (id, external_id, import_id, kind, number, date, status, contact_name, currency, raw)
      values (${auftrag}, ${auftrag}, ${lauf}, 'AN', 'AN-2597', '2026-01-08', 'angenommen', 'Testkunde', 'EUR', '{}')`;
    await gehe(page, `/archiv/auftrag/${auftrag}`);

    await page.getByLabel("Original-PDF ergänzen").setInputFiles({
      name: "angebot-2597.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(textPdf(["Musterangebot 2597", "Zweite Seite"])),
    });
    await page.getByRole("button", { name: "PDF anhängen" }).click();
    const rollen = page.getByRole("region", { name: "Seitenansicht" });
    const leiste = page.getByRole("group", { name: "Ansicht", exact: true });
    await expect(leiste.getByRole("textbox", { name: "Seite" })).toHaveValue("1");
    await expect(leiste).toContainText("/ 2");
    const ersteSeite = rollen.getByRole("img", { name: "Seite 1" });
    await expect.poll(() => ersteSeite.evaluate((bild: HTMLImageElement) => bild.naturalWidth)).toBeGreaterThan(0);
    // Das Seitenbild kommt aus der Archivquelle, nicht aus der Belegablage
    expect(await ersteSeite.evaluate((bild: HTMLImageElement) => new URL(bild.currentSrc).searchParams.get("archiv"))).toBe("auftrag");
    await expect(leiste.getByRole("link", { name: "Öffnen" })).toHaveAttribute("href", /^\/api\/archiv\/auftragsdatei\/[0-9a-f-]{36}$/);
    const wort = rollen.locator(".pdf-text-word").filter({ hasText: "Musterangebot" });
    await expect(wort).toBeVisible();
    expect(
      await wort.evaluate((element) => {
        const auswahl = window.getSelection()!;
        const bereich = document.createRange();
        bereich.selectNodeContents(element);
        auswahl.removeAllRanges();
        auswahl.addRange(bereich);
        return auswahl.toString().trim();
      }),
    ).toBe("Musterangebot");
    await page.evaluate(() => {
      document.addEventListener("copy", () => document.body.setAttribute("data-kopiert", window.getSelection()?.toString().trim() ?? ""), { once: true });
    });
    await page.keyboard.press("ControlOrMeta+c");
    await expect(page.locator("body")).toHaveAttribute("data-kopiert", "Musterangebot");

    // Die Suche fragt den Server mit derselben Archivquelle und findet die zweite Seite
    const suche = leiste.getByRole("search");
    const feld = suche.getByRole("searchbox", { name: "Im Beleg suchen" });
    await feld.fill("Zweite");
    await feld.press("Enter");
    await expect(suche.getByRole("status")).toHaveText("1 von 1");
    await expect(leiste.getByRole("textbox", { name: "Seite" })).toHaveValue("2");
    await rollen.evaluate((bereich) => bereich.scrollTo(0, 0));

    const blatt = rollen.locator(".pdf-viewer-page").first();
    const vorher = (await blatt.boundingBox())!;
    await leiste.getByRole("button", { name: "Heranzoomen" }).click();
    await expect(leiste.getByRole("button", { name: /^125 %/ })).toBeVisible();
    await expect.poll(async () => (await blatt.boundingBox())!.width).toBeCloseTo(vorher.width * 1.25, 0);
    await leiste.getByRole("button", { name: "Drehen" }).click();
    await expect
      .poll(async () => {
        const masse = (await blatt.boundingBox())!;
        return masse.width / masse.height;
      })
      .toBeCloseTo(vorher.height / vorher.width, 2);

    await page.getByLabel("Original-PDF ergänzen").setInputFiles({
      name: "defekt-2597.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4 defekt"),
    });
    await page.getByRole("button", { name: "PDF anhängen" }).click();
    await page.getByLabel("Datei auswählen").selectOption({ label: "defekt-2597.pdf" });
    const ersatz = page.getByRole("region", { name: "Dateien" }).getByRole("alert");
    await expect(ersatz).toContainText("Die Datei lässt sich nicht als PDF lesen");
    // Der Bereich „Dateien“ ist schon eine Karte (DESIGN.md, Karten).
    await expect(ersatz).toHaveCSS("border-top-width", "0px");
    await expect(ersatz).toHaveCSS("box-shadow", "none");
    const download = page.locator(".page-head").getByRole("link", { name: "PDF herunterladen" });
    const antwort = await page.request.get((await download.getAttribute("href"))!);
    expect(antwort.ok()).toBe(true);
    expect(antwort.headers()["content-disposition"]).toContain("attachment");
    expect(await antwort.text()).toBe("%PDF-1.4 defekt");

    // Beim Zurückwechseln beginnt die Vorschau wieder ungedreht und auf Breite eingepasst.
    await page.getByLabel("Datei auswählen").selectOption({ label: "angebot-2597.pdf" });
    await expect(wort).toBeVisible();
    await expect(leiste.getByRole("button", { name: /^100 %/ })).toBeVisible();
    await expect.poll(async () => (await blatt.boundingBox())!.height).toBeCloseTo(vorher.height, 0);
  } finally {
    try {
      await sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await tx`delete from legacy_order_files where order_id = ${auftrag}`;
        await tx`delete from legacy_order_documents where id = ${auftrag}`;
        await tx`delete from lexoffice_imports where id = ${lauf}`;
      });
    } finally {
      await sql.end();
    }
  }
});
