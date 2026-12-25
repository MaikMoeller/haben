import type { Server } from "node:http";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type postgres from "postgres";
import { testClient } from "../src/server/test-db-client.ts";
import { currentDay } from "./daten.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { axeVerstoesse, durchlaufSeite, einrichten, zahlungsdienstleisterKontoSchritt } from "./einrichtung.ts";
import { anfragen, APPLE, appleBerichtAblegen, GOOGLE, googleBerichtAblegen, monatPlus, storesAttrappe } from "./stores-attrappe.ts";
import { aufgeklappt, gehe, mitServerAufrufen } from "./warten.ts";

/**
 * Google Play und App Store (#2099) in eigener, leerer Datenbank (Projekt „stores-abruf“, e2e/durchlaeufe.ts), je Store:
 * Konto und Zugang anlegen, Finanzberichte abrufen, erneut abrufen ohne Dubletten, ein neuer Monat; zuletzt den Zugang zum
 * App Store entfernen und neu eintragen. Einen Abruf gibt es nur im Abschnitt „Google Play und App Store“ unter
 * Verbindungen; Zeile, Seitenkopf und „Alle abrufen“ haben keinen, das ⋯ am Konto führt zum Abschnitt. Alle Server fragen
 * die nachgebauten APIs in stores-attrappe.ts (playwright.config.ts). Status und Hinweise des Kontos nach einem Fehler prüft
 * bank-store.spec.ts.
 */

test.describe.configure({ mode: "serial" });

/** Sein Bericht kommt erst später dazu */
const VORMONAT = monatPlus(currentDay().slice(0, 7), -1);
/** „Berichte ab Monat“, der erste abgerufene */
const ERSTER = monatPlus(VORMONAT, -1);
/** Liegt vor „Berichte ab Monat“: Haben darf ihn nicht abrufen */
const DAVOR = monatPlus(VORMONAT, -2);

const STORES = [
  {
    store: "googleplay",
    name: "Google Play",
    kennung: GOOGLE.email,
    dateiname: "servicekonto.json",
    dateifeld: "Schlüssel des Servicekontos (.json)",
    schluessel: GOOGLE.schluesseldatei(),
    fremderSchluessel: GOOGLE.fremdeSchluesseldatei(),
    abgelehnt: "Google Play lehnt den Zugang ab: Google lehnt das Servicekonto ab (invalid_grant: Invalid JWT Signature.)",
    angaben: { "Cloud-Storage-URI": `gs://${GOOGLE.bucket}/earnings` },
    // 59,495798 − 8,924370 bzw. 84,033613 − 12,605042 − 8,403361 + 1,260504
    erster: { ref: `googleplay-earnings-${ERSTER}`, amount: 5057 },
    zweiter: { ref: `googleplay-earnings-${VORMONAT}`, amount: 6429 },
    neuerBericht: () =>
      googleBerichtAblegen(VORMONAT, [
        ["Charge", "84.033613"],
        ["Google fee", "-12.605042"],
        ["Charge refund", "-8.403361"],
        ["Google fee refund", "1.260504"],
      ]),
  },
  {
    store: "appstore",
    name: "App Store",
    kennung: `Key ID ${APPLE.keyId}`,
    dateiname: `AuthKey_${APPLE.keyId}.p8`,
    dateifeld: "Schlüssel (.p8)",
    schluessel: APPLE.schluesseldatei(),
    fremderSchluessel: APPLE.fremdeSchluesseldatei(),
    abgelehnt: "App Store lehnt den Zugang ab: Zugriff abgelehnt: Authentication credentials are missing or invalid.",
    // Die Key ID liest Haben aus dem Dateinamen
    angaben: { "Issuer ID": APPLE.issuerId, "Vendor-Nummer": APPLE.vendor },
    // 3 × 3,49 − 1 × 3,49 bzw. 5 × 3,49
    erster: { ref: `appstore-finance-${ERSTER}-EUR`, amount: 698 },
    zweiter: { ref: `appstore-finance-${VORMONAT}-EUR`, amount: 1745 },
    neuerBericht: () => appleBerichtAblegen(VORMONAT, [["DE", 5, 349]]),
  },
] as const;
const APP_STORE = STORES[1];

let page: Page;
let pageErrors: string[] = [];
let stores: Server;

test.beforeAll(async ({ browser }) => {
  ({ page, pageErrors } = await durchlaufSeite(browser));
  stores = await storesAttrappe();
  googleBerichtAblegen(DAVOR, [["Charge", "1.00"]]);
  googleBerichtAblegen(ERSTER, [
    ["Charge", "59.495798"],
    ["Google fee", "-8.924370"],
  ]);
  appleBerichtAblegen(DAVOR, [["DE", 1, 100]]);
  appleBerichtAblegen(ERSTER, [
    ["DE", 3, 349],
    ["FR", -1, 349],
  ]);
});

test.afterAll(async () => {
  await page.context().close();
  await new Promise((resolve) => stores?.close(resolve));
});

test.afterEach(() => {
  expect(pageErrors).toEqual([]);
});

async function mitDatenbank<T>(arbeit: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = testClient(databaseUrlFuer("stores-abruf"), { max: 1, onnotice: () => {} });
  try {
    return await arbeit(sql);
  } finally {
    await sql.end();
  }
}

/** Alle Umsätze im Konto des Stores, der älteste zuerst */
const umsaetze = (store: string) =>
  mitDatenbank(async (sql) => [
    ...(await sql`select t.bank_reference as ref, t.amount from bank_transactions t join bank_accounts a on a.id = t.bank_account_id
      where a.provider = ${store} order by t.booking_date, t.bank_reference`),
  ]);
/** Je Zugang der letzte Abruf; jeder gelungene setzt ihn neu, auch einer ohne Anfrage */
const letzteAbrufe = () => mitDatenbank(async (sql) => [...(await sql`select store, last_sync_at from store_connections order by store`)]);
const berichte = (store: string) => mitDatenbank(async (sql) => (await sql`select part from store_reports where store = ${store}`).length);

const abschnitt = () => page.locator("details", { has: page.getByRole("heading", { name: "Google Play und App Store" }) });
const formular = (name: string) => page.getByRole("form", { name, exact: true });
/** Zeile des Kontos in der Tabelle „Zahlungsdienstleister“ */
const zeile = (name: string) => page.getByRole("region", { name: "Zahlungsdienstleister", exact: true }).getByRole("row").filter({ hasText: name });

/** Einstellungen › Bank ohne den Anker des Abschnitts; der hielte ihn auch ohne Zugang sichtbar */
async function zumAbschnitt() {
  await gehe(page, "/einstellungen?bereich=bank");
  if ((await abschnitt().getAttribute("open")) === null) await abschnitt().locator("summary").click();
  await aufgeklappt(abschnitt());
}

async function monatWaehlen(feld: Locator, monat: string) {
  await feld.click();
  const wahl = page.getByRole("dialog", { name: "Monat wählen" });
  const name = new Intl.DateTimeFormat("de-DE", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${monat}-01T00:00:00Z`));
  // Vorgewählt ist der Januar des laufenden Jahres
  if (monat.slice(0, 4) < currentDay().slice(0, 4)) await wahl.getByRole("button", { name: "Vorheriges Jahr" }).click();
  await wahl.getByRole("button", { name }).click();
}

async function zugangEintragen({ name, dateifeld, dateiname, angaben }: (typeof STORES)[number], schluessel: string) {
  const datei = { name: dateiname, mimeType: "application/octet-stream", buffer: Buffer.from(schluessel) };
  await formular(name).getByLabel(dateifeld).setInputFiles(datei);
  for (const [feld, wert] of Object.entries(angaben)) await formular(name).getByLabel(feld).fill(wert);
}

/** Ruft im Abschnitt ab; gibt zurück, was Haben dabei bei der nachgebauten API gefragt hat */
async function abrufen(name: string, meldung: string): Promise<string[]> {
  anfragen.length = 0;
  await formular(name).getByRole("button", { name: "Jetzt abrufen" }).click();
  await expect(formular(name).getByRole("status")).toContainText(meldung);
  return [...anfragen];
}

/** Die Anfragen eines Abrufs: bei Google Anmeldung, eine Listenseite je Bericht und die neuen Dateien, bei Apple je offenem Monat eine */
const erwarteteAnfragen = {
  googleplay: (seiten: number, neu: string[]) => [
    "POST /token",
    ...Array.from({ length: seiten }, () => `GET /storage/v1/b/${GOOGLE.bucket}/o`),
    ...neu.map((monat) => `GET /storage/v1/b/${GOOGLE.bucket}/o/earnings/earnings_${monat.replace("-", "")}_1234567890-1.zip`),
  ],
  appstore: (monate: string[]) => monate.map((monat) => `GET /v1/financeReports ${monatPlus(monat, 3)}`),
};

test("Einrichtung", async () => {
  await einrichten(page);
});

for (const s of STORES) {
  const { store, name, kennung, erster, zweiter } = s;
  test(`${name}: Konto anlegen, ein fremder Schlüssel wird abgelehnt, der richtige geprüft und verschlüsselt gespeichert`, async () => {
    const konto = await zahlungsdienstleisterKontoSchritt(page, name);
    await konto.getByRole("button", { name: "Konto anlegen" }).click();
    await page.waitForURL("**/einstellungen?bereich=bank#stores");
    await aufgeklappt(abschnitt());
    await expect(zeile(name).locator(".verbindung-kennung")).toHaveText(`${name} · Abruf nicht eingerichtet`);

    const form = formular(name);
    await zugangEintragen(s, s.fremderSchluessel);
    await monatWaehlen(form.getByLabel("Berichte ab Monat"), ERSTER);
    await form.getByRole("button", { name: "Prüfen und speichern" }).click();
    await expect(form.getByText(s.abgelehnt)).toBeVisible();
    expect(await mitDatenbank((sql) => sql`select store from store_connections where store = ${store}`)).toHaveLength(0);

    await zugangEintragen(s, s.schluessel);
    await form.getByRole("button", { name: "Prüfen und speichern" }).click();
    await expect(form.getByText(`Zugang zu ${name} geprüft und verschlüsselt gespeichert.`)).toBeVisible();
    await expect(form.getByText(kennung, { exact: true })).toBeVisible();
    await expect(form.getByText("0 Berichte im Archiv · noch nicht abgerufen")).toBeVisible();
    const [zugang] = await mitDatenbank(
      (sql) => sql`select position('PRIVATE KEY' in encode(ciphertext, 'escape')) as klartext from store_connections where store = ${store}`,
    );
    expect(zugang).toEqual({ klartext: 0 });
    // Die Prüfung holt noch keinen Bericht ins Konto
    expect(await umsaetze(store)).toEqual([]);
  });

  test(`${name}: Jetzt abrufen im Abschnitt holt den ersten Bericht ins Archiv und den Monat als Umsatz ins Konto`, async () => {
    await zumAbschnitt();
    const gefragt = await abrufen(name, `1 neue Berichte im Archiv. 1 neue Umsätze in ${name}.`);
    expect(gefragt).toEqual(store === "googleplay" ? erwarteteAnfragen.googleplay(2, [ERSTER]) : erwarteteAnfragen.appstore([ERSTER, VORMONAT]));
    await expect(formular(name).getByText(`1 Berichte im Archiv, zuletzt ${ERSTER} · abgerufen am`)).toBeVisible();
    expect(await umsaetze(store)).toEqual([erster]);
    expect(await axeVerstoesse(page), `Abschnitt der Stores mit ${name}`).toEqual([]);
  });

  test(`${name}: kein Abruf an der Zeile und im Seitenkopf, ⋯ führt zum Abschnitt; ein zweiter Abruf dort legt nichts doppelt an`, async () => {
    await gehe(page, "/einstellungen?bereich=bank");
    await expect(zeile(name).locator(".verbindung-kennung")).toHaveText(`${name} · Abruf`);
    await expect(zeile(name).getByRole("button", { name: `${name} jetzt abrufen` })).toHaveCount(0);
    await zeile(name)
      .getByRole("button", { name: `Weitere Aktionen für ${name}` })
      .click();
    await expect(page.getByRole("menuitem", { name: "Name und Zweck …" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /abrufen/ })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await gehe(page, "/bank");
    await page
      .getByRole("navigation", { name: "Konten" })
      .getByRole("link", { name: new RegExp(`^${name}`) })
      .click();
    const kopf = page.locator(".page-head");
    // Die Berichte kommen nur über den Abruf: keine Datei (#3940)
    const verbindung = kopf.getByRole("button", { name: "Verbindung bearbeiten" });
    await expect(verbindung).toBeVisible();
    await expect(kopf.getByRole("button", { name: "Jetzt abrufen" })).toHaveCount(0);
    await page.getByRole("button", { name: `Aktionen für ${name}` }).click();
    const menue = page.getByRole("menu", { name: `Aktionen für ${name}` });
    await expect(menue.getByRole("menuitem", { name: "Kontoauszüge" })).toBeVisible();
    await expect(menue.getByRole("menuitem", { name: /abrufen|Datei importieren/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await verbindung.click();
    await page.waitForURL("**/einstellungen?bereich=bank#stores");
    await aufgeklappt(abschnitt());

    const gefragt = await abrufen(name, `Keine neuen Berichte. 0 neue Umsätze in ${name}.`);
    expect(gefragt).toEqual(store === "googleplay" ? erwarteteAnfragen.googleplay(2, []) : erwarteteAnfragen.appstore([VORMONAT]));
    expect(await umsaetze(store)).toEqual([erster]);
    expect(await berichte(store)).toBe(1);
  });

  test(`${name}: Der nächste Monatsbericht kommt dazu, der erste nicht noch einmal`, async () => {
    s.neuerBericht();
    const gefragt = await abrufen(name, `1 neue Berichte im Archiv. 1 neue Umsätze in ${name}.`);
    expect(gefragt).toEqual(store === "googleplay" ? erwarteteAnfragen.googleplay(3, [VORMONAT]) : erwarteteAnfragen.appstore([VORMONAT]));
    expect(await umsaetze(store)).toEqual([erster, zweiter]);
    const nochmal = await abrufen(name, `Keine neuen Berichte. 0 neue Umsätze in ${name}.`);
    expect(nochmal).toEqual(store === "googleplay" ? erwarteteAnfragen.googleplay(3, []) : []);
    expect(await umsaetze(store)).toEqual([erster, zweiter]);
    expect(await berichte(store)).toBe(2);
  });
}

test("Alle abrufen unter Verbindungen fragt die Stores nicht, sie haben am Konto keinen Abruf", async () => {
  await gehe(page, "/einstellungen?bereich=bank");
  await expect(abschnitt().locator("summary")).toContainText("Google Play verbunden · App Store verbunden");
  // Der App Store hätte hier nichts zu fragen, beide Monate liegen schon im Archiv: Einen Abruf zeigt nur seine Zeit am Zugang
  const vorher = await letzteAbrufe();
  expect(vorher).toHaveLength(2);
  anfragen.length = 0;
  await mitServerAufrufen(page, () => page.getByRole("button", { name: "Alle abrufen" }).click(), { keinerNoetig: true });
  expect(anfragen).toEqual([]);
  expect(await letzteAbrufe()).toEqual(vorher);
});

test("App Store: Zugang entfernen und ab demselben Monat neu eintragen legt nichts doppelt an, Google Play bleibt verbunden", async () => {
  const { store, name, erster, zweiter } = APP_STORE;
  await zumAbschnitt();
  await formular(name).getByRole("button", { name: "Entfernen" }).click();
  await page
    .getByRole("dialog", { name: `Zugang zu ${name} entfernen?` })
    .getByRole("button", { name: "Entfernen" })
    .click();
  await expect(formular(name).getByText("Zugang entfernt.")).toBeVisible();
  await expect(zeile(name).locator(".verbindung-kennung")).toHaveText(`${name} · Abruf nicht eingerichtet`);
  await expect(zeile("Google Play").locator(".verbindung-kennung")).toHaveText("Google Play · Abruf");
  expect(await mitDatenbank(async (sql) => [...(await sql`select store from store_connections`)])).toEqual([{ store: "googleplay" }]);
  expect(await umsaetze(store)).toEqual([erster, zweiter]);

  await zumAbschnitt();
  await zugangEintragen(APP_STORE, APP_STORE.schluessel);
  await monatWaehlen(formular(name).getByLabel("Berichte ab Monat"), ERSTER);
  await formular(name).getByRole("button", { name: "Prüfen und speichern" }).click();
  await expect(formular(name).getByText("2 Berichte im Archiv")).toBeVisible();
  // Beide Monate liegen schon im Archiv, Haben fragt sie nicht noch einmal ab
  expect(await abrufen(name, `Keine neuen Berichte. 0 neue Umsätze in ${name}.`)).toEqual([]);
  expect(await umsaetze(store)).toEqual([erster, zweiter]);
  expect(await berichte(store)).toBe(2);
});
