import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";
import type postgres from "postgres";
import { testClient } from "../src/server/test-db-client.ts";
import { ANONYMOUS, day, SESSION, USER, YEAR } from "./daten.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { abgearbeitet, gehe, warteAufSeite } from "./warten.ts";

/*
 * Anmeldestatus im App-Layout (#2250): beforeLoad fragt getAuthState nicht neu ab, wenn eine Liste nach einer Tipp-Pause
 * nur ihre Suche in die Adresse schreibt; ein Seitenwechsel fragt weiter. Abmelden und eine am Server beendete Sitzung
 * greifen wie bisher. Abgemeldet und beendet werden eigene Sitzungen, nicht die der übrigen Tests.
 */
test.use({ storageState: SESSION });

/** Der Monat, in dem der Grundbestand Rechnungen bucht: Dort hat das Journal Zeilen und damit das Suchfeld */
const JOURNAL = `/buchungen?jahr=${YEAR}&monat=${Number(day(-12).slice(5, 7))}`;

/** Zählt die Antworten von getAuthState ab jetzt; nur sie tragen `sitzungAbgelaufen` (die ID der Funktion ist gebaut gehasht) */
function anmeldestatusAbrufe(page: Page): () => Promise<number> {
  const antworten: Promise<boolean>[] = [];
  page.on("response", (antwort) => {
    if (!new URL(antwort.url()).pathname.startsWith("/_serverFn/")) return;
    const vonGetAuthState = (text: string) => text.includes("sitzungAbgelaufen");
    antworten.push(antwort.text().then(vonGetAuthState, () => false));
  });
  return async () => (await Promise.all(antworten)).filter(Boolean).length;
}

/** Tippt in das Suchfeld und wartet, bis die Pause die Suche in die Adresse geschrieben und die Seite alles abgearbeitet hat */
async function suchen(page: Page, feld: string, text: string): Promise<void> {
  await page.getByLabel(feld).fill(text);
  await expect(page).toHaveURL(new RegExp(`suche=(%22)?${text}`));
  await warteAufSeite(page);
  await abgearbeitet(page);
}

let anmeldungen = 0;

/**
 * Eine eigene Sitzung von USER in einem frischen Kontext. Better Auth lässt je Adresse nur 3 Passwort-Anmeldungen in 10
 * Sekunden zu und liest sie aus X-Forwarded-For (src/server/auth.ts); jede Anmeldung kommt deshalb von einer eigenen
 * Adresse aus 192.0.2.0/24 (TEST-NET-1), auch neben anmelden.spec.ts und steuerberatung.spec.ts
 */
async function eigeneSitzung(browser: Browser) {
  anmeldungen += 1;
  const adresse = `192.0.2.${((test.info().parallelIndex * 50 + anmeldungen) % 254) + 1}`;
  const context = await browser.newContext({ ...ANONYMOUS, extraHTTPHeaders: { "x-forwarded-for": adresse } });
  const page = await context.newPage();
  await gehe(page, "/login");
  await page.getByRole("button", { name: "Passwort verwenden" }).click();
  await page.getByLabel("E-Mail").fill(USER.email);
  await page.getByLabel("Passwort").fill(USER.password);
  await page.getByRole("button", { name: "Mit Passwort anmelden" }).click();
  await page.waitForURL((adresse) => !adresse.pathname.startsWith("/login"));
  return { context, page };
}

const hauptnavigation = (page: Page) => page.getByRole("navigation", { name: "Hauptnavigation" });

/** Löscht die Sitzung des Kontexts am Server; das Cookie bleibt im Browser (wie nach Ablauf oder Abmelden anderswo) */
async function sitzungBeenden(context: BrowserContext, sql: postgres.Sql): Promise<void> {
  const cookie = (await context.cookies()).find((c) => c.name.endsWith("session_token"));
  const token = decodeURIComponent(cookie!.value).split(".")[0]!;
  const geloescht = await sql`delete from session where token = ${token}`;
  expect(geloescht.count).toBe(1);
}

test("Eine Tipp-Pause im Journal und in der Belegliste fragt den Anmeldestatus nicht ab, ein Seitenwechsel schon", async ({ page }) => {
  await gehe(page, JOURNAL);
  await abgearbeitet(page);
  const abrufe = anmeldestatusAbrufe(page);
  await suchen(page, "Buchungen durchsuchen", "rechnung");
  await suchen(page, "Buchungen durchsuchen", "miete");
  expect(await abrufe()).toBe(0);

  await hauptnavigation(page).getByRole("link", { name: "Belege", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Belege", level: 1 })).toBeVisible();
  await warteAufSeite(page);
  const nachSeitenwechsel = await abrufe();
  expect(nachSeitenwechsel).toBeGreaterThan(0);

  await suchen(page, "Belege durchsuchen", "rechnung");
  await suchen(page, "Belege durchsuchen", "miete");
  expect(await abrufe()).toBe(nachSeitenwechsel);
});

test("Nach dem Abmelden führt auch eine Navigation, die nur die Suche ändert, zur Anmeldung", async ({ browser }) => {
  const { context, page } = await eigeneSitzung(browser);
  try {
    await gehe(page, JOURNAL);
    await abgearbeitet(page);
    await suchen(page, "Buchungen durchsuchen", "rechnung");
    await hauptnavigation(page).getByRole("button", { name: "Abmelden" }).click();
    await page.waitForURL(/\/login$/);
    // Der vergessene Stand leitet schon in beforeLoad um: Kein Loader läuft mit der beendeten Sitzung und bekommt 401
    const abgelehnt: string[] = [];
    page.on("response", (antwort) => {
      if (new URL(antwort.url()).pathname.startsWith("/_serverFn/") && antwort.status() === 401) abgelehnt.push(antwort.url());
    });
    // Zurück auf das Journal mit derselben Suche: derselbe Pfad wie vor dem Abmelden
    const zurueck = page.waitForEvent("framenavigated", (frame) => frame.url().includes("suche="));
    await page.goBack();
    await zurueck;
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("button", { name: "Mit Passkey anmelden" })).toBeVisible();
    await warteAufSeite(page);
    expect(abgelehnt).toEqual([]);
  } finally {
    await context.close();
  }
});

test("Am Server beendete Sitzung: Server Functions lehnen mit 401 ab, der nächste Seitenwechsel führt zur Anmeldung", async ({ browser }) => {
  const { context, page } = await eigeneSitzung(browser);
  const sql = testClient(databaseUrlFuer(), { max: 1, onnotice: () => {} });
  try {
    await gehe(page, "/belege");
    await abgearbeitet(page);
    await sitzungBeenden(context, sql);

    // Die Suche bleibt auf der Seite; die Texttreffer der Suche fragt der Browser am Server ab, und der lehnt ab
    const abgelehnt = page.waitForResponse((antwort) => new URL(antwort.url()).pathname.startsWith("/_serverFn/") && antwort.status() === 401);
    await page.getByLabel("Belege durchsuchen").fill("rechnung");
    await expect(page).toHaveURL(/suche=(%22)?rechnung/);
    await abgelehnt;
    await expect(page).toHaveURL(/\/belege\?/);

    await hauptnavigation(page).getByRole("link", { name: "Rechnungen", exact: true }).click();
    await page.waitForURL(/\/login$/);
  } finally {
    await sql.end();
    await context.close();
  }
});

test("Am Server beendete Sitzung: Wechselt das Journal nur den Monat, führt die Ablehnung des Loaders zur Anmeldung", async ({ browser }) => {
  const { context, page } = await eigeneSitzung(browser);
  const sql = testClient(databaseUrlFuer(), { max: 1, onnotice: () => {} });
  try {
    await gehe(page, JOURNAL);
    await abgearbeitet(page);
    await sitzungBeenden(context, sql);
    // Derselbe Pfad mit anderem Monat: beforeLoad nimmt den Stand der Seite, der Loader des Journals bekommt 401
    await page.getByRole("link", { name: /^Vormonat / }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("button", { name: "Mit Passkey anmelden" })).toBeVisible();
  } finally {
    await sql.end();
    await context.close();
  }
});

test("Lehnt ein Loader ab, obwohl der Anmeldestatus noch einen Nutzer meldet, prüft die Seite einmal neu und zeigt dann den Fehler", async ({ browser }) => {
  const { context, page } = await eigeneSitzung(browser);
  const sql = testClient(databaseUrlFuer(), { max: 1, onnotice: () => {} });
  try {
    // Die Antwort von getAuthState mit Nutzer merken (Seitenwechsel im Browser) und nach dem Beenden der Sitzung weiter
    // ausliefern: So meldet der Anmeldestatus einen Nutzer, während die Loader mit 401 ablehnen
    let mitNutzer: { status: number; headers: Record<string, string>; body: string } | undefined;
    let neuGeprueft = 0;
    await page.route(/\/_serverFn\//, async (route) => {
      const antwort = await route.fetch();
      const body = await antwort.text();
      if (!body.includes("sitzungAbgelaufen")) return route.fulfill({ response: antwort, body });
      if (!mitNutzer) mitNutzer = { status: antwort.status(), headers: antwort.headers(), body };
      else neuGeprueft += 1;
      return route.fulfill(mitNutzer);
    });
    await gehe(page, "/belege");
    await abgearbeitet(page);
    await hauptnavigation(page).getByRole("link", { name: "Buchungen", exact: true }).click();
    await expect(page.getByRole("link", { name: /^Vormonat / })).toBeVisible();
    await warteAufSeite(page);
    expect(mitNutzer).toBeDefined();
    await sitzungBeenden(context, sql);
    neuGeprueft = 0;
    await page.getByRole("link", { name: /^Vormonat / }).click();
    // Einmal neu geprüft, dann die Fehlerseite statt Prüfen und Ablehnen im Kreis
    await expect(page.getByRole("heading", { level: 1, name: "Seite konnte nicht geladen werden" })).toBeVisible();
    await warteAufSeite(page);
    expect(neuGeprueft).toBe(1);
  } finally {
    await sql.end();
    await context.close();
  }
});
