import { waehleKategorie } from "./kategorie.ts";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { testClient } from "../src/server/test-db-client.ts";
import { currentDay, YEAR } from "./daten.ts";
import { type Durchlauf, databaseUrlFuer } from "./durchlaeufe.ts";
import { bestaetigen, durchlaufSeite, ohneAxeVerstoesse, belegLoeschen, weitereAngabenOeffnen } from "./einrichtung.ts";
import { LAPTOP } from "./kopfzeile.ts";
import { abzugEinspielen } from "./abzug.ts";
import { receiptJpeg } from "./belegbild.ts";
import { bezahlungWaehlen, nettoEintragen } from "./beleg-positionen.ts";
import { abgearbeitet, gehe } from "./warten.ts";

/**
 * Abschnitt von belege-steuern (#1742) mit eigenem Server und eigener Datenbank, parallel zu den anderen Abschnitten:
 * Belege in Fremdwährung mit Kurs von Hand und aus dem Abruf beim BMF (nachgebaut in e2e/bmf-stub.ts) und die Kursliste.
 * Beginnt mit dem Abzug nach Einrichtung und Steuerdaten in belege-steuern.spec.ts (e2e/abzug.ts).
 */

const DURCHLAUF = "belege-steuern-fremdwaehrung" satisfies Durchlauf;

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

test("Fremdwährung: Kurs von Hand mit der Monatsauswahl, fehlende Angaben stehen am Feld (#928)", async () => {
  await go("/einstellungen?bereich=waehrung");
  const form = page.getByRole("form", { name: "Kurs von Hand" });
  const waehrung = form.getByLabel("Währung", { exact: true });
  const monat = form.getByLabel("Monat", { exact: true });
  await form.getByRole("button", { name: "Kurs speichern" }).click();
  await expect(waehrung).toBeFocused();
  await expect(waehrung).toHaveAccessibleDescription("Trag die Währung ein.");
  await expect(monat).toHaveAccessibleDescription("Wähle den Monat.");
  await waehrung.fill("ISK");
  await monat.click();
  await page
    .getByRole("dialog", { name: "Monat wählen" })
    .getByRole("button", { name: `Januar ${YEAR}` })
    .click();
  await expect(monat).not.toHaveAttribute("aria-invalid");
  await form.getByLabel("1 EUR = …", { exact: true }).fill("152,3");
  await form.getByRole("button", { name: "Kurs speichern" }).click();
  await expect(page.getByText("Kurs gespeichert.")).toBeVisible();
  await expect(monat).toContainText("Monat wählen");
  // Nach dem Speichern zeigt die Liste den Monat des Kurses (#1040); der Monat steht dann in der Auswahl, nicht in der Zeile
  const karte = page.getByRole("region", { name: "Umsatzsteuer-Umrechnungskurse" });
  await expect(karte.getByRole("combobox", { name: "Monat" })).toHaveValue(`${YEAR}-01`);
  const zeile = karte.getByRole("row").filter({ hasText: "ISK" });
  await expect(zeile).toContainText("von Hand");
  await zeile.getByRole("button", { name: "Löschen" }).click();
  await expect(zeile).toHaveCount(0);
});

test("Fremdwährung: Freigabe wartet auf den Kurs und wird nach Übernahme gebucht (#2653)", async ({ browser }) => {
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  let kursAufraeumen = false;
  try {
    // Der Abzug enthält für diesen Monat und diese Währung keinen Kurs; der Test ruft keinen Dienst des BMF auf.
    expect(await sql`select 1 from exchange_rates where currency = 'USD' and month = ${`${YEAR}-01`}`).toHaveLength(0);
    kursAufraeumen = true;
    await go("/belege");
    await page
      .locator("input[type=file][multiple]")
      .setInputFiles([{ name: "kurs-wartend.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Kurs Wartend GmbH") }]);
    await expect(page.getByText("kurs-wartend.jpg: abgelegt.")).toBeVisible();
    await page
      .getByRole("link", { name: /kurs-wartend\.jpg/ })
      .first()
      .click();
    await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
    const belegUrl = page.url();
    const id = belegUrl.split("/").pop()!;
    await page.getByLabel("Lieferant", { exact: true }).fill("Kurs Wartend GmbH");
    await page.getByLabel("Rechnungsnummer").fill("KURS-2653");
    await page.getByLabel("Belegdatum").fill(`${YEAR}-01-15`);
    await weitereAngabenOeffnen(page);
    await page.getByLabel("Währung", { exact: true }).fill("USD");
    await nettoEintragen(page, "108,00", 1, "USD");
    await waehleKategorie(page.getByLabel("Kategorie"), "telefon");
    await bezahlungWaehlen(page, "privat");
    await page.locator(".page-head").getByRole("button", { name: "Speichern" }).click();
    await page.waitForLoadState("networkidle");
    await page.locator(".page-head").getByRole("button", { name: "Buchen", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Beleg buchen?" })).toContainText("Der Beleg wartet");
    await bestaetigen(page, "Buchen");
    await expect(page.getByText(/Haben bucht ihn dann so, wie du ihn freigegeben hast/)).toBeVisible();
    await go("/belege");
    await expect(page.getByRole("link", { name: /Kurs Wartend GmbH/ })).toContainText("Wartend");
    expect(await sql`select id from journal_entries where source_type = 'document' and source_id = ${id}`).toHaveLength(0);
    const [freigabe] = await sql`select wartend_von from documents where id = ${id}`;
    expect(freigabe!.wartend_von).toBeTruthy();

    // Die Vorprüfung nennt die Sendesperre nur im betroffenen Zeitraum; es wird nichts an ELSTER gesendet.
    await go(`/umsatzsteuer/${YEAR}-01`);
    await expect(page.getByText(/1 Beleg wartet auf den Umrechnungskurs/)).toContainText("Gesendet wird erst danach");
    await go(`/umsatzsteuer/${YEAR}-02`);
    await expect(page.getByText(/1 Beleg wartet auf den Umrechnungskurs/)).toHaveCount(0);

    await go("/einstellungen?bereich=waehrung");
    await expect(page.getByText(`USD 01/${YEAR} (1 Beleg)`, { exact: false })).toBeVisible();
    const form = page.getByRole("form", { name: "Kurs von Hand" });
    await form.getByLabel("Währung", { exact: true }).fill("USD");
    await form.getByLabel("Monat", { exact: true }).click();
    await page
      .getByRole("dialog", { name: "Monat wählen" })
      .getByRole("button", { name: `Januar ${YEAR}` })
      .click();
    await form.getByLabel("1 EUR = …", { exact: true }).fill("1,08");
    await form.getByRole("button", { name: "Kurs speichern" }).click();
    await expect(page.getByText(/Kurs gespeichert\. 1 Beleg oder Entwurf in Euro umgerechnet\./)).toBeVisible();
    const [vorlaeufig] = await sql`select status, exchange_rate_source, locked_at from documents where id = ${id}`;
    expect(vorlaeufig).toMatchObject({ status: "wartend", exchange_rate_source: "ust_vorlaeufig", locked_at: null });
    expect(await sql`select id from journal_entries where source_type = 'document' and source_id = ${id}`).toHaveLength(0);

    // Die hochgeladene BMF-Datei nimmt denselben Serverweg wie ein amtlicher Abruf, ohne externes Netz.
    await page.getByLabel("Jahr der Datei").fill(String(YEAR));
    await page.getByLabel("Datei", { exact: true }).setInputFiles({
      name: "bmf.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Land;ISO-Code;Januar\nUSA;USD;1,08\n"),
    });
    await expect(page.getByText(/1 Kurs gelesen:/)).toBeVisible();
    await go(belegUrl);
    await expect(page.getByText(/Der Beleg ist festgeschrieben/)).toBeVisible();
    await expect.poll(async () => (await sql`select status from documents where id = ${id}`)[0]?.status).toBe("gebucht");
    const [gebucht] = await sql`select exchange_rate, exchange_rate_source, net, tax, gross, locked_at from documents where id = ${id}`;
    expect(gebucht).toMatchObject({ exchange_rate: "1.080000", exchange_rate_source: "ust", net: 10_000, tax: 1_900, gross: 11_900 });
    expect(gebucht!.locked_at).not.toBeNull();
    expect(await sql`select id from journal_entries where source_type = 'document' and source_id = ${id}`).toHaveLength(1);
    const akteure = await sql`select distinct actor from audit_log where table_name = 'journal_entries'
      and row_id in (select id::text from journal_entries where source_type = 'document' and source_id = ${id})`;
    expect(akteure.map((a) => a.actor)).toEqual([freigabe!.wartend_von]);
  } finally {
    if (kursAufraeumen) await sql`delete from exchange_rates where currency = 'USD' and month = ${`${YEAR}-01`}`;
    await sql.end();
  }
});

test("Fremdwährung: Abruf aktualisiert den Hinweis vor der Erfolgsmeldung (#2653)", async ({ browser }) => {
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  const heute = currentDay();
  const januar = heute.slice(5, 7) === "01";
  const jahr = Number(heute.slice(0, 4)) - (januar ? 1 : 0);
  const monat = januar ? "12" : "01";
  const kursmonat = `${jahr}-${monat}`;
  let kursAufraeumen = false;
  try {
    expect(await sql`select 1 from exchange_rates where currency = 'XTS'`).toHaveLength(0);
    kursAufraeumen = true;
    await go("/belege");
    await page
      .locator("input[type=file][multiple]")
      .setInputFiles([{ name: "abruf-wartend.jpg", mimeType: "image/jpeg", buffer: await receiptJpeg(browser, "Abruf Wartend GmbH") }]);
    await expect(page.getByText("abruf-wartend.jpg: abgelegt.")).toBeVisible();
    await page
      .getByRole("link", { name: /abruf-wartend\.jpg/ })
      .first()
      .click();
    await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
    const id = page.url().split("/").pop()!;
    await page.getByLabel("Lieferant", { exact: true }).fill("Abruf Wartend GmbH");
    await page.getByLabel("Rechnungsnummer").fill("ABRUF-2653");
    await page.getByLabel("Belegdatum").fill(`${kursmonat}-15`);
    await weitereAngabenOeffnen(page);
    await page.getByLabel("Währung", { exact: true }).fill("XTS");
    await nettoEintragen(page, "108,00", 1, "XTS");
    await waehleKategorie(page.getByLabel("Kategorie"), "telefon");
    await bezahlungWaehlen(page, "privat");
    await page.locator(".page-head").getByRole("button", { name: "Speichern" }).click();
    await page.locator(".page-head").getByRole("button", { name: "Buchen", exact: true }).click();
    await bestaetigen(page, "Buchen");
    await expect(page.getByText(/Haben bucht ihn dann so, wie du ihn freigegeben hast/)).toBeVisible();
    expect((await sql`select status from documents where id = ${id}`)[0]?.status).toBe("wartend");
    expect(await sql`select id from journal_entries where source_type = 'document' and source_id = ${id}`).toHaveLength(0);

    await go("/einstellungen?bereich=waehrung");
    const warnung = page.getByText(`XTS ${monat}/${jahr} (1 Beleg)`, { exact: false });
    await expect(warnung).toBeVisible();

    // Die Ladeantworten bleiben zurückgehalten, bis der Abruf fertig ist. Der Observer merkt sich auch eine nur kurz
    // gleichzeitig mit der Erfolgsmeldung sichtbare Warnung; der Test hängt nicht von einem Screenshot-Zeitpunkt ab.
    await page.evaluate(() => {
      const state = window as typeof window & { alterHinweisBeiErfolg?: boolean };
      state.alterHinweisBeiErfolg = false;
      new MutationObserver(() => {
        const text = document.body.textContent ?? "";
        if (text.includes("Abgerufen bis") && /Belege warten auf (Kurse|den Kurs):?[^.]*XTS/.test(text)) state.alterHinweisBeiErfolg = true;
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    let freigeben!: () => void;
    const sperre = new Promise<void>((resolve) => {
      freigeben = resolve;
    });
    let geladen!: () => void;
    const ladeanfrage = new Promise<void>((resolve) => {
      geladen = resolve;
    });
    await page.route("**/_serverFn/**", async (route) => {
      if (route.request().method() === "GET") {
        geladen();
        await sperre;
      }
      await route.continue();
    });
    try {
      await page.getByRole("button", { name: "Kurse jetzt abrufen" }).click();
      await ladeanfrage;
      expect((await sql`select status from documents where id = ${id}`)[0]?.status).toBe("gebucht");
      // Der Router kann ohne sync die Erfolgsmeldung zeigen, obwohl die Ladeanfragen noch blockiert sind.
      await abgearbeitet(page);
      await expect(page.getByText(/Abgerufen bis/)).toBeHidden();
    } finally {
      freigeben();
      await page.unrouteAll({ behavior: "wait" });
    }
    await expect(page.getByText(/Abgerufen bis/)).toBeVisible();
    await expect(warnung).toBeHidden();
    expect(await page.evaluate(() => (window as typeof window & { alterHinweisBeiErfolg?: boolean }).alterHinweisBeiErfolg)).toBe(false);
    expect(await sql`select id from journal_entries where source_type = 'document' and source_id = ${id}`).toHaveLength(1);
  } finally {
    if (kursAufraeumen) await sql`delete from exchange_rates where currency = 'XTS'`;
    await sql.end();
  }
});

test("Fremdwährung: fachlich abgelehnte Endbuchung bleibt nach Reload am Beleg sichtbar (#2653)", async ({ browser }) => {
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  let kursAufraeumen = false;
  try {
    expect(await sql`select 1 from exchange_rates where currency = 'CHF' and month = ${`${YEAR}-02`}`).toHaveLength(0);
    kursAufraeumen = true;
    await go("/belege");
    await page.locator("input[type=file][multiple]").setInputFiles({
      name: "kurs-fehler.jpg",
      mimeType: "image/jpeg",
      buffer: await receiptJpeg(browser, "Kurs Fehler GmbH"),
    });
    await expect(page.getByText("kurs-fehler.jpg: abgelegt.")).toBeVisible();
    await page
      .getByRole("link", { name: /kurs-fehler\.jpg/ })
      .first()
      .click();
    await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
    const belegUrl = page.url();
    const id = belegUrl.split("/").pop()!;
    await page.getByLabel("Lieferant", { exact: true }).fill("Kurs Fehler GmbH");
    await page.getByLabel("Rechnungsnummer").fill("KURS-FEHLER-2653");
    await page.getByLabel("Belegdatum").fill(`${YEAR}-02-15`);
    await weitereAngabenOeffnen(page);
    await page.getByLabel("Währung", { exact: true }).fill("CHF");
    await nettoEintragen(page, "1000000,00", 1, "CHF");
    await waehleKategorie(page.getByLabel("Kategorie"), "telefon");
    await bezahlungWaehlen(page, "kasse");
    await page.locator(".page-head").getByRole("button", { name: "Speichern" }).click();
    await page.waitForLoadState("networkidle");
    await page.locator(".page-head").getByRole("button", { name: "Buchen", exact: true }).click();
    await bestaetigen(page, "Buchen");
    await expect.poll(async () => (await sql`select status from documents where id = ${id}`)[0]?.status).toBe("wartend");

    // Erst mit Kurs kann Haben erkennen, dass die Kasse für die Barzahlung nicht ausreicht.
    await go("/einstellungen?bereich=waehrung");
    await page.getByLabel("Jahr der Datei").fill(String(YEAR));
    await page.getByLabel("Datei", { exact: true }).setInputFiles({
      name: "bmf-fehler.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Land;ISO-Code;Februar\nSchweiz;CHF;0,95\n"),
    });
    await expect(page.getByText(/1 Kurs gelesen:/)).toBeVisible();
    const [stand] = await sql`select status, locked_at, wartend_fehler from documents where id = ${id}`;
    expect(stand).toMatchObject({ status: "neu", locked_at: null, wartend_fehler: expect.stringMatching(/Kassenbestand.*negativ/) });
    expect(await sql`select id from journal_entries where source_type = 'document' and source_id = ${id}`).toHaveLength(0);
    await go(belegUrl);
    await expect(page.getByText(/Die Freigabe ist verfallen/)).toContainText(stand!.wartend_fehler);
    await page.reload();
    await expect(page.getByText(/Die Freigabe ist verfallen/)).toContainText(stand!.wartend_fehler);
    // Offen liegen gelassen, führte das Löschen eines späteren Belegs hierher statt zur Liste
    await belegLoeschen(page);
    await page.waitForURL(/\/belege(\?.*)?$/);
  } finally {
    if (kursAufraeumen) await sql`delete from exchange_rates where currency = 'CHF' and month = ${`${YEAR}-02`}`;
    await sql.end();
  }
});

/** Kurse in Monaten weit vor dem Testjahr, damit kein Beleg des Durchlaufs sie nutzt; die Tests räumen sie wieder ab */
const KURS_JAHR = YEAR - 3;

async function kurseAnlegen(): Promise<void> {
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  try {
    await sql`insert into exchange_rates (currency, month, rate, source) values
      ('CHF', ${`${KURS_JAHR}-01`}, '0.94', 'bmf'), ('USD', ${`${KURS_JAHR}-01`}, '1.08', 'bmf'),
      ('CHF', ${`${KURS_JAHR}-02`}, '0.95', 'bmf'), ('GBP', ${`${KURS_JAHR}-02`}, '0.85', 'bmf'),
      ('USD', ${`${KURS_JAHR}-02`}, '1.09', 'bmf'), ('JPY', ${`${KURS_JAHR}-02`}, '160.5', 'manuell')
      on conflict do nothing`;
  } finally {
    await sql.end();
  }
}

async function kurseEntfernen(): Promise<void> {
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1 });
  try {
    await sql`delete from exchange_rates where month like ${`${KURS_JAHR}-%`}`;
  } finally {
    await sql.end();
  }
}

test("Fremdwährung: Kurse nach Monat, nach Währung und nur eigene (#1040)", async () => {
  await kurseAnlegen();
  try {
    await go("/einstellungen?bereich=waehrung");
    const karte = page.getByRole("region", { name: "Umsatzsteuer-Umrechnungskurse" });
    const zeilen = karte.locator("tbody tr");
    // Ohne Wahl der neueste Monat, ohne Spalte für den Monat
    await expect(karte.getByRole("combobox", { name: "Monat" })).toHaveValue(`${KURS_JAHR}-02`);
    await expect(zeilen).toHaveCount(4);
    await expect(karte.getByRole("columnheader", { name: "Monat" })).toHaveCount(0);
    await karte.getByRole("searchbox", { name: "Währung filtern" }).fill("us");
    await expect(zeilen).toHaveCount(1);
    await expect(zeilen).toContainText("USD");
    await karte.getByRole("combobox", { name: "Monat" }).selectOption(`${KURS_JAHR}-01`);
    await expect(zeilen).toHaveCount(1);
    await expect(zeilen).toContainText("1,08");
    await karte.getByRole("searchbox", { name: "Währung filtern" }).fill("");

    await karte.getByRole("button", { name: "Nach Währung" }).click();
    await expect(karte.getByRole("button", { name: "Nach Währung" })).toHaveAttribute("aria-pressed", "true");
    await expect(karte.getByRole("combobox", { name: "Währung" })).toHaveValue("USD");
    await expect(zeilen).toHaveCount(2);
    await expect(zeilen.first()).toContainText(`02/${KURS_JAHR}`);
    await karte.getByRole("combobox", { name: "Währung" }).selectOption("GBP");
    await expect(zeilen).toHaveCount(1);

    await karte.getByRole("button", { name: "Nur eigene (1)" }).click();
    await expect(zeilen).toHaveCount(1);
    await expect(zeilen).toContainText("JPY");
    await zeilen.getByRole("button", { name: "Löschen" }).click();
    await expect(page.getByText("Kurs gelöscht.")).toBeVisible();
    // Ohne eigene Kurse fällt die Ansicht auf den Monat zurück
    await expect(karte.getByRole("button", { name: /^Nur eigene/ })).toHaveCount(0);
    await expect(karte.getByRole("button", { name: "Nach Monat" })).toHaveAttribute("aria-pressed", "true");
  } finally {
    await kurseEntfernen();
  }
});

test("Fremdwährung: Kursliste am Handy ohne seitliches Scrollen und ohne axe-Verstöße, hell und dunkel (#1040)", async () => {
  await kurseAnlegen();
  const vorher = page.viewportSize();
  try {
    for (const modus of ["hell", "dunkel"]) {
      for (const viewport of [LAPTOP, { width: 375, height: 812 }]) {
        await page.setViewportSize(viewport);
        await page.evaluate((m) => localStorage.setItem("haben-modus", m), modus);
        await go("/einstellungen?bereich=waehrung");
        const karte = page.getByRole("region", { name: "Umsatzsteuer-Umrechnungskurse" });
        await expect(karte.getByRole("button", { name: "Nur eigene (1)" })).toBeVisible();
        const ueberstand = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(ueberstand, `${modus}, ${viewport.width} px: seitliches Scrollen`).toBeLessThanOrEqual(1);
        const kante = await karte.evaluate((el) => el.getBoundingClientRect().right);
        const gruppe = await karte.getByRole("group", { name: "Darstellung der Kurse" }).evaluate((el) => el.getBoundingClientRect().right);
        expect(gruppe, `${modus}, ${viewport.width} px: Umschalter ragt aus der Karte`).toBeLessThanOrEqual(kante);
        const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
        expect(
          violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
          `${modus}, ${viewport.width} px`,
        ).toEqual([]);
      }
    }
  } finally {
    await page.evaluate(() => localStorage.setItem("haben-modus", "hell"));
    if (vorher) await page.setViewportSize(vorher);
    await kurseEntfernen();
  }
});

test("Seiten mit den Daten dieses Abschnitts ohne axe-Verstöße", async () => {
  await ohneAxeVerstoesse(page, ["/einstellungen?bereich=waehrung", "/belege"]);
});

test("Keine Fehler im Browser", async () => {
  expect(pageErrors).toEqual([]);
});
