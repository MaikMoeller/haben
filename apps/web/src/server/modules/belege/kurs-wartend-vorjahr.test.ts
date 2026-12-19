import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "./test-kontierung.ts";

/*
 * Ein wartender Beleg aus dem Vorjahr: Heute ist der 10.03.2027, der Beleg vom 05.11.2026 über 1.000,00 USD (§ 13b
 * Drittland) wird erst jetzt gebucht, etwa beim Nachholen der Buchhaltung. Die Kurse von 2026 hat Haben nie abgerufen.
 * Beleg und Einstellungen sagen: „Ruf die Kurse ab …; Haben bucht den Beleg danach“. Der Abruf muss also auch das Jahr
 * holen, auf dessen Kurs ein Beleg wartet. Kurs November 2026 erfunden: 1,25 (1.000,00 USD / 1,25 = 800,00 €).
 */

const csv: Record<number, string> = {
  2026: "Land;ISO-Code;Oktober;November;Dezember\nUSA;USD;1,20;1,25;1,30\n",
  2027: "Land;ISO-Code;Januar;Februar\nUSA;USD;1,10;1,12\n",
};
const bmf = (async (input: string | URL | Request) => {
  const jahr = Number(/uu-kurse-(\d{4})-csv/.exec(String(input))?.[1]);
  return csv[jahr] ? new Response(csv[jahr], { headers: { "content-type": "text/csv" } }) : new Response("", { status: 404 });
}) as typeof fetch;

describe.skipIf(!testDatabaseUrl)("Belege: wartend auf einen Kurs des Vorjahres (Postgres)", () => {
  let documents: typeof import("./index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./index.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-10T10:00:00Z") }));
  afterEach(() => vi.useRealTimers());

  /** Firma ohne Buchungen, dazu ein gebuchter Beleg in USD ohne Kurs, der deshalb wartet */
  async function wartenderBeleg(documentDate: string, bild: number) {
    await leeren(sql)`truncate vat_returns, cash_entries, journal_lines, journal_entries, document_amounts, documents, assets, exchange_rates, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, rechtsform, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'einzelunternehmen', 'ist', 'SKR03')`;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x07, bild, 94]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `vorjahr-${bild}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Example Cloud Inc.",
        supplierUstId: "",
        invoiceNumber: `EC-${documentDate}`,
        documentDate,
        dueDate: null,
        category: "fremdleistung",
        payment: "bank",
        note: "",
        reverseCharge: "drittland",
        currency: "USD",
        exchangeRate: null,
        amounts: [{ taxRate: 1900, net: 0, tax: 0, originalNet: 100_000, originalTax: 0 }],
      }),
    );
    await documents.bookDocument(actor, id);
    expect((await documents.getDocument(id))!.document.status).toBe("wartend");
    return id;
  }

  it("„Kurse abrufen“ holt den Kurs des Vorjahres, auf den ein Beleg wartet, und Haben bucht ihn", async () => {
    const id = await wartenderBeleg("2026-11-05", 0x11);

    // Wie „Kurse abrufen“ in Einstellungen › Fremdwährung (refreshExchangeRatesFn): abrufen, dann umrechnen und buchen
    await stammdaten.refreshExchangeRates(actor, "2027-03-10", bmf);
    await documents.applyPublishedRates(actor);

    expect((await documents.getDocument(id))!.document).toMatchObject({ status: "gebucht", exchangeRate: "1.250000", net: 80_000 });
  });

  it("ein wartender Dezember-Beleg sperrt die Umstellung zum Jahreswechsel wie ein ungebuchter", async () => {
    // Der Dezemberkurs erscheint erst im Januar: Bis dahin ist im alten Jahr noch nicht alles gebucht
    await wartenderBeleg("2026-12-15", 0x12);
    const guard = await import("../auswertungen/settings-guard.ts");
    const locks = await guard.settingsLocks("2027-01-02");
    expect(locks.versteuerung).toMatch(/Im Jahr 2026 ist noch nicht alles gebucht \(ein Beleg\)/);
  });
});
