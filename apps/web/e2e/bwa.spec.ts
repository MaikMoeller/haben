import { gehe } from "./warten.ts";
import { FORM43 } from "@haben/core";
import { expect, test, type Locator } from "@playwright/test";
import { SESSION, YEAR } from "./daten.ts";
import { readFile } from "node:fs/promises";
import { testClient } from "../src/server/test-db-client.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { axeVerstoesse } from "./einrichtung.ts";
import { HANDY } from "./kopfzeile.ts";
import { planSperre } from "./plan-sperre.ts";

/*
 * BWA (#1380) mit den Daten aus dem Grundbestand: von den Auswertungen aus öffnen, Zeitraum und Vergleich umschalten, eine Zeile
 * bis zur Rechnung aufklappen, „Warum?“ zum Vorjahr, leere Zeilen einblenden, Anteile und Kennzahlen, eine Zahlung ohne Beleg
 * bis zur Buchung im Kontenblatt, der Hinweis auf Unvollständiges (#1635), der Vergleich mit dem Plan (#1611).
 */

test.use({ storageState: SESSION });

test("BWA: Zeitraum und Vergleich wählen, Erlöse bis zur Rechnung aufklappen", async ({ page }) => {
  await gehe(page, `/auswertungen?jahr=${YEAR}`);
  await page.getByRole("link", { name: "BWA", exact: true }).click();
  await expect(page).toHaveURL(/\/auswertungen\/bwa/);

  await page.getByLabel("Zeitraum", { exact: true }).selectOption("jahr");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`BWA ${YEAR}`);
  const tabelle = page.getByRole("table", { name: `BWA ${YEAR}` });
  await expect(tabelle.getByRole("columnheader", { name: String(YEAR - 1), exact: true })).toBeVisible();
  await expect(tabelle.getByRole("rowheader", { name: "Gewinn laut EÜR" })).toBeVisible();

  // „Vergleich“ steht wie die Zeitraumwahl ohne sichtbaren Feldnamen im Kopf; der zugängliche Name bleibt (#2112)
  await expect(page.locator(".page-head").getByText("Vergleich", { exact: true })).toHaveClass(/visually-hidden/);
  await page.getByRole("combobox", { name: "Vergleich", exact: true }).selectOption("keiner");
  await expect(tabelle.getByRole("columnheader", { name: "Abweichung" })).toHaveCount(0);

  // Der Grundbestand ordnet Zahlungen auf Rechnungen zu: Die Erlöse führen zur Rechnung
  await tabelle.getByRole("link", { name: "Erlöse aus betrieblicher Tätigkeit" }).click();
  const details = page.getByRole("region", { name: `Erlöse aus betrieblicher Tätigkeit · ${YEAR}` });
  await expect(details).toBeVisible();
  await details
    .getByRole("link", { name: /^Rechnung / })
    .first()
    .click();
  await expect(page).toHaveURL(/\/rechnungen\/[0-9a-f-]{36}$/);
});

test("BWA: Warum? erklärt die Abweichung zum Vorjahr, Anteil je Zeile und Kennzahlen über der Tabelle (#1635)", async ({ page }) => {
  await gehe(page, `/auswertungen/bwa?jahr=${YEAR}&zeitraum=jahr&vergleich=vorjahr`);
  await test.step("BWA: Warum? erklärt die Abweichung zum Vorjahr nach Kontakt", async () => {
    const tabelle = page.getByRole("table", { name: `BWA ${YEAR}` });
    await tabelle.getByRole("link", { name: "Erlöse aus betrieblicher Tätigkeit" }).click();
    const details = page.getByRole("region", { name: `Erlöse aus betrieblicher Tätigkeit · ${YEAR}` });
    const warum = details.getByRole("region", { name: "Warum?" });
    await expect(warum).toBeVisible();
    await expect(warum.getByRole("rowheader", { name: "Abweichung der Zeile" })).toBeVisible();
    // Die Erlöse kommen aus bezahlten Rechnungen (Grundbestand), deren Kunde ist ein Kontakt
    await expect(warum.getByRole("link").first()).toHaveAttribute("href", /\/kontakte\/[0-9a-f-]{36}$/);
  });
  await test.step("BWA: Anteil je Zeile und Kennzahlen über der Tabelle (#1635)", async () => {
    const tabelle = page.getByRole("table", { name: `BWA ${YEAR}` });
    // Die Spalte „Anteil“ steht direkt nach dem Betrag des Zeitraums
    await expect(tabelle.locator("thead th").nth(2)).toHaveText("Anteil");
    const anteil = (zeile: string) =>
      tabelle
        .locator("tbody tr")
        .filter({ has: page.getByRole("rowheader", { name: zeile, exact: true }) })
        .locator("td")
        .nth(1);
    await expect(anteil("Summe der Erlöse")).toHaveText("100,0\u00a0%");
    await expect(anteil("Summe der Betriebseinnahmen")).toHaveText("–");
    await expect(anteil("Gewinn laut EÜR")).toHaveText("–");

    const kennzahlen = page.getByRole("region", { name: "Kennzahlen" });
    for (const name of ["Rohertragsquote", "Personalkostenquote", "Kostenquote", "Umsatzrendite"])
      await expect(kennzahlen.getByText(name, { exact: true })).toBeVisible();
    await expect(kennzahlen.getByText("Aufschlag", { exact: true })).toHaveCount(0);
    await expect(kennzahlen.getByText("ohne Umsatzsteuer, in % der Erlöse")).toBeVisible();
    // Mit Vergleich steht der Wert des Vorjahres klein darunter, ohne Vergleich nicht
    await expect(kennzahlen.getByText(`${YEAR - 1}:`)).toHaveCount(4);
    await page.getByRole("combobox", { name: "Vergleich", exact: true }).selectOption("keiner");
    await expect(kennzahlen.getByText(`${YEAR - 1}:`)).toHaveCount(0);
  });
});

test("BWA: freier Zeitraum von–bis", async ({ page }) => {
  await gehe(page, `/auswertungen/bwa?jahr=${YEAR}&zeitraum=jahr`);
  await page.getByLabel("Zeitraum", { exact: true }).selectOption("frei");
  const form = page.getByRole("form", { name: "Freier Zeitraum" });
  await form.getByLabel("Von").fill(`${YEAR}-03-01`);
  await form.getByLabel("Bis").fill(`${YEAR}-05-15`);
  await form.getByRole("button", { name: "Anzeigen" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`BWA 01.03.${YEAR}–15.05.${YEAR}`);
  await expect(page.getByRole("columnheader", { name: `01.03.–15.05.${YEAR - 1}` })).toBeVisible();
});

test("BWA: leere Zeilen anzeigen, der Schalter bleibt beim Wechsel von Zeitraum und Zeile in der Adresse", async ({ page }) => {
  await gehe(page, `/auswertungen/bwa?jahr=${YEAR}&zeitraum=jahr`);
  const tabelle = page.getByRole("table", { name: `BWA ${YEAR}` });
  const zeilen = tabelle.locator("tbody tr");
  const schalter = page.getByRole("checkbox", { name: "Leere Zeilen anzeigen" });
  await expect(schalter).not.toBeChecked();
  await expect(tabelle.getByRole("rowheader", { name: "Gewinn laut EÜR" })).toBeVisible();
  const ohneLeere = await zeilen.count();
  expect(ohneLeere).toBeLessThan(FORM43.length);

  await schalter.check();
  await expect(page).toHaveURL(/[?&]leer=1/);
  await expect(zeilen).toHaveCount(FORM43.length);

  await page.getByLabel("Zeitraum", { exact: true }).selectOption("q1");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`BWA 1. Quartal ${YEAR}`);
  await expect(page).toHaveURL(/[?&]leer=1/);
  await expect(page.getByRole("table", { name: `BWA 1. Quartal ${YEAR}` }).locator("tbody tr")).toHaveCount(FORM43.length);

  await page.getByLabel("Vergleich").selectOption("vorperiode");
  await expect(page).toHaveURL(/[?&]leer=1/);
  await page.getByRole("link", { name: "Erlöse aus betrieblicher Tätigkeit" }).click();
  await expect(page.getByRole("region", { name: `Erlöse aus betrieblicher Tätigkeit · 1. Quartal ${YEAR}` })).toBeVisible();
  await expect(page).toHaveURL(/[?&]leer=1/);
  await expect(schalter).toBeChecked();

  await schalter.uncheck();
  await expect(page).not.toHaveURL(/[?&]leer=/);
  await expect(page.getByRole("table", { name: `BWA 1. Quartal ${YEAR}` }).locator("tbody tr")).not.toHaveCount(FORM43.length);
});

test("BWA: Umsatzsteuer-Zahlung ohne Beleg führt zur markierten Buchung im Kontenblatt (#1635)", async ({ page }) => {
  await gehe(page, `/auswertungen/bwa?jahr=${YEAR}&zeitraum=jahr&vergleich=keiner`);
  await page
    .getByRole("table", { name: `BWA ${YEAR}` })
    .getByRole("link", { name: "Umsatzsteuer-Zahlungen" })
    .click();
  const details = page.getByRole("region", { name: `Umsatzsteuer-Zahlungen · ${YEAR}` });
  // Der Grundbestand bucht 234,00 € als „Umsatzsteuer an das Finanzamt“ (SKR03 1780, SKR04 3820)
  await details.getByRole("link", { name: /^Bank · Konto (1780|3820)$/ }).click();
  await expect(page).toHaveURL(/\/konten\/(1780|3820)\?.*von=\d{4}-\d{2}-\d{2}&bis=\d{4}-\d{2}-\d{2}#buchung-[0-9a-f-]{36}$/);
  const markiert = page.locator("tr[aria-current]");
  await expect(markiert).toHaveCount(1);
  await expect(markiert).toHaveAttribute("id", new URL(page.url()).hash.slice(1));
  await expect(markiert).toContainText("234,00");
  await expect(markiert).toBeInViewport();
  // Der Fokus steht auf der Zeile: Tab geht von dort weiter, ein Screenreader liest sie vor
  await expect(markiert).toBeFocused();
  // Auch beim Laden der Adresse, etwa aus einem Lesezeichen
  await page.reload();
  await expect(page.locator("tr[aria-current]")).toHaveCount(1);
  await expect(page.locator("tr[aria-current]")).toBeInViewport();
  await expect(page.locator("tr[aria-current]")).toBeFocused();
});

test("BWA: Hinweis auf Unvollständiges führt zur Bank (#1635)", async ({ page }) => {
  await gehe(page, `/auswertungen/bwa?jahr=${YEAR}&zeitraum=jahr&vergleich=keiner`);
  // Der Grundbestand lässt den Zahlungseingang von Rheinpixel offen. Ob das Girokonto bis zum Ende des Zeitraums reicht, hängt vom
  // Tag des Laufs ab (Anfang Januar liegen die Daten im Dezember, e2e/daten.ts); das prüfen bwa.test.ts und vollstaendigkeit.test.ts
  const hinweis = page
    .getByRole("status")
    .filter({ hasText: "1 Zahlungseingang im Zeitraum noch nicht zugeordnet; fehlt in den Erlösen, wenn es eine Einnahme ist." });
  await expect(hinweis).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Rechnungsentw" })).toHaveCount(0);
  // Das Einzelunternehmen rechnet nach Zahlung (Form 43): Der offene Eingang verfälscht die Zahlen und steht für sich, seine Aktion
  // ist ein neutraler Knopf rechts (DESIGN.md, Hinweis mit Aktion)
  await expect(hinweis).toHaveClass(/\bbanner-aktion\b/);
  const zurBank = hinweis.getByRole("link", { name: "Zur Bank" });
  await expect(zurBank).toHaveClass(/^btn btn-sm$/);
  // Das Icon bleibt klein, der Text nimmt den Platz, der Knopf steht am rechten Rand und in seiner Farbe, nicht der des Hinweises
  const lage = await hinweis.evaluate((banner) => {
    const knopf = banner.querySelector(".btn")!;
    const innen = banner.getBoundingClientRect().right - parseFloat(getComputedStyle(banner).paddingRight);
    return {
      icon: Math.round(banner.querySelector("svg")!.getBoundingClientRect().width),
      abstandRechts: Math.round(innen - knopf.getBoundingClientRect().right),
      knopfFarbe: getComputedStyle(knopf).color,
      hinweisFarbe: getComputedStyle(banner).color,
    };
  });
  expect(lage).toMatchObject({ icon: 18, abstandRechts: 0 });
  expect(lage.knopfFarbe).not.toBe(lage.hinweisFarbe);
  await zurBank.click();
  await expect(page).toHaveURL(/\/bank\?konto=alle$/);
});

test("BWA: Die Pfeile blättern um den gewählten Zeitraum, der Vergleich bleibt; von–bis ohne Pfeile (#2112)", async ({ page }) => {
  await gehe(page, `/auswertungen/bwa?jahr=${YEAR}&zeitraum=q1&vergleich=keiner`);
  const wahl = page.locator(".page-head").getByRole("navigation", { name: "Zeitraum wählen" });
  await wahl.getByRole("link", { name: `Vorquartal 4. Quartal ${YEAR - 1}` }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`BWA 4. Quartal ${YEAR - 1}`);
  await expect(wahl.getByLabel("Zeitraum", { exact: true })).toHaveValue("q4");
  await expect(wahl.getByLabel("Jahr", { exact: true })).toHaveValue(String(YEAR - 1));
  await expect(page.getByLabel("Vergleich")).toHaveValue("keiner");
  await wahl.getByLabel("Zeitraum", { exact: true }).selectOption("m12");
  await wahl.getByRole("link", { name: `Folgemonat Januar ${YEAR}` }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`BWA Januar ${YEAR}`);

  await wahl.getByLabel("Zeitraum", { exact: true }).selectOption("frei");
  await expect(page.getByRole("form", { name: "Freier Zeitraum" })).toBeVisible();
  await expect(wahl.getByRole("link")).toHaveCount(0);
  await expect(wahl.getByLabel("Jahr", { exact: true })).toBeDisabled();
});

test("BWA: Export als CSV und PDF, genau die gezeigte Auswahl ohne aufgeklappte Zeile (#1635)", async ({ page }) => {
  await gehe(page, `/auswertungen/bwa?jahr=${YEAR}&zeitraum=q1&vergleich=vorperiode&leer=1&zeile=erloese`);
  const kopf = page.locator(".page-head");
  const csv = kopf.getByRole("link", { name: "CSV" });
  await expect(csv).toHaveAttribute("href", `/api/auswertungen/bwa/csv?jahr=${YEAR}&zeitraum=q1&vergleich=vorperiode&leer=1`);
  const download = page.waitForEvent("download");
  await csv.click();
  const datei = await download;
  // Der Betrieb aus dem Grundbestand hinten, ohne den freistehenden „·“ (#2535)
  expect(datei.suggestedFilename()).toBe(`BWA-${YEAR}-Q1-Mustermann-IT-Max-Mustermann.csv`);
  const text = await readFile((await datei.path())!, "utf8");
  expect(text).toContain(`Zeitraum;1. Quartal ${YEAR} (01.01.${YEAR}–31.03.${YEAR})`);
  expect(text).toContain(`Vergleich;Vorperiode: 4. Quartal ${YEAR - 1}`);
  // „Leere Zeilen anzeigen“: jede Zeile der Form
  // Die Überleitung ohne „+ “, sonst setzte der Formelschutz ein Hochkomma davor
  for (const d of FORM43) expect(text).toContain(`\r\n${d.label.replace(/^\+ /, "")};`);
  expect(text).toContain("\r\nZeile;Konto;Bezeichnung;");

  const pdf = kopf.getByRole("link", { name: "PDF" });
  await expect(pdf).toHaveAttribute("href", `/api/auswertungen/bwa/pdf?jahr=${YEAR}&zeitraum=q1&vergleich=vorperiode&leer=1`);
  const pdfDownload = page.waitForEvent("download");
  await pdf.click();
  const pdfDatei = await pdfDownload;
  expect(pdfDatei.suggestedFilename()).toBe(`BWA-${YEAR}-Q1-Mustermann-IT-Max-Mustermann.pdf`);
  expect((await readFile((await pdfDatei.path())!)).subarray(0, 5).toString("latin1")).toBe("%PDF-");
});

test("BWA: ohne Plan für das Jahr sagt ein Hinweis, warum der Vergleich entfällt (#1611)", async ({ page }) => {
  await gehe(page, `/auswertungen/bwa?jahr=${YEAR - 4}&zeitraum=q1`);
  const vergleich = page.getByRole("combobox", { name: "Vergleich", exact: true });
  await vergleich.selectOption({ label: "Plan" });
  await expect(page).toHaveURL(/vergleich=plan/);
  await expect(page.getByRole("note").filter({ hasText: `Für ${YEAR - 4} gibt es noch keinen Plan.` })).toBeVisible();
  await expect(vergleich.locator("option:checked")).toHaveText("Plan entfällt");
  await expect(page.getByRole("columnheader", { name: "Abweichung" })).toHaveCount(0);
});

test.describe("BWA mit gespeichertem Plan", () => {
  planSperre(test, "allein");

  test("BWA: Vergleich mit dem Plan, Richtung mit Wort, noch offen im Jahr und Herkunft, hell, dunkel und am Handy (#1611)", async ({ page }) => {
    const bezeichnung = "MieteHalleNordOstSehrLangeUnunterbrocheneBezeichnungFuerDenUmbruchUndPdfNachweis1611OhneLeerzeichen";
    const sql = testClient(databaseUrlFuer(), { max: 1, onnotice: () => {} });
    // Je Monat 1 Mio. € Raumkosten: weit über allem, was andere Dateien nebenher buchen
    const [plan] = await sql`insert into business_plans (fiscal_year, period_from, period_to, basis_from, basis_to, distribution, adjustment, adjustments)
    values (${YEAR}, ${`${YEAR}-01-01`}, ${`${YEAR}-12-31`}, ${`${YEAR - 1}-01-01`}, ${`${YEAR - 1}-12-31`}, 'gleichmaessig', 0, '{}') returning id`;
    try {
      await sql`insert into business_plan_values (plan_id, cost_type, source, label, amounts)
      values (${plan!.id}, 'raum', 'hand', ${bezeichnung}, to_jsonb(array_fill(100000000::bigint, array[12])))`;
      await gehe(page, `/auswertungen/bwa?jahr=${YEAR}&zeitraum=q1&vergleich=plan`);
      const tabelle = page.getByRole("table", { name: `BWA 1. Quartal ${YEAR}` });
      for (const name of [`Plan Q1/${YEAR}`, "Zum Plan", `Plan kumuliert Jan–Mär ${YEAR}`, "Noch offen im Jahr"])
        await expect(tabelle.getByRole("columnheader", { name, exact: true })).toBeVisible();
      const raum = tabelle.getByRole("row", { name: /^Raumkosten/ });
      await expect(raum).toContainText("3.000.000,00");
      await expect(raum).toContainText("Unter Plan");
      await expect(raum).not.toContainText("Ergebnis besser");
      await expect(page.getByText("Über Plan ist bei Erlösen, Erträgen und Ergebnissen besser")).toBeVisible();
      await expect(raum.locator(".status-detail")).toHaveCount(0);

      const textBox = async (locator: Locator) =>
        locator.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const rect = range.getBoundingClientRect();
          return { y: rect.y, height: rect.height };
        });
      const wort = await textBox(raum.locator(".status-text"));
      const label = await textBox(raum.getByRole("link", { name: "Raumkosten", exact: true }));
      const zahl = await textBox(raum.locator("td").nth(0));
      // 2 px decken nur die Schriftmetrik von 13 px Status und 14 px Tabelle ab, nicht den bisherigen Versatz um eine Textzeile.
      expect(Math.abs(wort.y - label.y), "Richtungswort und Label auf der ersten Textzeile").toBeLessThanOrEqual(2);
      expect(Math.abs(wort.y - zahl.y), "Richtungswort und Zahl auf der ersten Textzeile").toBeLessThanOrEqual(2);
      await expect(tabelle.getByRole("rowheader", { name: "Ergebnis ohne Umsatzsteuer" })).toBeVisible();

      await raum.getByRole("link", { name: "Raumkosten" }).click();
      const herkunft = page.getByRole("region", { name: `Raumkosten · 1. Quartal ${YEAR}` }).getByRole("region", { name: "Woher der Plan kommt" });
      await expect(herkunft.getByRole("row", { name: /Von Hand/ })).toContainText("3.000.000,00");
      await expect(herkunft.getByRole("row", { name: /Von Hand/ })).toContainText(bezeichnung);
      await expect(page.getByRole("region", { name: "Warum?" })).toHaveCount(0);

      for (const modus of ["hell", "dunkel"]) {
        await page.evaluate((m) => localStorage.setItem("haben-modus", m), modus);
        await page.reload();
        await expect(herkunft).toBeVisible();
        expect(await axeVerstoesse(page), modus).toEqual([]);
      }
      await page.setViewportSize(HANDY);
      const herkunftsTabelle = herkunft.getByRole("table", { name: "Woher der Plan kommt" });
      await expect(herkunftsTabelle).toBeVisible();
      expect(await herkunftsTabelle.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    } finally {
      await sql`delete from business_plan_values where plan_id = ${plan!.id}`;
      await sql`delete from business_plans where id = ${plan!.id}`;
      await sql.end();
    }
  });
});

test("BWA am Handy (320 und 390 px): Vergleich über die ganze Breite, CSV und PDF füllen die Zeile darunter (#1635)", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await gehe(page, `/auswertungen/bwa?jahr=${YEAR}&zeitraum=jahr`);
  for (const breite of [320, 390]) {
    await page.setViewportSize({ width: breite, height: 800 });
    const kopf = page.locator(".page-head .actions");
    const vergleich = kopf.getByRole("combobox", { name: "Vergleich", exact: true });
    await expect(vergleich).toHaveValue("vorjahr");
    const box = async (l: Locator) => (await l.boundingBox())!;
    const [zeile, auswahl, csv, pdf] = await Promise.all([
      box(kopf),
      box(vergleich),
      box(kopf.getByRole("link", { name: "CSV" })),
      box(kopf.getByRole("link", { name: "PDF" })),
    ]);
    expect(Math.round(auswahl.width), "Auswahl so breit wie die Zeile").toBe(Math.round(zeile.width));
    // „Vorjahreszeitraum“ ganz zu lesen: die gewählte Option ist nicht breiter als die Auswahl ohne Pfeil und Innenabstand
    const passt = await vergleich.evaluate((el: HTMLSelectElement) => {
      const stil = getComputedStyle(el);
      const mass = document.createElement("span");
      mass.style.font = stil.font;
      mass.style.whiteSpace = "pre";
      mass.textContent = el.selectedOptions[0]!.text;
      document.body.append(mass);
      const text = mass.getBoundingClientRect().width;
      mass.remove();
      return text <= el.clientWidth - parseFloat(stil.paddingLeft) - parseFloat(stil.paddingRight);
    });
    expect(passt, "Vorjahreszeitraum nicht abgeschnitten").toBe(true);
    // CSV und PDF in einer eigenen Zeile unter der Auswahl, zusammen so breit wie sie
    expect(csv.y).toBeGreaterThanOrEqual(auswahl.y + auswahl.height);
    expect(Math.round(pdf.y)).toBe(Math.round(csv.y));
    expect(Math.round(csv.x)).toBe(Math.round(auswahl.x));
    expect(Math.round(pdf.x + pdf.width)).toBe(Math.round(auswahl.x + auswahl.width));
    // Nicht rechts abgeschnitten, auch nicht von einem Vorfahren (DESIGN.md, Seitenkopf)
    expect(pdf.x + pdf.width).toBeLessThanOrEqual(breite);
  }
});
