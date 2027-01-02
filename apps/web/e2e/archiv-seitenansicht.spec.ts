import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { textPdf } from "../src/server/modules/belege/test-text-pdf.ts";
import { testClient } from "../src/server/test-db-client.ts";
import { SESSION } from "./daten.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { LAPTOP } from "./kopfzeile.ts";
import { gehe } from "./warten.ts";

test.use({ storageState: SESSION, viewport: LAPTOP });

/** Legt eine Datei in die Belegablage des Hauptservers und gibt ihren SHA-256 zurück */
async function inBelegablage(bytes: Buffer): Promise<string> {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const verzeichnis = join(process.env.E2E_DOCUMENTS_DIR ?? "test-results/e2e-belege", sha256.slice(0, 2));
  await mkdir(verzeichnis, { recursive: true });
  await writeFile(join(verzeichnis, sha256), bytes);
  return sha256;
}

/** Entfernt einen Altbeleg samt Lauf, sonst zeigt die Seite „Import“ späteren Tests derselben Datenbank einen abgeschlossenen Umzug */
async function altbelegEntfernen(sql: ReturnType<typeof testClient>, lauf: string, beleg: string): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`delete from legacy_file_states where voucher_id = ${beleg}`;
      await tx`delete from lexoffice_voucher_files where voucher_id = ${beleg}`;
      await tx`delete from lexoffice_vouchers where id = ${beleg}`;
      await tx`delete from lexoffice_imports where id = ${lauf}`;
    });
  } finally {
    await sql.end();
  }
}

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

test("Archiv: die ungeprüfte Fassung eines Belegs aus Lexware Office führt zur gebuchten (#4516)", async ({ page }) => {
  const sql = testClient(databaseUrlFuer());
  const [lauf, ungeprueft, gebucht, quelle] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  try {
    await sql`insert into lexoffice_imports (id, status, progress) values (${lauf}, 'fertig', '{}')`;
    await sql`insert into lexoffice_vouchers (id, lexoffice_id, import_id, replaces_id, type, direction, number, date, status, net, tax, gross, taxes, categories, raw)
      values (${ungeprueft}, ${quelle}, ${lauf}, null, 'purchaseinvoice', 'ausgabe', '', '2025-11-03', 'unchecked', 0, 0, 0, '[]', '[]', '{}'),
        (${gebucht}, ${quelle}, ${lauf}, ${ungeprueft}, 'purchaseinvoice', 'ausgabe', 'ER-4516', '2025-11-03', 'open', 10000, 1900, 11900, '[]', '[]', '{}')`;
    await gehe(page, `/archiv/beleg/${ungeprueft}`);
    await page.getByRole("link", { name: "Gebuchte Fassung ansehen" }).click();
    await expect(page.getByRole("heading", { name: "ER-4516" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Gebuchte Fassung ansehen" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Ungeprüfte Fassung ansehen" })).toHaveAttribute("href", `/archiv/beleg/${ungeprueft}`);
  } finally {
    try {
      await sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await tx`delete from lexoffice_vouchers where import_id = ${lauf}`;
        await tx`delete from lexoffice_imports where id = ${lauf}`;
      });
    } finally {
      await sql.end();
    }
  }
});

test("Archiv: Belegstatus und Zahlungsstand aus dem alten Programm stehen auf Deutsch da (#4656)", async ({ page }) => {
  const sql = testClient(databaseUrlFuer());
  const [lauf, beleg] = [randomUUID(), randomUUID()];
  try {
    await sql`insert into lexoffice_imports (id, status, progress) values (${lauf}, 'fertig', '{}')`;
    await sql`insert into lexoffice_vouchers (id, lexoffice_id, import_id, source, type, direction, number, date, status, net, tax, gross, taxes, categories, payment, raw)
      values (${beleg}, ${beleg}, ${lauf}, 'accountable', 'purchaseinvoice', 'ausgabe', 'ER-4656', '2025-11-03', 'unchecked', 100, 19, 119, '[]', '[]',
        ${sql.json({
          status: "paid",
          openAmount: 0,
          paidDate: "2025-11-03",
          items: [
            { type: "payment", date: "2025-11-03", amount: 19 },
            { type: "irrecoverableReceivable", date: "2025-11-03", amount: 50 },
            { type: "payment", date: "2025-11-03", amount: 50, account: "Paypal" },
          ],
        })}, '{}')`;
    await gehe(page, `/archiv/beleg/${beleg}`);
    await expect(page.locator("dt:has-text('Status in Accountable') + dd")).toHaveText("Ungeprüft");
    await expect(page.getByRole("region", { name: "Zahlungen" })).toContainText("bezahlt");
    await expect(page.getByRole("region", { name: "Zahlungen" })).not.toContainText("paid");
    // Zahlungsart auf Deutsch, der Kontoname bleibt
    await expect(page.getByRole("region", { name: "Zahlungen" }).locator(".history-row .muted")).toHaveText(["Zahlung", "Forderungsverlust", "Paypal"]);
  } finally {
    await altbelegEntfernen(sql, lauf, beleg);
  }
});

test("Archiv: ein Altbeleg als XML zeigt die E-Rechnung statt des Quelltexts (#3902)", async ({ page }) => {
  const xml = readFileSync(new URL("../src/test-fixtures/erechnung/cii-prefixes.xml", import.meta.url));
  const sha256 = await inBelegablage(xml);
  const sql = testClient(databaseUrlFuer());
  const [lauf, beleg] = [randomUUID(), randomUUID()];
  try {
    await sql`insert into lexoffice_imports (id, status, progress) values (${lauf}, 'fertig', '{}')`;
    await sql`insert into lexoffice_vouchers (id, lexoffice_id, import_id, type, direction, number, date, status, net, tax, gross, taxes, categories, raw)
      values (${beleg}, ${beleg}, ${lauf}, 'salesinvoice', 'einnahme', 'AR-3902', '2025-11-03', 'paid', 100, 19, 119, '[]', '[]', '{}')`;
    await sql`insert into lexoffice_voucher_files (voucher_id, role, filename, mime_type, sha256, size)
      values (${beleg}, 'xml', 'ar-3902.xml', 'application/xml', ${sha256}, ${xml.byteLength})`;
    await gehe(page, `/archiv/beleg/${beleg}`);
    await expect(page.getByRole("region", { name: "E-Rechnung", exact: true })).toContainText("Netzwerk Hosting GmbH");
    await expect(page.locator("iframe")).toHaveCount(0);
  } finally {
    await altbelegEntfernen(sql, lauf, beleg);
  }
});

test("Archiv: fehlendes XML einer XRechnung aus Lexware Office nachreichen (#4515)", async ({ page }) => {
  const pdf = Buffer.from(textPdf(["Rechnung 2026-034"]));
  const sha256 = await inBelegablage(pdf);
  const sql = testClient(databaseUrlFuer());
  const [lauf, beleg] = [randomUUID(), randomUUID()];
  try {
    await sql`insert into lexoffice_imports (id, status, progress) values (${lauf}, 'fertig', '{}')`;
    await sql`insert into lexoffice_vouchers (id, lexoffice_id, import_id, type, direction, number, date, status, net, tax, gross, taxes, categories, raw)
      values (${beleg}, ${beleg}, ${lauf}, 'invoice', 'einnahme', '2026-034', '2025-11-03', 'paid', 100, 19, 119, '[]', '[]', '{"quelle":"lexware-web"}')`;
    await sql`insert into lexoffice_voucher_files (voucher_id, role, filename, mime_type, sha256, size)
      values (${beleg}, 'pdf', 'rechnung-2026-034.pdf', 'application/pdf', ${sha256}, ${pdf.byteLength})`;
    await sql`insert into legacy_file_states (voucher_id, import_id, state, role, message, created_by)
      values (${beleg}, ${lauf}, 'anhang_fehlt', 'xml', 'XRechnung ohne XML übernommen; das PDF ist nur eine Ansicht.', 'e2e')`;
    await gehe(page, `/archiv/beleg/${beleg}`);
    const stand = page.getByRole("region", { name: "Dateistand" });
    await expect(stand).toContainText("Anhang fehlt");
    await stand
      .getByLabel("XML der E-Rechnung")
      .setInputFiles(fileURLToPath(new URL("../../../packages/dokumente/test-fixtures/e-rechnung/abschlag-xrechnung-ubl.xml", import.meta.url)));
    await stand.getByRole("button", { name: "XML nachreichen" }).click();
    await expect(stand).toContainText("Vollständig");
    // Knopf und Formular sind weg: Der Fokus steht auf der Meldung
    await expect(stand.getByRole("button", { name: "XML nachreichen" })).toHaveCount(0);
    await expect(stand.getByRole("status").filter({ hasText: "XML nachgereicht." })).toBeFocused();
    await expect(page.getByRole("radio", { name: "E-Rechnung (XML)" })).toBeAttached();
  } finally {
    await altbelegEntfernen(sql, lauf, beleg);
  }
});
