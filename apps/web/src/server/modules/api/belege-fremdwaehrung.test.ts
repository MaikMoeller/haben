import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

// Die KI liest nichts aus: Die Belege füllt der Test wie die Oberfläche
vi.mock("../belege/extraction.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../belege/extraction.ts")>()),
  extractionAvailable: () => false,
}));

/** Kleinste Datei, die Haben als JPEG erkennt; das letzte Byte macht jede Datei einzigartig */
const jpeg = (marker: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 7, 3, 8, marker]);

/*
 * Belege in Fremdwährung über die REST-API ändern (#439): Beträge in der Währung des Belegs, Euro und Kurs wie beim Speichern
 * in Haben, dieselbe Buchung und eine Vorschau, die ihr entspricht. Erfundene Lieferanten, Beträge und Kurse.
 */
describe.skipIf(!testDatabaseUrl)("REST-API: Belege in Fremdwährung (#439, Postgres)", () => {
  let api: typeof import("./index.ts");
  let apiDocuments: typeof import("./documents.ts");
  let mcp: typeof import("../mcp/index.ts");
  let mcpServer: typeof import("../mcp/server.ts");
  let belege: typeof import("../belege/index.ts");
  let schemas: typeof import("./belege-schemas.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let marker = 0;
  let t: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    api = await import("./index.ts");
    apiDocuments = await import("./documents.ts");
    mcp = await import("../mcp/index.ts");
    mcpServer = await import("../mcp/server.ts");
    belege = await import("../belege/index.ts");
    schemas = await import("./belege-schemas.ts");
  }, 30_000);

  afterAll(async () => {
    await apiDocuments?.drainDocumentBackgroundForTests();
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate mcp_calls, mcp_tokens, allocations, bank_transactions, bank_imports, bank_accounts, cost_centers, journal_lines,
      journal_entries, document_splits, document_amounts, documents, exchange_rates, year_closings, vat_returns, own_accounts, gbr_shares,
      gbr_partners, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', ${versteuerung}, ${kontenrahmen})`;
    await mcp.setMcpEnabled(actor, true);
    t = (await mcp.createMcpToken({ name: "Buchungsagent", days: 30, scopes: ["belege:bearbeiten", "belege:buchen"] }, new Date(), actor)).token;
  }

  beforeEach(async () => {
    await apiDocuments.drainDocumentBackgroundForTests();
    mcpServer.resetRateLimitForTests();
    await firma("SKR03", "ist");
  });

  type Json = Record<string, unknown> & { error?: { code: string; message: string; issues?: { path: string; message: string }[] } };

  async function send(method: string, path: string, body?: unknown) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        method,
        headers: { Authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return { status: response.status, json: (await response.json()) as Json };
  }

  type Eingabe = Parameters<typeof mitKontierung>[0];

  const hochladen = async () => {
    marker++;
    return (await belege.uploadDocument(actor, { bytes: jpeg(marker), filename: `beleg-${marker}.jpg` })).id;
  };

  /** Ein Beleg über 100,00 USD netto, 19 %, wie ihn das Formular gespeichert hat */
  async function beleg(felder: Partial<Eingabe> = {}) {
    const id = await hochladen();
    await belege.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Beispiel Hosting Inc.",
        supplierUstId: "",
        invoiceNumber: `R-${marker}`,
        documentDate: "2026-09-15",
        dueDate: null,
        category: "software",
        payment: "bank",
        note: "",
        currency: "USD",
        exchangeRate: null,
        amounts: [{ taxRate: 1900, net: 0, tax: 0, originalNet: 10_000, originalTax: 1_900 }],
        ...felder,
      } as Eingabe),
    );
    return id;
  }

  const kurs = (month: string, rate: string, currency = "USD") =>
    sql`insert into exchange_rates (month, currency, rate, source) values (${month}, ${currency}, ${rate}, 'bmf')`;
  const lesen = async (id: string) => (await send("GET", `/belege/${id}`)).json;
  const patchen = async (id: string, felder: object) => send("PATCH", `/belege/${id}`, { version: (await lesen(id)).version, ...felder });
  const buchen = async (id: string) => send("POST", `/belege/${id}/buchen`, { version: (await lesen(id)).version });
  const journal = async (id: string) =>
    (
      await sql`select l.account, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.source_type = 'document' and e.source_id = ${id} order by l.account, l.debit, l.credit`
    ).map((row) => [row.account, Number(row.debit), Number(row.credit)]);

  type Vorschauzeilen = { lines: { account: string; debit: number; credit: number }[] }[];
  const vorgeschlagen = (json: Json) => (json.entries as Vorschauzeilen).flatMap((e) => e.lines.map((l) => [l.account, l.debit, l.credit]));
  const sortiert = (zeilen: unknown[][]) => zeilen.map(String).sort();

  const zeile = (net: number, taxRate = 1900) => ({ category: "software", taxRate, net });

  it("nennt Kurs und Beträge laut Beleg neben denen in Euro, in Euro und ohne Kurs null", async () => {
    await kurs("2026-09", "1.250000");
    const json = await lesen(await beleg());
    expect(schemas.documentSchema.parse(json)).toMatchObject({
      ...{ currency: "USD", exchangeRate: "1.25", exchangeRateSource: "ust", exchangeRateDate: "2026-09-01", net: 8_000, tax: 1_520, gross: 9_520 },
      amounts: [{ taxRate: 1900, net: 8_000, tax: 1_520, originalNet: 10_000, originalTax: 1_900 }],
      lines: [{ net: 8_000, tax: 1_520, originalNet: 10_000 }],
    });
    const ohneKurs = await lesen(await beleg({ documentDate: "2026-10-15" }));
    expect(ohneKurs).toMatchObject({
      exchangeRate: null,
      exchangeRateSource: null,
      exchangeRateDate: null,
      gross: 0,
      lines: [{ net: 0, originalNet: 10_000 }],
    });
    const euro = await lesen(await beleg({ currency: "EUR", amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }] }));
    expect(euro).toMatchObject({ exchangeRate: null, amounts: [{ originalNet: null, originalTax: null }], lines: [{ originalNet: null }] });
  });

  it("ändert Kopf und Kategorie wie das Formular und rechnet Euro mit dem Kurs des Monats", async () => {
    await kurs("2026-09", "1.250000");
    const id = await beleg();
    const kopf = await patchen(id, { note: "Vom Agenten geprüft", invoiceNumber: "INV-7" });
    expect(kopf.status).toBe(200);
    expect(kopf.json).toMatchObject({
      note: "Vom Agenten geprüft",
      invoiceNumber: "INV-7",
      gross: 9_520,
      amounts: [{ originalNet: 10_000, originalTax: 1_900 }],
    });
    const neu = await patchen(id, { currency: "usd", lines: [{ category: "buero", description: "Papier", taxRate: 1900, net: 20_000 }] });
    expect(neu.status).toBe(200);
    expect(neu.json).toMatchObject({
      ...{ category: "buero", currency: "USD", net: 16_000, tax: 3_040, gross: 19_040 },
      amounts: [{ net: 16_000, tax: 3_040, originalNet: 20_000, originalTax: 3_800 }],
      lines: [{ description: "Papier", net: 16_000, originalNet: 20_000 }],
    });
  });

  it("nimmt die Steuer laut Beleg in der Belegwährung, mit und ohne lines", async () => {
    await kurs("2026-09", "1.250000");
    const id = await beleg();
    const ohneLines = await patchen(id, { currency: "USD", amounts: [{ taxRate: 1900, tax: 1_905 }] });
    expect(ohneLines.json).toMatchObject({ tax: 1_524, amounts: [{ originalNet: 10_000, originalTax: 1_905 }] });
    const mitLines = await patchen(id, { currency: "USD", lines: [zeile(30_000)], amounts: [{ taxRate: 1900, tax: 5_705, vorsteuerAnteil: 5_000 }] });
    expect(mitLines.json).toMatchObject({ net: 24_000, tax: 4_564, amounts: [{ originalNet: 30_000, originalTax: 5_705, vorsteuerAnteil: 5_000 }] });
    // Nur der abziehbare Anteil ist kein Betrag: Er braucht die Währung nicht
    expect((await patchen(id, { amounts: [{ taxRate: 1900, vorsteuerAnteil: null }] })).status).toBe(200);
    expect(await lesen(id)).toMatchObject({ amounts: [{ originalTax: 5_705, vorsteuerAnteil: null }] });
  });

  it("verlangt currency neben Beträgen: Zurückgeschickte Euro aus GET würden sonst still zu US-Dollar", async () => {
    await kurs("2026-09", "1.250000");
    const id = await beleg();
    const vorher = await lesen(id);
    const net = (vorher.lines as { net: number }[])[0]!.net;
    for (const felder of [{ lines: [zeile(net)] }, { amounts: [{ taxRate: 1900, tax: 1_520 }] }]) {
      const antwort = await patchen(id, felder);
      expect(antwort.status).toBe(422);
      expect(antwort.json.error!.issues).toEqual([{ path: "currency", message: expect.stringContaining("Der Beleg ist in USD") }]);
    }
    expect(await lesen(id)).toEqual(vorher);
  });

  it("lässt ohne lines Positionen und Entnahme auf den Cent, auch wenn ein neues Belegdatum einen anderen Kurs bringt", async () => {
    await kurs("2026-09", "1.250000");
    await kurs("2026-10", "1.170000");
    const positions = [
      { category: "software", taxRate: 1900, net: 7_333 },
      { category: "privatentnahme", taxRate: 1900, net: 2_667, parentId: 1 },
    ];
    const [id, imFormular] = [await beleg({ positions } as Partial<Eingabe>), await beleg({ positions, documentDate: "2026-10-05" } as Partial<Eingabe>)];
    const vorher = await lesen(id);
    const notiz = await patchen(id, { note: "x" });
    expect(notiz.status).toBe(200);
    expect(notiz.json).toMatchObject({ amounts: vorher.amounts, lines: vorher.lines });
    const oktober = await patchen(id, { documentDate: "2026-10-05" });
    expect(oktober.status).toBe(200);
    const erwartet = await lesen(imFormular);
    expect(oktober.json).toMatchObject({ exchangeRate: "1.17", exchangeRateDate: "2026-10-01", amounts: erwartet.amounts, lines: erwartet.lines });
  });

  it("behält einen eigenen Kurs und nimmt ihn nicht in eine andere Währung mit", async () => {
    await kurs("2026-09", "1.250000");
    await kurs("2026-09", "0.800000", "GBP");
    const id = await beleg({ exchangeRate: "1,1", exchangeRateDate: "2026-09-14" } as Partial<Eingabe>);
    const eigener = { exchangeRate: "1.1", exchangeRateSource: "manuell", exchangeRateDate: "2026-09-14" };
    expect((await patchen(id, { note: "x" })).json).toMatchObject({ ...eigener, net: 9_091 });
    expect((await patchen(id, { currency: "USD", lines: [zeile(11_000)] })).json).toMatchObject({ ...eigener, net: 10_000 });
    const pfund = await patchen(id, { currency: "GBP", lines: [zeile(8_000)] });
    expect(pfund.json).toMatchObject({ currency: "GBP", exchangeRate: "0.8", exchangeRateSource: "ust", exchangeRateDate: "2026-09-01", net: 10_000 });
  });

  it("wechselt die Währung nur zusammen mit lines, an einem Beleg ohne Beträge auch ohne", async () => {
    await kurs("2026-09", "1.250000");
    const euro = await beleg({ currency: "EUR", amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }] });
    const ohne = await patchen(euro, { currency: "USD" });
    expect(ohne.status).toBe(422);
    expect(ohne.json.error!.issues).toEqual([{ path: "lines", message: expect.stringContaining("Beträgen laut Beleg") }]);
    expect((await patchen(euro, { currency: "USD", lines: [zeile(10_000)] })).json).toMatchObject({ currency: "USD", net: 8_000 });
    const zurueck = await patchen(euro, { currency: "EUR", lines: [zeile(10_000)] });
    expect(zurueck.json).toMatchObject({ currency: "EUR", exchangeRate: null, net: 10_000, tax: 1_900, amounts: [{ originalNet: null, originalTax: null }] });

    const leer = await hochladen();
    const gesetzt = await patchen(leer, { currency: "USD", documentDate: "2026-09-15" });
    expect(gesetzt.status).toBe(200);
    expect(gesetzt.json).toMatchObject({ currency: "USD", exchangeRate: "1.25", gross: 0 });
    expect((await patchen(leer, { currency: "USD", lines: [zeile(10_000)] })).json).toMatchObject({ net: 8_000, gross: 9_520 });
    // Mit Kostenstelle kommen keine neuen lines infrage: Der Wechsel geht nur in Haben, ohne Wechsel bleibt die Kostenstelle
    const [kost1] = await sql`insert into cost_centers (dimension, code, name, created_by) values ('kost1', 'P1', 'Projekt', 'test') returning id`;
    const mitKostenstelle = await beleg();
    await sql`update document_splits set kost1_id = ${kost1!.id} where document_id = ${mitKostenstelle}`;
    const wechsel = await patchen(mitKostenstelle, { currency: "GBP" });
    expect(wechsel.json.error!.issues).toEqual([{ path: "currency", message: expect.stringContaining("nur in Haben") }]);
    expect((await patchen(mitKostenstelle, { currency: "USD", note: "bleibt" })).status).toBe(200);
    expect((await sql`select kost1_id from document_splits where document_id = ${mitKostenstelle}`)[0]!.kost1_id).toBe(kost1!.id);
  });

  it("verlangt lines beim Wechsel auch, solange der Kurs fehlt und Euro 0 ist, selbst wenn der Beleg nur Steuer nennt", async () => {
    const mitNetto = await beleg({ documentDate: "2026-10-15" });
    const nurSteuer = await beleg({
      documentDate: "2026-10-15",
      positions: [{ category: "software", taxRate: 1900, net: 0 }],
      amounts: [{ taxRate: 1900, net: 0, tax: 0, originalNet: 0, originalTax: 1_900 }],
    } as Partial<Eingabe>);
    for (const id of [mitNetto, nurSteuer]) {
      const vorher = await lesen(id);
      for (const felder of [{ currency: "GBP" }, { currency: "EUR" }, { reverseCharge: "drittland" }]) {
        const antwort = await patchen(id, felder);
        expect(antwort.status).toBe(422);
        expect(antwort.json.error!.issues).toEqual([{ path: "lines", message: expect.any(String) }]);
      }
      expect(await lesen(id)).toEqual(vorher);
    }
  });

  it("lässt Teilleistungen beim Wechsel in eine Fremdwährung wegfallen wie das Formular, der Beleg bleibt buchbar", async () => {
    await kurs("2026-09", "1.250000");
    const id = await beleg({
      currency: "EUR",
      reverseCharge: "eu",
      supplierUstId: "ATU12345675",
      serviceFrom: "2026-07-01",
      serviceTo: "2026-09-30",
      teilleistungen13b: true,
      amounts: [{ taxRate: 1900, net: 30_000, tax: 5_700 }],
    } as Partial<Eingabe>);
    expect(await lesen(id)).toMatchObject({ teilleistungen13b: true });
    expect((await patchen(id, { currency: "USD", lines: [zeile(30_000)] })).json).toMatchObject({ teilleistungen13b: false, net: 24_000 });
    expect((await buchen(id)).json).toMatchObject({ status: "gebucht" });
  });

  it("rechnet mit § 13b die Steuer aus dem Netto in Euro und lehnt eine andere ab", async () => {
    await kurs("2026-09", "1.170000");
    const id = await beleg();
    const ohneLines = await patchen(id, { reverseCharge: "drittland" });
    expect(ohneLines.json.error!.issues).toEqual([{ path: "lines", message: expect.stringContaining("Zahlbetrag") }]);
    const wechsel = await patchen(id, { reverseCharge: "drittland", currency: "USD", lines: [zeile(10_000)] });
    // 100,00 USD / 1,17 = 85,47 €; 19 % daraus 16,24 €
    expect(wechsel.json).toMatchObject({ reverseCharge: "drittland", net: 8_547, tax: 1_624, gross: 8_547 });
    expect((await patchen(id, { reverseCharge: "eu" })).json).toMatchObject({ reverseCharge: "eu", net: 8_547, tax: 1_624 });
    const vorher = await lesen(id);
    for (const felder of [{}, { lines: [zeile(10_000)] }]) {
      const steuer = await patchen(id, { ...felder, currency: "USD", amounts: [{ taxRate: 1900, tax: 0 }] });
      expect(steuer.status).toBe(422);
      expect(steuer.json.error!.issues).toEqual([{ path: "amounts", message: expect.stringContaining("Lass tax weg") }]);
    }
    expect(await lesen(id)).toEqual(vorher);
  });

  it("hält das Häkchen einer Gutschrift am Vorzeichen in der Belegwährung fest", async () => {
    await kurs("2026-09", "1.250000");
    const id = await beleg({
      amounts: [{ taxRate: 1900, net: 0, tax: 0, originalNet: -10_000, originalTax: -1_900 }],
      erstattetBezahltes: true,
    } as Partial<Eingabe>);
    expect((await patchen(id, { note: "x" })).json).toMatchObject({ erstattetBezahltes: true, gross: -9_520 });
    expect((await patchen(id, { currency: "USD", lines: [zeile(-5_000)] })).json).toMatchObject({ erstattetBezahltes: true, gross: -4_760 });
    expect((await patchen(id, { currency: "USD", lines: [zeile(10_000)] })).json).toMatchObject({ erstattetBezahltes: false, gross: 9_520 });
  });

  it.each([
    ["SKR03", "ist", null],
    ["SKR04", "soll", null],
    ["SKR03", "soll", "drittland"],
    ["SKR04", "ist", "eu"],
  ] as const)("bucht nach der Änderung wie Haben und zeigt es vorher in der Vorschau (%s, %s, § 13b: %s)", async (rahmen, versteuerung, reverseCharge) => {
    await firma(rahmen, versteuerung);
    await kurs("2026-09", "1.170000");
    const amounts = [{ taxRate: 1900, net: 0, tax: 0, originalNet: 12_345, originalTax: 2_346 }];
    const imFormular = await beleg({ amounts, reverseCharge, supplierUstId: "ATU12345675" } as Partial<Eingabe>);
    await belege.bookDocument(actor, imFormular);
    const perApi = await beleg({ category: "buero" } as Partial<Eingabe>);
    const geaendert = await patchen(perApi, { currency: "USD", lines: [zeile(12_345)], reverseCharge, supplierUstId: "ATU12345675" });
    expect(geaendert.status).toBe(200);
    const vorschau = await send("GET", `/belege/${perApi}/buchungsvorschau`);
    expect(vorschau.json).toMatchObject({ problem: null, chartOfAccounts: rahmen });
    expect((await buchen(perApi)).json).toMatchObject({ bookedNow: true, status: "gebucht" });
    expect(await journal(perApi)).toEqual(await journal(imFormular));
    expect(sortiert(vorgeschlagen(vorschau.json))).toEqual(sortiert(await journal(perApi)));
  });

  it("wartet ohne Kurs: Die Vorschau nennt den fehlenden Kurs, eine Änderung nimmt die Freigabe zurück, mit dem Kurs bucht Haben", async () => {
    const id = await beleg({ documentDate: today() });
    const geaendert = await patchen(id, { currency: "USD", lines: [zeile(20_000)] });
    expect(geaendert.json).toMatchObject({ exchangeRate: null, gross: 0, amounts: [{ net: 0, originalNet: 20_000, originalTax: 3_800 }] });
    expect((await send("GET", `/belege/${id}/buchungsvorschau`)).json).toMatchObject({ problem: expect.stringContaining("Kurs für USD"), entries: [] });
    expect((await buchen(id)).json).toMatchObject({ bookedNow: true, status: "wartend" });
    expect((await patchen(id, { note: "x" })).json).toMatchObject({ status: "neu", note: "x" });
    expect((await buchen(id)).json).toMatchObject({ bookedNow: true, status: "wartend" });
    await kurs(today().slice(0, 7), "1.250000");
    await belege.applyPublishedRates("system:kurse");
    expect(await lesen(id)).toMatchObject({ status: "gebucht", exchangeRate: "1.25", net: 16_000 });
    expect(await journal(id)).toContainEqual(["4964", 16_000, 0]);
  });

  it("zeigt in der Vorschau den Stand am Beleg, solange ein neuer Kurs noch nicht übernommen ist", async () => {
    const id = await beleg({ documentDate: today() });
    await kurs(today().slice(0, 7), "1.250000");
    expect((await send("GET", `/belege/${id}/buchungsvorschau`)).json).toMatchObject({ problem: expect.stringContaining("Kurs für USD"), entries: [] });
    expect((await buchen(id)).json).toMatchObject({ status: "wartend" });
  });
});
