import { createServer, type Server } from "node:http";
import { expect, type Page, test } from "@playwright/test";
import type postgres from "postgres";
import { testClient } from "../src/server/test-db-client.ts";
import { erwarteErklaerung, umsatzWaehlen, wegWaehlen } from "./bank-panel.ts";
import { databaseUrlFuer, PAYPAL_PORT } from "./durchlaeufe.ts";
import { dkb, durchlaufSeite, einrichten, kontoVerbinden } from "./einrichtung.ts";
import { gehe } from "./warten.ts";

/**
 * PayPal über die Transaction Search (#1512) in eigener, leerer Datenbank (Projekt „paypal-abruf“, e2e/durchlaeufe.ts):
 * über die geführte Einrichtung (#1951) Zugang prüfen, speichern und zum ersten Mal abrufen, den Anfangsbestand eintragen
 * (#2503), erneut abrufen ohne Dubletten (an der Verbindung, im Seitenkopf der Bankseite und mit „Alle abrufen“, #2099),
 * entfernen. Nur der Server dieses Durchlaufs fragt die nachgebaute API unten (PAYPAL_API_URL in playwright.config.ts). Sie
 * kennt nur die Client-ID unten und liefert eine Zahlung mit Gebühr und eine Abbuchung per Hand (T0403), später eine zweite
 * Zahlung: Am Konto eingeschaltet, bucht Haben dann die Gebühren ohne Klick (#3607). Zuletzt drei gleich hohe Einkäufe,
 * gedeckt per Lastschrift vom Girokonto: Die Bankreferenz führt zu jeder Lastschrift ihre Bankgutschrift (#1949).
 */

test.describe.configure({ mode: "serial" });

const CLIENT_ID = "e2e-paypal-app-AB12";
const SECRET = "e2e-paypal-geheimnis";
const KONTO = "BEISPIELHAENDLER1";

let page: Page;
let pageErrors: string[] = [];
let paypal: Server;
/** Was Haben an die nachgebaute API geschickt hat: Methode und Pfad */
const anfragen: string[] = [];
/** Die API liefert zusätzlich eine zweite Zahlung mit Gebühr */
let zweiteZahlung = false;

/** Die API liefert zusätzlich drei Einkäufe über 6,99 € mit ihrer Bankgutschrift; die nennt die Kennung vom Kontoauszug */
let einkaeufe = false;
const BANKREFERENZEN = ["1234567890121", "1234567890122", "1234567890123"] as const;

/** Zeitstempel wie in der API, zwei Tage vor jetzt, damit der Tag sicher im Fenster liegt */
const vorZweiTagen = () => `${new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 19)}+0000`;

/** Zahlung an den Händler (T0003) und die Bankgutschrift dazu (T0300), wie PayPal sie bei einer Lastschrift liefert */
const einkauf = (bankreferenz: string, zeit: string) => {
  const zeile = (id: string, code: string, betrag: string, status: string) => ({
    transaction_id: id,
    transaction_event_code: code,
    transaction_initiation_date: zeit,
    transaction_amount: { currency_code: "EUR", value: betrag },
    transaction_status: status,
  });
  const zahlung = `ZAHLUNG${bankreferenz.slice(-10)}`;
  return [
    { transaction_info: zeile(zahlung, "T0003", "-6.99", "S"), payer_info: { payer_name: { full_name: "Beispiel GmbH" } } },
    {
      transaction_info: {
        ...zeile(`DECKUNG${bankreferenz.slice(-10)}`, "T0300", "6.99", "P"),
        bank_reference_id: bankreferenz,
        paypal_reference_id: zahlung,
        paypal_reference_id_type: "TXN",
      },
    },
  ];
};

function transaktionen() {
  const zeit = vorZweiTagen();
  const zweite = {
    transaction_info: {
      transaction_id: "2ND12345AB678901C",
      transaction_event_code: "T0006",
      transaction_initiation_date: zeit,
      transaction_amount: { currency_code: "EUR", value: "40.00" },
      fee_amount: { currency_code: "EUR", value: "-1.50" },
      transaction_status: "S",
    },
    payer_info: { payer_name: { given_name: "Max", surname: "Muster" } },
  };
  return [
    ...(zweiteZahlung ? [zweite] : []),
    ...(einkaeufe ? BANKREFERENZEN.flatMap((bankreferenz) => einkauf(bankreferenz, zeit)) : []),
    {
      transaction_info: {
        transaction_id: "9XY12345AB678901C",
        transaction_event_code: "T0006",
        transaction_initiation_date: zeit,
        transaction_amount: { currency_code: "EUR", value: "100.00" },
        fee_amount: { currency_code: "EUR", value: "-3.00" },
        transaction_status: "S",
        invoice_id: "RE-2026-117",
      },
      payer_info: { email_address: "erika@example.org", payer_name: { given_name: "Erika", surname: "Beispiel" } },
    },
    {
      transaction_info: {
        transaction_id: "7UT34567CD890124E",
        transaction_event_code: "T0403",
        transaction_initiation_date: zeit,
        transaction_amount: { currency_code: "EUR", value: "-50.00" },
        transaction_status: "S",
      },
    },
  ];
}

/** Nachgebaute API: Anmeldung (nur mit CLIENT_ID und SECRET), Saldo mit Kontokennung, Transaktionen */
async function paypalAttrappe(): Promise<Server> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    request.resume();
    request.on("end", () => {
      anfragen.push(`${request.method} ${url.pathname}`);
      const json = (status: number, value: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(value));
      };
      if (url.pathname === "/v1/oauth2/token") {
        const richtig = `Basic ${Buffer.from(`${CLIENT_ID}:${SECRET}`).toString("base64")}`;
        if (request.headers.authorization !== richtig) return json(401, { error: "invalid_client", error_description: "Client Authentication failed" });
        return json(200, { access_token: "e2e-zugang", token_type: "Bearer", expires_in: 3600 });
      }
      if (request.headers.authorization !== "Bearer e2e-zugang") return json(401, { name: "AUTHENTICATION_FAILURE" });
      if (url.pathname === "/v1/reporting/balances") return json(200, { account_id: KONTO, balances: [] });
      if (url.pathname === "/v1/reporting/transactions") return json(200, { transaction_details: transaktionen(), page: 1, total_pages: 1 });
      json(404, { name: "RESOURCE_NOT_FOUND" });
    });
  });
  await new Promise<void>((resolve) => server.listen(PAYPAL_PORT, "127.0.0.1", resolve));
  return server;
}

test.beforeAll(async ({ browser }) => {
  ({ page, pageErrors } = await durchlaufSeite(browser));
  paypal = await paypalAttrappe();
});

test.afterAll(async () => {
  await page.context().close();
  await new Promise((resolve) => paypal?.close(resolve));
});

test.afterEach(() => {
  expect(pageErrors).toEqual([]);
});

const zugang = () => page.getByRole("form", { name: "Zugang" });
/** Die Verbindung heißt wie vorgeschlagen nach dem Anbieter; ihre Zeile steht auf der Seite Verbindungen (#1951) */
const verbindung = () => page.getByRole("region", { name: "Zahlungsdienstleister", exact: true }).getByRole("row").filter({ hasText: "PayPal" });
const abrufBereich = () => page.getByRole("region", { name: "Automatischer Abruf" });

async function mitDatenbank<T>(arbeit: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = testClient(databaseUrlFuer("paypal-abruf"), { max: 1, onnotice: () => {} });
  try {
    return await arbeit(sql);
  } finally {
    await sql.end();
  }
}

test("Einrichtung", async () => {
  await einrichten(page);
});

test("Falsche Zugangsdaten: PayPal lehnt beim Prüfen ab, nichts wird gespeichert, das Secret steht in keiner Meldung", async () => {
  await gehe(page, "/bank");
  await kontoVerbinden(page, "Zahlungsdienstleister hinzufügen");
  const dialog = page.getByRole("dialog", { name: "Zahlungsdienstleister hinzufügen" });
  const wahl = dialog.getByRole("combobox", { name: "Anbieter" });
  await wahl.fill("PayPal");
  await expect(dialog.getByRole("option", { name: "PayPal" })).toHaveAccessibleDescription(
    "Abruf mit Client-ID und Secret oder Aktivitäten (CSV) als Datei · noch nicht verbunden",
  );
  await wahl.press("Enter");
  // Der erste Schritt fragt nach dem Weg; vorgewählt ist der Abruf über die API (#2008)
  await page.getByRole("form", { name: "Weg" }).getByRole("button", { name: "Weiter" }).click();
  await page.waitForURL(/\/bank\/verbinden\/paypal$/);
  await expect(zugang().getByLabel("Umgebung")).toHaveValue("false");
  await zugang().getByLabel("Client-ID", { exact: true }).fill(CLIENT_ID);
  await zugang().getByLabel("Secret", { exact: true }).fill("falsches-geheimnis");
  await zugang().getByRole("button", { name: "Zugang prüfen" }).click();

  const meldung = zugang().getByText(/PayPal nimmt die Zugangsdaten nicht an: Anmeldung abgelehnt/);
  await expect(meldung).toBeVisible();
  await expect(meldung).not.toContainText("falsches-geheimnis");
  await expect(zugang().getByRole("button", { name: "Weiter" })).toHaveCount(0);
  expect(await mitDatenbank((sql) => sql`select count(*)::int as n from psp_connections`)).toEqual([{ n: 0 }]);

  // Eine andere Umgebung nimmt die Meldung weg und bleibt gewählt (#3857); mit einer Taste statt selectOption, weil Redact
  // nur bei einer echten Eingabe zwischen input und change neu zeichnet
  const umgebung = zugang().getByLabel("Umgebung");
  await umgebung.press("S");
  await expect(umgebung).toHaveValue("true");
  await expect(meldung).toHaveCount(0);
  await umgebung.selectOption("Live");
});

test("Zugang prüfen, speichern und erster Abruf: Zahlung, Gebühr und Abbuchung per Hand kommen ins neue Konto", async () => {
  const abrufAb = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  await zugang().getByLabel("Secret", { exact: true }).fill(SECRET);
  await zugang().getByRole("button", { name: "Zugang prüfen" }).click();
  await expect(page.getByRole("status", { name: "Zugang geprüft" })).toContainText(`PayPal-Konto ${KONTO} (Client-ID …AB12).`);
  expect(anfragen).toContain("GET /v1/reporting/balances");
  expect(await mitDatenbank((sql) => sql`select count(*)::int as n from psp_connections`)).toEqual([{ n: 0 }]);
  await zugang().getByRole("button", { name: "Weiter" }).click();

  const einstellungen = page.getByRole("form", { name: "Name und Zeitraum" });
  await expect(einstellungen.getByLabel("Name")).toHaveValue("PayPal");
  await einstellungen.getByLabel("Abruf ab").fill(abrufAb);
  await einstellungen.getByRole("button", { name: "Speichern und abrufen" }).click();
  const ergebnis = page.getByRole("region", { name: "Erster Abruf" });
  await expect(ergebnis.getByText("Fertig", { exact: true })).toBeVisible();
  await expect(ergebnis).toContainText("2 Bewegungen beim Anbieter, 3 neue Umsätze im Konto „PayPal“.");
  expect(anfragen).toContain("GET /v1/reporting/transactions");

  // Client-ID und Secret stehen nicht im Klartext in der Datenbank
  const [zeile] = await mitDatenbank(
    (sql) =>
      sql`select account_id, key_hint, abruf_start::text, position(${SECRET} in encode(ciphertext, 'escape')) as secret, position(${CLIENT_ID} in encode(ciphertext, 'escape')) as client from psp_connections`,
  );
  expect(zeile).toEqual({ account_id: KONTO, key_hint: "AB12", abruf_start: abrufAb, secret: 0, client: 0 });
  // Die Abbuchung per Hand (T0403) ist als Auszahlung eingeordnet: PayPal ist die Gegenseite, nicht leer wie bei einem unbekannten Code
  expect(await umsaetze()).toEqual(ERWARTET);
  await ergebnis.getByRole("link", { name: "Zum Konto" }).click();
  await expect(page.getByRole("navigation", { name: "Konten" }).getByRole("link", { name: /^PayPal/ })).toHaveAttribute("aria-current", "page");
  // „Alle Konten“ mit nur einem Konto (so verlinken Journal und Liquidität einen Umsatz): Haben zeigt das eine Konto, also ist
  // seine Karte gewählt, auch wenn die Adresse „alle“ sagt (#1951)
  await gehe(page, "/bank?konto=alle&filter=alle");
  await expect(page.getByRole("navigation", { name: "Konten" }).getByRole("link", { name: /^PayPal/ })).toHaveAttribute("aria-current", "page");
  await gehe(page, "/einstellungen?bereich=bank");
  await expect(verbindung().getByText(`PayPal · API · ${KONTO}`)).toBeVisible();
});

test("Anfangsbestand (#2503): ohne ihn steht „Summe seit“ im Seitenkopf, mit ihm der Stand beim Anbieter", async () => {
  // Der Buchungstag folgt der Zeitzone des PayPal-Kontos; aus der Datenbank, damit der Test um Mitternacht nicht wackelt
  const { ersterUmsatz, tagDavor } = (
    await mitDatenbank(
      (sql) =>
        sql<
          { ersterUmsatz: string; tagDavor: string }[]
        >`select min(booking_date)::text as "ersterUmsatz", (min(booking_date) - 1)::text as "tagDavor" from bank_transactions`,
    )
  )[0]!;
  const karte = () => page.getByRole("navigation", { name: "Konten" }).getByRole("link", { name: /^PayPal/ });
  await gehe(page, "/bank");
  // Gegenrechnung: Zahlung 100,00 − Gebühr 3,00 − Abbuchung 50,00 = 47,00; mit Anfangsbestand 120,00 + 47,00 = 167,00
  await expect(karte()).toContainText("47,00");
  await expect(page.locator(".page-head")).toContainText(`Summe seit ${ersterUmsatz.slice(8, 10)}.${ersterUmsatz.slice(5, 7)}.`);

  await page.getByRole("button", { name: "Aktionen für PayPal" }).click();
  await page.getByRole("menuitem", { name: "Name und Zweck …" }).click();
  const dialog = page.getByRole("dialog", { name: "Name und Zweck" });
  // Vorgefüllt ist der Tag vor dem ersten Umsatz: Bis dahin ändert sich der Stand nicht
  await expect(dialog.getByLabel("Stichtag")).toHaveValue(tagDavor.split("-").reverse().join("."));
  await dialog.getByLabel("Anfangsbestand").fill("12x");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog.getByLabel("Anfangsbestand")).toHaveAccessibleDescription(/Trag den Stand am Stichtag ein, etwa 120,00/);
  await dialog.getByLabel("Anfangsbestand").fill("120,00");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toBeHidden();

  await expect(karte()).toContainText("167,00");
  await expect(page.locator(".page-head")).toContainText("PayPal · heute");
  await expect(page.locator(".page-head")).not.toContainText("Summe seit");
  expect(await mitDatenbank((sql) => sql`select cutoff::text, amount, source from bank_opening_balances`)).toEqual([
    { cutoff: tagDavor, amount: 12_000, source: "eingabe" },
  ]);
  await gehe(page, "/einstellungen?bereich=bank");
  // Der Bestand steht nur auf der Bankseite; Verbindungen verwaltet den Zugang ohne Salden
  await expect(verbindung()).not.toContainText("167,00");
  await expect(verbindung()).not.toContainText("Summe seit");
});

const umsaetze = () => mitDatenbank((sql) => sql`select amount, counterparty_name from bank_transactions order by amount`);
const ERWARTET = [
  { amount: -5_000, counterparty_name: "PayPal" },
  { amount: -300, counterparty_name: "PayPal" },
  { amount: 10_000, counterparty_name: "Erika Beispiel" },
];

test("Jetzt abrufen an der Verbindung legt nichts doppelt an; Bearbeiten zeigt Client-ID und Secret nicht", async () => {
  await verbindung().getByRole("button", { name: "PayPal jetzt abrufen" }).click();
  await expect(abrufBereich().getByText("PayPal: Abruf durchgelaufen.")).toBeVisible();
  expect(await umsaetze()).toEqual(ERWARTET);
  await verbindung().getByRole("button", { name: "Weitere Aktionen für PayPal" }).click();
  await page.getByRole("menuitem", { name: "Bearbeiten …" }).click();
  const dialog = page.getByRole("dialog", { name: "PayPal bearbeiten" });
  await expect(dialog).toContainText(`PayPal: verbunden mit ${KONTO} (Client-ID …AB12).`);
  await expect(dialog).toContainText(/Letzter Abruf: /);
  await expect(dialog.getByLabel("Secret (leer lassen zum Behalten)")).toHaveValue("");
  await expect(dialog.getByLabel("Client-ID (leer lassen zum Behalten)")).toHaveValue("");

  // Abgelehnter Zugang: Die Meldung geht mit der nächsten Eingabe weg, auch mit einer Auswahl, und die bleibt stehen (#3857)
  await dialog.getByLabel("Client-ID (leer lassen zum Behalten)").fill(CLIENT_ID);
  await dialog.getByLabel("Secret (leer lassen zum Behalten)").fill("falsches-geheimnis");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  const meldung = dialog.getByText(/PayPal nimmt die Zugangsdaten nicht an: Anmeldung abgelehnt/);
  await expect(meldung).toBeVisible();
  const rhythmus = dialog.getByLabel("Automatischer Abruf");
  await rhythmus.press("W");
  await expect(rhythmus).toHaveValue("woechentlich");
  await expect(meldung).toHaveCount(0);
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
});

/** Wie oft Haben die Transaktionen bei der nachgebauten API geholt hat */
const abrufe = () => anfragen.filter((a) => a === "GET /v1/reporting/transactions").length;

test("Jetzt abrufen im Seitenkopf der Bankseite legt nichts doppelt an (#2099)", async () => {
  await gehe(page, "/bank?filter=alle");
  const kopf = page.locator(".page-head");
  const vorher = abrufe();
  await kopf.getByRole("button", { name: "Jetzt abrufen" }).click();
  await expect(abrufBereich().getByText("PayPal: Abruf durchgelaufen.")).toBeVisible();
  expect(abrufe()).toBeGreaterThan(vorher);
  expect(await umsaetze()).toEqual(ERWARTET);
  // Der Abruf ist der Knopf; ⋯ daneben wiederholt ihn nicht und bietet neben der API keine Datei an
  await kopf.getByRole("button", { name: "Aktionen für PayPal" }).click();
  const punkte = page.getByRole("menu", { name: "Aktionen für PayPal" }).getByRole("menuitem");
  await expect(punkte.filter({ hasText: "Verbindung bearbeiten" })).toBeVisible();
  await expect(punkte.filter({ hasText: /abrufen|importieren/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("„Alle abrufen“ über den Verbindungen ruft PayPal ab und legt nichts doppelt an (#2099)", async () => {
  await gehe(page, "/einstellungen?bereich=bank");
  const vorher = abrufe();
  await page.getByRole("button", { name: "Alle abrufen", exact: true }).click();
  await expect(abrufBereich().getByText("PayPal: Abruf durchgelaufen.")).toBeVisible();
  expect(abrufe()).toBeGreaterThan(vorher);
  expect(await umsaetze()).toEqual(ERWARTET);
});

test("PayPal-Gebühren am Konto einschalten: Der nächste Abruf bucht die offenen Gebühren ohne Klick (#3607)", async () => {
  await gehe(page, "/bank?filter=alle");
  await page.getByRole("button", { name: "Aktionen für PayPal" }).click();
  await page.getByRole("menuitem", { name: "Name und Zweck …" }).click();
  const dialog = page.getByRole("dialog", { name: "Name und Zweck" });
  const automatik = dialog.getByRole("checkbox", { name: "PayPal-Gebühren automatisch buchen" });
  await expect(automatik).not.toBeChecked();
  await automatik.check();
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toBeHidden();

  zweiteZahlung = true;
  await gehe(page, "/einstellungen?bereich=bank");
  await verbindung().getByRole("button", { name: "PayPal jetzt abrufen" }).click();
  await expect(abrufBereich().getByText("PayPal: Abruf durchgelaufen.")).toBeVisible();
  expect(await mitDatenbank((sql) => sql`select kind, amount::int as amount from allocations order by amount`)).toEqual([
    { kind: "gebuehren", amount: -300 },
    { kind: "gebuehren", amount: -150 },
  ]);
  await gehe(page, "/bank?filter=alle");
  await expect(page.getByText("automatisch zugeordnet")).toHaveCount(2);
  // Zurück zu den Verbindungen, dort setzt der nächste Schritt an
  await gehe(page, "/einstellungen?bereich=bank");
});

test("Gleich hohe Lastschriften bekommen über die Bankreferenz je ihre eigene Bankgutschrift (#1949)", async () => {
  einkaeufe = true;
  await verbindung().getByRole("button", { name: "PayPal jetzt abrufen" }).click();
  await expect(abrufBereich().getByText("PayPal: Abruf durchgelaufen.")).toBeVisible();
  const iban = "DE12120300001234567890";
  const [giro] = await mitDatenbank((sql) => sql<{ id: string }[]>`insert into bank_accounts (name, iban) values ('Girokonto', ${iban}) returning id`);
  await gehe(page, `/bank?konto=${giro!.id}&filter=alle`);
  const tag = dkb(new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
  const zeilen = BANKREFERENZEN.map(
    (kennung) =>
      `"${tag}";"${tag}";"Gebucht";"Musterfirma";"PayPal Europe S.a.r.l. et Cie S.C.A";"${kennung}/PP.1234.PP/. Beispiel GmbH, Ihr Einkauf bei Beispiel GmbH EREF: ${kennung} MREF: ABCD1234";"Ausgang";"";"-6,99";"";"";""`,
  );
  const spalten = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"`;
  const csv = [`"Girokonto";"${iban}"`, '""', spalten, ...zeilen, ""].join("\n");
  await page.locator('input[aria-label="Kontoauszugsdateien"]').setInputFiles({ name: "auszug.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });

  const zeile = (kennung: string) => page.locator(".tx-wrap").filter({ hasText: `EREF: ${kennung}` });
  for (const kennung of BANKREFERENZEN) await expect(zeile(kennung)).toContainText("Vorschlag: Geldtransit mit PayPal");

  // Am Umsatz steht der Vorschlag gleich da, die übrigen Wege an seinem Pfeil
  const [einzeln, mitNotiz, inDerListe] = BANKREFERENZEN;
  await umsatzWaehlen(zeile(einzeln).locator(".tx-row"));
  const panel = page.getByRole("complementary", { name: "Zuordnung" });
  await erwarteErklaerung(panel, `Dieselbe Referenz wie der Umsatz auf dem Konto PayPal: ${einzeln}`);
  await wegWaehlen(panel, "Rechnung oder Beleg wählen");
  await expect(panel.getByRole("button", { name: "Beide Seiten als Geldtransit buchen" })).toHaveCount(0);
  // Eine Notiz aus „Direkt buchen“ geht nicht unbemerkt mit, wenn der Vorschlag ohne ihr Feld gebucht wird (#2438)
  await wegWaehlen(panel, "Direkt buchen");
  await panel.getByLabel("Notiz (optional)").fill("Nur für Direkt buchen");
  await wegWaehlen(panel, "Zurück zum Vorschlag");
  await expect(panel.getByLabel("Notiz (optional)")).toHaveCount(0);
  await expect(panel).toContainText("Den Beleg zum Einkauf ordnest du der Zahlung im Konto PayPal zu.");
  await panel.getByRole("button", { name: "Beide Seiten als Geldtransit buchen" }).click();
  await expect(zeile(einzeln)).toContainText("Zugeordnet");
  // Danach steht der nächste offene Umsatz im Panel
  await expect(panel).toContainText(`EREF: ${inDerListe}`);
  const gebucht = () =>
    mitDatenbank(
      (sql) => sql`select t.end_to_end_id as referenz from allocations a join bank_transactions t on t.id = a.transaction_id
        where a.kind = 'geldtransit' and t.amount > 0 order by a.created_at`,
    );
  expect(await gebucht()).toEqual([{ referenz: einzeln }]);
  expect(await mitDatenbank((sql) => sql`select count(*)::int as n from allocation_notes`)).toEqual([{ n: 0 }]);

  await zeile(inDerListe).getByRole("checkbox").check();
  await page.getByRole("button", { name: "1 bestätigen" }).click();
  await expect(page.getByText("2 Umsätze bestätigt und gebucht.")).toBeVisible();
  expect(await gebucht()).toEqual([{ referenz: einzeln }, { referenz: inDerListe }]);

  // Unter „Direkt buchen“ steht das Feld neben dem Vorschlag, und die Notiz geht mit
  await umsatzWaehlen(zeile(mitNotiz).locator(".tx-row"));
  await wegWaehlen(panel, "Direkt buchen");
  await panel.getByLabel("Notiz (optional)").fill("Etui fürs Büro");
  await panel.getByRole("button", { name: "Beide Seiten als Geldtransit buchen" }).click();
  await expect(zeile(mitNotiz)).toContainText("Zugeordnet");
  expect(await mitDatenbank((sql) => sql`select note from allocation_notes`)).toEqual([{ note: "Etui fürs Büro" }]);
  await gehe(page, "/einstellungen?bereich=bank");
});

test("Verbindung entfernen löscht Client-ID und Secret, die Umsätze bleiben", async () => {
  await verbindung().getByRole("button", { name: "Weitere Aktionen für PayPal" }).click();
  await page.getByRole("menuitem", { name: "Verbindung entfernen" }).click();
  const dialog = page.getByRole("dialog", { name: "Verbindung PayPal entfernen?" });
  await dialog.getByRole("button", { name: "Entfernen" }).click();
  await expect(abrufBereich().getByText("Verbindung entfernt. Übernommene Umsätze bleiben im Konto stehen.")).toBeVisible();
  await expect(verbindung().getByRole("button", { name: "PayPal jetzt abrufen" })).toHaveCount(0);
  expect(await mitDatenbank((sql) => sql`select count(*)::int as n from psp_connections`)).toEqual([{ n: 0 }]);
  expect(await mitDatenbank((sql) => sql`select count(*)::int as n from bank_transactions`)).toEqual([{ n: 14 }]);
});
