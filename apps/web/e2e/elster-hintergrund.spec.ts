import { expect, type Page, test } from "@playwright/test";
import { testClient } from "../src/server/test-db-client.ts";
import { TEST_PIN, testZertifikatsdatei } from "../src/test-fixtures/elster-zertifikat.ts";
import { databaseUrlFuer, portFuer } from "./durchlaeufe.ts";
import { durchlaufSeite, einrichten } from "./einrichtung.ts";
import { ericSenden } from "./elster-senden.ts";
import { gehe } from "./warten.ts";

/**
 * Übermittlung an ELSTER im Hintergrund (#1300), in eigener Datenbank (Projekt „elster-hintergrund“). Der simulierte
 * Client dieses Servers braucht für jede Antwort ELSTER_SIMULIERT_DAUER_MS (playwright.config.ts), wie ein langsames
 * ERiC. Keine Anfrage an den Server wartet darauf; ein zweiter Tab mit derselben Nachricht sendet nicht ein zweites Mal;
 * wer den Tab schließt, findet die Übermittlung danach trotzdem vor.
 */

const DURCHLAUF = "elster-hintergrund";
/** Muss zu ELSTER_SIMULIERT_DAUER_MS in playwright.config.ts passen */
const ERIC_DAUER_MS = 4_000;
/** Länger wartet keine Anfrage; ein ERiC-Lauf dauert hier doppelt so lange */
const HOECHSTENS_MS = 2_000;

test.describe.configure({ mode: "serial" });

let page: Page;
let pageErrors: string[] = [];
test.afterEach(() => {
  expect(pageErrors).toEqual([]);
});

test.beforeAll(async ({ browser }) => {
  ({ page, pageErrors } = await durchlaufSeite(browser));
});

test.afterAll(async () => {
  await page.context().close();
});

/** Dauer jeder Server-Funktion, die die Seite aufruft, in Millisekunden */
function serverFunktionen(seite: Page): number[] {
  const dauer: number[] = [];
  const start = new Map<unknown, number>();
  seite.on("request", (anfrage) => {
    if (new URL(anfrage.url()).pathname.startsWith("/_serverFn/")) start.set(anfrage, Date.now());
  });
  seite.on("requestfinished", (anfrage) => {
    const beginn = start.get(anfrage);
    if (beginn !== undefined) dauer.push(Date.now() - beginn);
  });
  return dauer;
}

async function mitDatenbank<T>(abfrage: (sql: ReturnType<typeof testClient>) => PromiseLike<T>): Promise<T> {
  const sql = testClient(databaseUrlFuer(DURCHLAUF), { max: 1, onnotice: () => {} });
  try {
    return await abfrage(sql);
  } finally {
    await sql.end();
  }
}

const nachrichten = () => mitDatenbank((sql) => sql<{ kind: string; betreff: string }[]>`select kind, betreff from elster_messages order by created_at`);

/** Echte Nachrichten im Verlauf mit Ausgang und Meldung */
const gesendete = () =>
  mitDatenbank(
    (sql) => sql<{ betreff: string; ok: boolean; message: string }[]>`select betreff, ok, message from elster_messages where kind = 'send' order by created_at`,
  );

/**
 * Eine freie Nachricht, nach deren echtem Senden der Server endete: Der Auftrag läuft laut Datenbank noch. Mit `ergebnis`
 * antwortete ERiC stattdessen, aber der Ausgang ist zu klären (#3825). Echt senden lässt sich hier nicht, der simulierte
 * Client lehnt es ab.
 */
async function beimSendenBeendet(betreff: string, ergebnis: { ok: boolean; code: number; message: string; transferTicket: string | null } | null = null) {
  // Wie in playwright.config.ts; crypto.ts prüft beim Laden die ganze Umgebung
  Object.assign(process.env, {
    DATABASE_URL: databaseUrlFuer(DURCHLAUF),
    BETTER_AUTH_URL: `http://localhost:${portFuer(DURCHLAUF)}`,
    BETTER_AUTH_SECRET: "e2e-geheimnis-mindestens-zweiunddreissig-zeichen",
    HABEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  });
  const { encrypt } = await import("../src/server/crypto.ts");
  const daten = { topic: "nachricht", betreff, text: "Bitte um Rückruf.", figures: null };
  const stand = encrypt(new TextEncoder().encode(JSON.stringify({ art: "nachricht", xml: "<Elster/>", daten })));
  await mitDatenbank(
    (sql) => sql`insert into elster_jobs (id, key, operation, status, result, lock_key, title, handed_over_at, ciphertext)
      values (gen_random_uuid(), ${betreff}, 'send', ${ergebnis ? "unknown" : "running"}, ${ergebnis ? sql.json(ergebnis) : null},
        'haben.nachricht.nachricht', ${`Nachricht „${betreff}“`}, now(), ${stand})`,
  );
}

const klaerungen = () =>
  mitDatenbank(
    (sql) => sql<{ clarification: string; note: string; name: string }[]>`
      select new_value->>'clarification' as clarification, new_value->>'clarification_note' as note, u.name
        from audit_log a join "user" u on u.id = a.actor
       where table_name = 'elster_jobs' and new_value->>'clarification' is not null order by seq`,
  );

/** Freie Nachricht mit `betreff` ausfüllen und das Sendeformular aufklappen */
async function nachrichtAusfuellen(seite: Page, betreff: string) {
  await gehe(seite, "/finanzamt");
  await seite.getByRole("radio", { name: "Freie Nachricht" }).check();
  await seite.getByRole("textbox", { name: "Betreff" }).fill(betreff);
  await seite.getByRole("textbox", { name: "Text" }).fill("Bitte um Rückruf.");
  const formular = await ericSenden(seite, "Über ELSTER senden");
  await formular.getByLabel("Zertifikats-PIN").fill(TEST_PIN);
  return formular;
}

test("Einrichtung mit Zertifikat", async () => {
  await einrichten(page);
  await gehe(page, "/einstellungen?bereich=elster");
  const cert = page.getByRole("form", { name: "ELSTER-Zertifikat" });
  await cert
    .getByLabel("Zertifikatsdatei")
    .setInputFiles({ name: "test.pfx", mimeType: "application/x-pkcs12", buffer: Buffer.from(testZertifikatsdatei("rc2-40")) });
  await cert.getByRole("button", { name: "Hochladen" }).click();
  await expect(cert.getByRole("status")).toContainText("Zertifikat verschlüsselt gespeichert");
});

test("ERiC antwortet langsam: keine Anfrage wartet darauf, das Ergebnis kommt trotzdem", async () => {
  const dauer = serverFunktionen(page);
  const formular = await nachrichtAusfuellen(page, "Langsames ERiC");
  dauer.length = 0;
  const gestartet = Date.now();
  await formular.getByRole("button", { name: "Prüfen und testweise senden" }).click();
  await expect(formular.getByRole("button", { name: "Läuft …" })).toBeDisabled();
  await expect(page.getByText(/Testübermittlung erfolgreich\. Transfer-Ticket fake-/)).toBeVisible();
  // Der Lauf hat so lange gedauert wie ERiC, jede einzelne Anfrage nicht
  expect(Date.now() - gestartet).toBeGreaterThanOrEqual(ERIC_DAUER_MS);
  expect(dauer.length).toBeGreaterThan(1);
  expect(Math.max(...dauer)).toBeLessThan(HOECHSTENS_MS);
  expect(await nachrichten()).toEqual([{ kind: "test", betreff: "Langsames ERiC" }]);
});

test("ein zweiter Tab mit derselben Nachricht sendet nicht ein zweites Mal", async () => {
  const zweite = await page.context().newPage();
  try {
    const [eins, zwei] = await Promise.all([nachrichtAusfuellen(page, "Doppelklick"), nachrichtAusfuellen(zweite, "Doppelklick")]);
    await eins.getByRole("button", { name: "Prüfen und testweise senden" }).click();
    await expect(eins.getByRole("button", { name: "Läuft …" })).toBeVisible();
    await zwei.getByRole("button", { name: "Prüfen und testweise senden" }).click();
    // Beide Tabs zeigen das Ergebnis derselben Übermittlung
    await expect(page.getByText(/Testübermittlung erfolgreich/)).toBeVisible();
    await expect(zweite.getByText(/Testübermittlung erfolgreich/)).toBeVisible();
    expect((await nachrichten()).filter((n) => n.betreff === "Doppelklick")).toHaveLength(1);
  } finally {
    await zweite.close();
  }
});

test("wer den Tab während der Übermittlung schließt, findet sie danach vor", async () => {
  const kurz = await page.context().newPage();
  const formular = await nachrichtAusfuellen(kurz, "Tab zu");
  const angelegt = kurz.waitForResponse((antwort) => antwort.request().method() === "POST" && new URL(antwort.url()).pathname.startsWith("/_serverFn/"));
  await formular.getByRole("button", { name: "Prüfen und testweise senden" }).click();
  await angelegt;
  await kurz.close();
  expect((await nachrichten()).filter((n) => n.betreff === "Tab zu")).toHaveLength(0);
  await expect
    .poll(async () => (await nachrichten()).filter((n) => n.betreff === "Tab zu"), { timeout: ERIC_DAUER_MS * 3 })
    .toEqual([{ kind: "test", betreff: "Tab zu" }]);
});

test("eine unklare Übermittlung klären: nicht angekommen gibt frei, angekommen vermerkt (#2941)", async () => {
  const hinweis = page.getByRole("alert").filter({ hasText: /Übermittlung vom .* Uhr unklar\./ });
  const dialog = page.getByRole("dialog", { name: "Unklare Übermittlung klären" });

  await beimSendenBeendet("Fristverlängerung");
  const formular = await nachrichtAusfuellen(page, "Fristverlängerung");
  await expect(hinweis).toBeVisible();
  await expect(formular.getByText("Echt senden geht erst, wenn die unklare Übermittlung geklärt ist.")).toBeVisible();

  // Ohne Antwort und Nachweis speichert der Dialog nichts und führt zum ersten Fehler
  await hinweis.getByRole("button", { name: "Klären" }).click();
  await dialog.getByRole("button", { name: "Klärung speichern" }).click();
  await expect(dialog.getByText("Wähle, ob die Abgabe angekommen ist.")).toBeVisible();
  await expect(dialog.getByRole("radio", { name: "Beim Finanzamt angekommen" })).toBeFocused();

  await dialog.getByRole("radio", { name: "Nicht angekommen" }).check();
  await dialog.getByRole("textbox", { name: "Nachweis" }).fill("Telefonat am 2.11., nichts eingegangen");
  await dialog.getByRole("button", { name: "Senden wieder freigeben" }).click();
  const freigegeben = page.getByRole("status").filter({ hasText: "Nachricht „Fristverlängerung“ kannst du jetzt erneut senden." });
  await expect(freigegeben).toBeFocused();
  await expect(hinweis).toHaveCount(0);
  const abgebrochen = { betreff: "Fristverlängerung", ok: false, message: "Nicht angekommen: Telefonat am 2.11., nichts eingegangen" };
  expect(await gesendete()).toEqual([abgebrochen]);

  await beimSendenBeendet("Adresse geändert");
  await nachrichtAusfuellen(page, "Etwas anderes");
  await hinweis.getByRole("button", { name: "Klären" }).click();
  await dialog.getByRole("radio", { name: "Beim Finanzamt angekommen" }).check();
  await dialog.getByRole("textbox", { name: "Nachweis" }).fill("Telefonat am 3.11., liegt vor");
  await dialog.getByRole("button", { name: "Als übermittelt vermerken" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Nachricht „Adresse geändert“ als übermittelt vermerkt." })).toBeFocused();
  await expect(hinweis).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Verlauf" }).getByText("Adresse geändert")).toBeVisible();
  await expect(page.getByRole("region", { name: "Verlauf" }).getByText("Eingang bestätigt: Telefonat am 3.11., liegt vor")).toBeVisible();
  expect(await gesendete()).toEqual([abgebrochen, { betreff: "Adresse geändert", ok: true, message: "Eingang bestätigt: Telefonat am 3.11., liegt vor" }]);

  const [nein, ja, ...weitere] = await klaerungen();
  expect(weitere).toEqual([]);
  expect(nein).toMatchObject({ clarification: "not_received", note: "Telefonat am 2.11., nichts eingegangen" });
  expect(ja).toMatchObject({ clarification: "received", note: "Telefonat am 3.11., liegt vor", name: nein?.name });
  expect(nein?.name).toBeTruthy();
});

test("ohne Bestätigung von ELSTER und ohne gespeichertes Protokoll: Grund, Ticket und Auswahl stimmen (#3825)", async () => {
  const hinweis = page.getByRole("alert").filter({ hasText: /Übermittlung vom / });
  const dialog = page.getByRole("dialog", { name: "Unklare Übermittlung klären" });
  const angekommen = dialog.getByRole("radio", { name: "Beim Finanzamt angekommen" });
  const nachweis = dialog.getByRole("textbox", { name: "Nachweis" });

  // ERiC endete ohne Antwort: Haben weiß es nicht und wählt nichts vor
  await beimSendenBeendet("Zeitgrenze", { ok: false, code: 610101283, message: "Zeitüberschreitung", transferTicket: null });
  await nachrichtAusfuellen(page, "Zeitgrenze");
  await expect(hinweis).toContainText("ERiC endete, ohne dass ELSTER den Eingang bestätigte.");
  await hinweis.getByRole("button", { name: "Klären" }).click();
  await expect(dialog).toContainText("ERiC endete, ohne dass ELSTER den Eingang bestätigte. Abfragen lässt sich das bei ELSTER nicht");
  await expect(angekommen).not.toBeChecked();
  await expect(nachweis).toHaveValue("");
  await dialog.getByRole("radio", { name: "Nicht angekommen" }).check();
  await nachweis.fill("Telefonat am 4.11., nichts eingegangen");
  await dialog.getByRole("button", { name: "Senden wieder freigeben" }).click();
  await expect(hinweis).toHaveCount(0);

  // ELSTER hat sie angenommen: Ein Klick trägt sie mit dem Transferticket nach
  await beimSendenBeendet("Ohne Protokoll", { ok: true, code: 0, message: "OK", transferTicket: "eh-ticket-3825" });
  await nachrichtAusfuellen(page, "Ohne Protokoll");
  await expect(hinweis).toContainText("ELSTER hat sie angenommen, Haben konnte das aber nicht speichern.");
  await hinweis.getByRole("button", { name: "Klären" }).click();
  const nachtragen = page.getByRole("dialog", { name: "Übermittlung nachtragen" });
  await expect(nachtragen.getByRole("textbox", { name: "Nachweis" })).toHaveValue("Transferticket eh-ticket-3825");
  // Freigeben ließe sie doppelt hinausgehen
  await expect(nachtragen.getByRole("radio")).toHaveCount(0);
  await nachtragen.getByRole("button", { name: "Als übermittelt vermerken" }).click();
  await expect(hinweis).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Verlauf" }).getByText("Ticket eh-ticket-3825")).toBeVisible();
});
