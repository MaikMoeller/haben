import { expect, test, type Browser, type Page } from "@playwright/test";
import { receiptJpeg } from "./belegbild.ts";
import { currentYear } from "./daten.ts";
import { databaseUrlFuer, portFuer } from "./durchlaeufe.ts";
import { alleFristenZeigen, kontaktAnlegen, einrichten, rechnungFestschreiben } from "./einrichtung.ts";
import { gehe, warteAufSeite } from "./warten.ts";

/*
 * Was aus früheren Jahren noch offen ist (#1110): Die Tabellen der offenen Posten zeigen den Stand von heute,
 * unabhängig vom gewählten Jahr. Über der Tabelle steht, wie viele Posten aus früheren Jahren stammen, und die
 * Spalte „Jahr“ kennzeichnet sie. Am Handy gibt es die Spalte nicht, dort hängt der Vermerk an der Fälligkeit.
 * Beide Tabellen rechnen für sich (auswertungen.tsx): offene Forderungen aus Rechnungen, offene Verbindlichkeiten
 * aus gebuchten Belegen, die über die Bank zu zahlen sind. Eigener Durchlauf, damit die Belege und Rechnungen aus
 * dem Vorjahr nicht die Zahlen der übrigen Tests verschieben.
 */

test.describe.configure({ mode: "serial" });

const CUSTOMER = { name: "Klintwerk Digital GmbH", street: "Werkstraße 8", zip: "24103", city: "Kiel" };
const JAHR = currentYear();
const KUNDE = `${CUSTOMER.name} · ${CUSTOMER.city}`;
/** Lieferant eines Belegs, der aus dem Vorjahr noch offen ist */
const LIEFERANT = "Hafenwerft Druck GmbH";
/** Das Jahr, aus dem der Beleg stammt */
const BELEG_JAHR = JAHR - 1;
const BELEG_DATUM = `${BELEG_JAHR}-09-15`;
/** Netto und Steuer des Belegs; 297,50 € brutto steht in keiner anderen Zeile der Seite */
const BELEG = { net: 25_000, tax: 4_750, brutto: "297,50" };
/** Der Vorgang, unter dem die Servermodule buchen (GoBD-Trigger, wie in beleg-storno.spec.ts) */
const ACTOR = "e2e-vorjahre";
const BREITEN = {
  desktop: { width: 1440, height: 900 },
  handy: { width: 390, height: 844 },
} as const;

let page: Page;
let closeDatabase: (() => Promise<void>) | undefined;
const errors: string[] = [];

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ locale: "de-DE", timezoneId: "Europe/Berlin", viewport: BREITEN.desktop })).newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await einrichten(page);
  await kontaktAnlegen(page, CUSTOMER);
  // Zwei Rechnungen aus früheren Jahren, beide ohne Zahlung: eine aus dem Vorjahr, eine aus dem Jahr davor
  await rechnungFestschreiben(page, { customer: KUNDE, date: `${JAHR - 1}-06-03`, lines: [["Wartung Altjahr", "1", "100,00"]], gross: "119,00" });
  await rechnungFestschreiben(page, { customer: KUNDE, date: `${JAHR - 2}-11-30`, lines: [["Lizenz Altjahr", "1", "200,00"]], gross: "238,00" });
  // Ein gebuchter, noch nicht bezahlter Beleg aus dem Vorjahr: er zählt in der zweiten Tabelle, nicht in der ersten
  await belegAusVorjahr(browser);
});

test.afterAll(async () => {
  await closeDatabase?.();
  await page?.context().close();
  expect(errors).toEqual([]);
});

/**
 * Beleg aus einem früheren Jahr anlegen, buchen und offen lassen. Über die Oberfläche wären das Upload, Beträge,
 * Speichern und „Buchen“; die offene Verbindlichkeit entsteht so genauso, ohne Direkt-SQL auf
 * documents, bank_transactions oder das Journal (GoBD-Trigger). Vorbild ist beleg-storno.spec.ts: erst die
 * Umgebung der eigenen Datenbank, dann die Servermodule dynamisch laden, damit sie sie benutzen.
 */
async function belegAusVorjahr(browser: Browser): Promise<void> {
  const url = databaseUrlFuer("vorjahre");
  if (!new URL(url).pathname.endsWith("_e2e")) throw new Error("Eigene E2E-Datenbank fehlt.");
  Object.assign(process.env, {
    DATABASE_URL: url,
    BETTER_AUTH_SECRET: "e2e-geheimnis-mindestens-zweiunddreissig-zeichen",
    BETTER_AUTH_URL: `http://localhost:${portFuer("vorjahre")}`,
    HABEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    DOCUMENTS_DIR: `${process.env.E2E_DOCUMENTS_DIR ?? "test-results/e2e-belege"}-vorjahre`,
  });
  const documents = await import("../src/server/modules/belege/index.ts");
  const { id } = await documents.uploadDocument(ACTOR, { bytes: await receiptJpeg(browser, LIEFERANT), filename: "vorjahr.jpg" });
  await documents.updateDocument(ACTOR, id, {
    supplierName: LIEFERANT,
    supplierUstId: "",
    invoiceNumber: "V-4711",
    documentDate: BELEG_DATUM,
    dueDate: null,
    // „Bank“ macht den Beleg zur Verbindlichkeit; gebucht und ohne Zuordnung bleibt er offen
    payment: "bank",
    note: "",
    amounts: [{ taxRate: 1900, net: BELEG.net, tax: BELEG.tax }],
    positions: [{ category: "software", taxRate: 1900, net: BELEG.net }],
  });
  await documents.bookDocument(ACTOR, id);
  closeDatabase = (await import("../src/server/db/index.ts")).closeDatabase;
}

const forderungen = (p: Page) => p.getByRole("region", { name: "Offene Forderungen", exact: true });
const verbindlichkeiten = (p: Page) => p.getByRole("region", { name: "Offene Verbindlichkeiten", exact: true });
const zeile = (p: Page, jahr: number) =>
  forderungen(p)
    .getByRole("row")
    .filter({ has: p.locator("td.jahr", { hasText: String(jahr) }) });
const verbindlichkeit = (p: Page) =>
  verbindlichkeiten(p)
    .getByRole("row")
    .filter({ has: p.locator("td.jahr", { hasText: String(BELEG_JAHR) }) });

// Das Farbschema ändert keine dieser Aussagen, deshalb nur hell; beide Breiten bleiben
for (const [geraet, viewport] of Object.entries(BREITEN)) {
  test(`${geraet}: Vorjahresposten sind über der Tabelle gezählt und in der Zeile gekennzeichnet`, async () => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: "light" });
    await gehe(page, `/auswertungen?jahr=${JAHR}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(`Auswertungen ${JAHR}`);

    // Die Zeile über der Tabelle nennt Zahl und Betrag, die Tabellen selbst bleiben beim Stand von heute
    const hinweis = forderungen(page).getByText(/offene[rn]? Posten? aus (einem |früheren )/);
    await expect(hinweis).toBeVisible();
    await expect(hinweis).toContainText("2 offene Posten aus früheren Jahren");
    await expect(hinweis).toContainText("357,00");

    for (const jahr of [JAHR - 1, JAHR - 2]) {
      await expect(zeile(page, jahr)).toHaveCount(1);
      if (geraet === "desktop") {
        // Die Spalte „Jahr“ trägt das Jahr des Postens und hebt das Vorjahr hervor
        await expect(zeile(page, jahr).locator("td.jahr")).toHaveText(String(jahr));
        await expect(zeile(page, jahr).locator("td.jahr")).toHaveClass(/vorjahr/);
      } else {
        // Am Handy fehlt die Spalte; der Vermerk steht sichtbar an der Fälligkeit (toContainText sähe auch Verstecktes)
        await expect(zeile(page, jahr).locator("td.jahr")).toBeHidden();
        await expect(zeile(page, jahr).locator(".vorjahr-handy")).toBeVisible();
        await expect(zeile(page, jahr).locator(".vorjahr-handy")).toContainText(`aus ${jahr}`);
      }
    }

    // Die zweite Tabelle zählt und summiert für sich: der gebuchte, unbezahlte Beleg aus dem Vorjahr
    const hinweisBelege = verbindlichkeiten(page).getByText(/offene[rn]? Posten? aus (einem |früheren )/);
    await expect(hinweisBelege).toBeVisible();
    await expect(hinweisBelege).toContainText("1 offener Posten aus einem früheren Jahr");
    await expect(hinweisBelege).toContainText(BELEG.brutto);

    const zeileBeleg = verbindlichkeit(page);
    await expect(zeileBeleg).toHaveCount(1);
    await expect(zeileBeleg).toContainText(LIEFERANT);
    await expect(zeileBeleg).toContainText(BELEG.brutto);
    if (geraet === "desktop") {
      // Auch hier trägt die Spalte „Jahr“ das Jahr des Belegs; der Vermerk an der Fälligkeit bleibt dem Handy
      await expect(zeileBeleg.locator("td.jahr")).toHaveText(String(BELEG_JAHR));
      await expect(zeileBeleg.locator("td.jahr")).toHaveClass(/vorjahr/);
      await expect(zeileBeleg.locator(".vorjahr-handy")).toBeHidden();
    } else {
      // Ohne die Spalte „Jahr“ hängt der Vermerk an der Fälligkeit
      await expect(zeileBeleg.locator("td.jahr")).toBeHidden();
      await expect(zeileBeleg.locator(".vorjahr-handy")).toBeVisible();
      await expect(zeileBeleg.locator(".vorjahr-handy")).toContainText(`aus ${BELEG_JAHR}`);
    }

    // Nichts ist abgeschnitten, auch nicht am schmalen Handy
    const ueberstand = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(ueberstand, "waagerechter Überstand").toBeLessThanOrEqual(0);
  });
}

test("Ohne Vorjahresposten steht die Zeile nicht da", async () => {
  await page.setViewportSize(BREITEN.desktop);
  await page.emulateMedia({ colorScheme: "light" });
  // Im Jahr davor gibt es nur den Posten aus dem Jahr davor: für 2025 ist nichts vor 2025 offen
  await gehe(page, `/auswertungen?jahr=${JAHR - 2}`);
  await expect(forderungen(page).getByText(/Posten? aus einem früheren Jahr|Posten aus früheren Jahren/)).toHaveCount(0);
  // Der Beleg aus dem Vorjahr ist an diesem Stichtag nicht aus einem früheren Jahr
  await expect(verbindlichkeiten(page).getByText(/Posten? aus einem früheren Jahr|Posten aus früheren Jahren/)).toHaveCount(0);
});

/*
 * Der Schalter „Heute“ / „31.12.“ (#1110, Schritt 2): Er steht für ein vergangenes Jahr in der Jahresleiste, der Stand
 * steht in der Adresse, und ein Wechsel des Jahres nimmt ihn mit — eine Ansicht zeigt durchgehend denselben Tag.
 * Ob Zahlungen nach dem Stichtag zurückgerechnet werden, prüft stichtag-offene-posten.test.ts an der Datenbank;
 * hier geht es um die Bedienung und die Adresse.
 */
test("Der Stichtag 31.12. steht in der Adresse und bleibt beim Jahreswechsel", async () => {
  await page.setViewportSize(BREITEN.desktop);
  await page.emulateMedia({ colorScheme: "light" });
  await gehe(page, `/auswertungen?jahr=${BELEG_JAHR}`);

  const schalter = page.getByRole("group", { name: "Stand der offenen Posten" });
  const heute = schalter.getByRole("link", { name: "Heute", exact: true });
  const jahresende = schalter.getByRole("link", { name: `31.12.${BELEG_JAHR}`, exact: true });
  await expect(schalter).toBeVisible();
  await expect(heute).toHaveAttribute("aria-current", "page");
  expect(await jahresende.getAttribute("aria-current")).toBeNull();

  await jahresende.click();
  await warteAufSeite(page);
  expect(new URL(page.url()).searchParams.get("stichtag")).toBe("31.12.");
  await expect(jahresende).toHaveAttribute("aria-current", "page");
  expect(await heute.getAttribute("aria-current")).toBeNull();
  await expect(page.getByText(`Stand 31.12.${BELEG_JAHR}: die offenen Posten`, { exact: false })).toBeVisible();

  // Der Abschlussstand zeigt dieselben Posten: am 31.12. waren Rechnung und Beleg noch offen
  await expect(page.getByRole("heading", { level: 1 })).toContainText(`Auswertungen ${BELEG_JAHR}`);
  await expect(zeile(page, BELEG_JAHR)).toHaveCount(1);
  await expect(verbindlichkeit(page)).toHaveCount(1);

  // Ein anderes Jahr erbt den Stichtag; im laufenden Jahr gibt es den Schalter nicht
  await page
    .getByRole("navigation", { name: "Jahr wählen" })
    .getByLabel("Jahr", { exact: true })
    .selectOption(String(BELEG_JAHR - 1));
  await warteAufSeite(page);
  const adresse = new URL(page.url());
  expect(adresse.searchParams.get("jahr")).toBe(String(BELEG_JAHR - 1));
  expect(adresse.searchParams.get("stichtag")).toBe("31.12.");

  await gehe(page, `/auswertungen?jahr=${JAHR}`);
  await expect(page.getByRole("group", { name: "Stand der offenen Posten" })).toHaveCount(0);
});

test("Überfällige Fristen: gleich auf Fristen, Übersicht und Voranmeldung, ab dem ersten Buchungsmonat (#2103)", async () => {
  // Nichts aus den Vorjahren ist abgegeben: Voranmeldungen ab dem ersten Buchungsmonat und die Erklärungen sind überfällig
  await gehe(page, "/fristen");
  await alleFristenZeigen(page);
  const ueberfaellig = page.getByRole("rowgroup", { name: /^Überfällig/ });
  // Ohne die Zeile der Serie, die den Stand ihres ersten Termins wiederholt
  const zeilen = ueberfaellig.getByRole("row").filter({ has: page.getByRole("link") });
  expect(await zeilen.count()).toBeGreaterThan(1);
  await expect(zeilen.locator(".status-label")).toHaveText(Array(await zeilen.count()).fill("Überfällig"));
  await expect(zeilen.first()).toContainText(/seit \d+ Tagen/);
  // Die Übersicht schreibt die Voranmeldung aus
  const aelteste = (await zeilen.first().getByRole("link").textContent())!.replace(/^UStVA/, "Umsatzsteuer-Voranmeldung");
  const voranmeldung = zeilen.getByRole("link", { name: /^UStVA/ }).first();
  const zeitraum = (await voranmeldung.getAttribute("href"))!;

  // Übersicht: ein Eintrag zu den Fristen, der die älteste nennt, nicht nur die Voranmeldung des letzten Zeitraums
  await gehe(page, "/");
  const aufgabe = page.locator('section[aria-labelledby="todo-heading"] a[href="/fristen"]');
  await expect(aufgabe).toHaveCount(1);
  await expect(aufgabe).toContainText(aelteste);
  await expect(aufgabe).toContainText(/Fristen überfällig|Überfällig seit/);

  // /umsatzsteuer öffnet den ältesten offenen Zeitraum der Fristen, und der sagt „Überfällig“
  await gehe(page, "/umsatzsteuer");
  expect(new URL(page.url()).pathname).toBe(zeitraum);
  await expect(page.locator(".page-head .status-label")).toHaveText("Überfällig");
});

test("Beginn der Fristen: erste Voranmeldung und Jahreserklärung aus Haben blenden frühere aus, leer zählt wieder alles (#3662)", async () => {
  const zeilen = page.getByRole("rowgroup", { name: /^Überfällig/ }).getByRole("link");
  const firma = async () => {
    await page.getByRole("button", { name: "Speichern", exact: true }).first().click();
    await expect(page.getByText("Firmendaten gespeichert.")).toBeVisible();
  };
  await gehe(page, "/fristen");
  await expect(page.getByRole("link", { name: "Beginn ändern" })).toHaveCount(0);

  await gehe(page, "/einstellungen?bereich=firma");
  const monat = page.getByLabel("Erste Voranmeldung aus Haben");
  await expect(monat).toHaveText("Ab der ersten Buchung");
  await monat.click();
  await page.getByRole("button", { name: "Nächstes Jahr" }).click();
  await page.getByRole("button", { name: `Januar ${JAHR + 1}` }).click();
  await page.getByLabel("Erste Jahreserklärung aus Haben").click();
  await page.getByRole("option", { name: String(JAHR), exact: true }).click();
  await firma();

  await gehe(page, "/fristen");
  await expect(page.getByText(`Voranmeldungen ab Januar ${JAHR + 1}, Jahreserklärungen ab ${JAHR}, frühere stehen hier nicht.`)).toBeVisible();
  await expect(zeilen).toHaveCount(0);

  // Der Link führt zu den Feldern, auch am Handy; dort bleibt beides im Bild
  await page.setViewportSize(BREITEN.handy);
  await page.getByRole("link", { name: "Beginn ändern" }).click();
  await expect(monat).toBeInViewport({ ratio: 1 });
  await expect(monat).toBeFocused();
  await expect(monat).toHaveAccessibleDescription(new RegExp(`^Januar ${JAHR + 1} `));
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await expect(monat).toHaveText(`Januar ${JAHR + 1}`);
  await monat.click();
  await page.getByRole("dialog", { name: "Monat wählen" }).getByRole("button", { name: "Ab der ersten Buchung" }).click();
  await expect(monat).toHaveText("Ab der ersten Buchung");
  await expect(monat).toBeFocused();
  await page.getByLabel("Erste Jahreserklärung aus Haben").click();
  await page.getByRole("option", { name: "Ab der ersten Buchung" }).click();
  await firma();
  await page.setViewportSize(BREITEN.desktop);

  await gehe(page, "/fristen");
  await expect(page.getByRole("link", { name: "Beginn ändern" })).toHaveCount(0);
  await expect(zeilen.first()).toBeVisible();
});

/*
 * Konten (#2106): Im Einzelunternehmen trägt die Saldenliste nichts aus dem Vorjahr vor. Die Kacheln heißen deshalb nach
 * dem Konto statt „Offene Forderungen“ und „Offene Verbindlichkeiten“ und verweisen auf die offenen Posten von heute.
 */
test("Konten: Forderungen und Verbindlichkeiten heißen nach dem Konto und verweisen auf die offenen Posten", async () => {
  await page.setViewportSize(BREITEN.desktop);
  await page.emulateMedia({ colorScheme: "light" });
  await gehe(page, `/konten?jahr=${JAHR}`);
  const kennzahlen = page.getByLabel("Kennzahlen");
  const karte = (label: string) => kennzahlen.locator(".card").filter({ has: page.locator(".kpi-label").getByText(label, { exact: true }) });
  await expect(kennzahlen.locator(".kpi-label").getByText(/^Offene /)).toHaveCount(0);

  // Im laufenden Jahr ist nichts auf 1400 und 1600 gebucht; offen sind die Rechnungen und der Beleg aus früheren Jahren
  await expect(karte("Forderungen (1400)")).toContainText("Saldo ohne Vortrag aus dem Vorjahr");
  await expect(karte("Forderungen (1400)").getByRole("link", { name: /^heute offen: 357,00\s€$/ })).toBeVisible();
  const verweis = karte("Verbindlichkeiten (1600)").getByRole("link", { name: new RegExp(`^heute offen: ${BELEG.brutto}\\s€$`) });
  await expect(karte("Verbindlichkeiten (1600)")).toContainText("Saldo ohne Vortrag aus dem Vorjahr");
  await verweis.click();
  await expect(page).toHaveURL(/\/auswertungen#payables$/);
  await expect(verbindlichkeit(page)).toHaveCount(1);
});
