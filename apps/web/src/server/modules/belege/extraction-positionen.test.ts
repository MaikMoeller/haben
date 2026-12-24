import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";
import { belegzeilen } from "./extraction-positionen.ts";

/*
 * Erkannte Belegzeilen werden Positionen (#1975): Die KI-Auslesung ist gemockt, geprüft wird der Weg durch
 * applyFields bis in document_splits. Bis hierher deckte nur die reine Funktion ab, nicht die Anbindung.
 */

vi.mock("./extraction.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./extraction.ts")>();
  return { ...original, extractionAvailable: vi.fn(() => true), extractDocument: vi.fn() };
});

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 7, 8, 9]);

describe("Belegzeilen ohne Betrag", () => {
  const zeile = (beschreibung: string, netto: string) => ({ beschreibung, steuersatz: "19", netto });
  const lesen = (zeilen: ReturnType<typeof zeile>[], net: number) => {
    const warnings: string[] = [];
    const amounts = [{ taxRate: 1900 as const, net, tax: net * 0.19 }];
    return { zeilen: belegzeilen(zeilen, { betrag: String, vorzeichen: () => 1, amounts, abrechnung: null, warnings }), warnings };
  };

  it("eine Zeile zu 0,00 € wird keine Position, wie bei der E-Rechnung: Neben anderen Kategorien hielte sie das Buchen an (#3636)", () => {
    expect(lesen([zeile("Verkaufsprovision", "20.00"), zeile("Anzeigengebühr", "0.00")], 2_000)).toEqual({
      zeilen: [{ description: "Verkaufsprovision", taxRate: 1900, net: 2_000 }],
      warnings: [],
    });
  });

  it("nur Zeilen zu 0,00 €: Es bleibt bei den Beträgen je Satz, und ein Hinweis nennt den Unterschied zum Beleg", () => {
    expect(lesen([zeile("Anzeigengebühr", "0.00")], 0)).toEqual({ zeilen: null, warnings: [] });
    expect(lesen([zeile("Anzeigengebühr", "0.00")], 2_000)).toEqual({
      zeilen: null,
      warnings: ["Belegzeilen passen nicht zur Summe bei 19 %: Zeilen 0, Beleg 2000"],
    });
  });
});

describe.skipIf(!testDatabaseUrl)("Belegzeilen werden Positionen (Postgres, #1975)", () => {
  let documents: typeof import("./index.ts");
  let positionen: typeof import("./positionen.ts");
  let extraction: typeof import("./extraction.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./index.ts");
    positionen = await import("./positionen.ts");
    extraction = await import("./extraction.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(privateShares: Record<string, number> = {}) {
    await leeren(sql)`truncate document_cancellations, vat_returns, write_offs, allocations, cash_entries, asset_depreciations, assets,
      journal_lines, journal_entries, document_splits, document_amounts, documents, exchange_rates, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, kleinunternehmer, private_shares)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03', false, ${JSON.stringify(privateShares)}::jsonb)`;
  }

  const antwort = (privateKategorie = "edv" as const) => ({
    lieferant: "Hetzner Online GmbH",
    lieferantUstId: "DE812871812",
    empfaenger: null,
    empfaengerUstId: null,
    rechnungsnummer: `R-${++seq}`,
    belegdatum: "2026-09-30",
    faelligAm: null,
    waehrung: "EUR",
    istGutschrift: false,
    betraege: [{ steuersatz: "19" as const, netto: "120.00", steuer: "22.80" }],
    brutto: "142.80",
    kategorie: privateKategorie,
    hinweis: null,
    positionen: [
      { beschreibung: "Server A", steuersatz: "19" as const, netto: "50.00" },
      { beschreibung: "Server B", steuersatz: "19" as const, netto: "40.00" },
      { beschreibung: "Montage", steuersatz: "19" as const, netto: "30.00" },
    ],
  });

  it("drei erkannte Zeilen stehen als drei Positionen im Beleg", async () => {
    await firma();
    const ki = antwort();
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: ki, fields: extraction.toFields(ki) });
    const { id } = await documents.uploadDocument(actor, { bytes: JPEG, filename: "zeilen.jpg" });

    const zeilen = (await positionen.positionenJeBeleg([id])).get(id) ?? [];
    expect(zeilen.map((z) => z.description)).toEqual(["Server A", "Server B", "Montage"]);
    expect(zeilen.map((z) => z.net)).toEqual([5000, 4000, 3000]);
    // Netto und Steuer zusammen wie auf dem Beleg, die Steuer je Satz nach Netto verteilt
    expect(zeilen.reduce((summe, z) => summe + z.net, 0)).toBe(12_000);
    expect(zeilen.reduce((summe, z) => summe + z.tax, 0)).toBe(2_280);
  });

  it("mit Privatanteil der Firmendaten entsteht je Zeile eine Entnahme", async () => {
    await firma({ edv: 25 });
    const ki = antwort();
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: ki, fields: extraction.toFields(ki) });
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, 1]), filename: "privat.jpg" });

    const zeilen = (await positionen.positionenJeBeleg([id])).get(id) ?? [];
    const entnahmen = zeilen.filter((z) => z.category === "privatentnahme");
    // Die Steuer 2.280 verteilt nach Netto: 950, 760, 570. Der Privatanteil wird je Steuersatz einmal aus der Summe
    // gerundet (#3035): 25 % von 14.280 Brutto sind 3.570 → nach größtem Rest 1.488 / 1.190 / 892 (Gleichstand bei zwei
    // halben Cent entscheidet der größere Betrag), 25 % von 2.280 Steuer sind 570 → 238 / 190 / 142, das Netto der Rest:
    // 1.250, 1.000 und 750. Je Zeile gerundet trüge die dritte Zeile 143 Steuer, zusammen 571 statt der 570 des Satzes.
    expect(entnahmen.map((e) => [e.net, e.tax])).toEqual([
      [1_250, 238],
      [1_000, 190],
      [750, 142],
    ]);
    // Der Betrieb trägt den Rest der Steuer: 712 + 570 + 428 = 1.710, zusammen mit den 570 der Entnahmen die 2.280 des Satzes
    const betrieblich = zeilen.filter((z) => z.category !== "privatentnahme");
    expect(betrieblich).toHaveLength(3);
    expect(betrieblich.map((z) => z.tax)).toEqual([712, 570, 428]);
    expect(zeilen.reduce((summe, z) => summe + z.net, 0)).toBe(12_000);
    expect(zeilen.reduce((summe, z) => summe + z.tax, 0)).toBe(2_280);
  });

  it("ohne erkannte Zeilen bleibt es bei einer Position je Steuersatz", async () => {
    await firma();
    const ki = { ...antwort(), positionen: null };
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: ki, fields: extraction.toFields(ki) });
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, 2]), filename: "summe.jpg" });

    const zeilen = (await positionen.positionenJeBeleg([id])).get(id) ?? [];
    expect(zeilen).toHaveLength(1);
    expect(zeilen[0]).toMatchObject({ net: 12_000, tax: 2_280, description: "" });
  });

  it("§ 13b: die Zeilen tragen den Satz, den der Beleg schuldet (19 %)", async () => {
    await firma();
    const ki = {
      ...antwort(),
      lieferant: "Serverwerk Wien GmbH",
      lieferantUstId: "ATU66123456",
      reverseCharge: "eu" as const,
      betraege: [{ steuersatz: "0" as const, netto: "120.00", steuer: "0.00" }],
      brutto: "120.00",
      positionen: [
        { beschreibung: "Server A", steuersatz: "0" as const, netto: "50.00" },
        { beschreibung: "Server B", steuersatz: "0" as const, netto: "40.00" },
        { beschreibung: "Montage", steuersatz: "0" as const, netto: "30.00" },
      ],
    };
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: ki, fields: extraction.toFields(ki) });
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, 3]), filename: "reverse.jpg" });

    const geladen = (await documents.getDocument(id))!;
    // Der Beleg weist 0 % aus, gebucht wird mit 19 %. Die Zeilen ziehen mit, sonst passten sie nicht zu den Beträgen
    expect(geladen.positionen.map((p) => [p.taxRate, p.net, p.tax])).toEqual([
      [1900, 5000, 950],
      [1900, 4000, 760],
      [1900, 3000, 570],
    ]);
    expect(documents.bookingIssues(geladen.document, geladen.amounts, today(), geladen.positionen)).toEqual([]);
  });

  it("ein Abschlagsplan mit zwölf gleichen Raten steht als zwölf Positionen mit der Jahressumme im Beleg (#3386)", async () => {
    await firma();
    // Erfundene Beträge: zwölf Raten zu 100,00 € netto (19 %), zusammen 1.200,00 € netto und 1.428,00 € brutto
    const ki = {
      ...antwort(),
      betraege: [{ steuersatz: "19" as const, netto: "1200.00", steuer: "228.00" }],
      brutto: "1428.00",
      positionen: Array.from({ length: 12 }, (_, i) => ({ beschreibung: `Abschlag ${i + 1}`, steuersatz: "19" as const, netto: "100.00" })),
    };
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: ki, fields: extraction.toFields(ki) });
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, 4]), filename: "abschlagsplan.jpg" });

    const geladen = (await documents.getDocument(id))!;
    expect(geladen.positionen.map((p) => [p.description, p.taxRate, p.net, p.tax])).toEqual(
      Array.from({ length: 12 }, (_, i) => [`Abschlag ${i + 1}`, 1900, 10_000, 1900]),
    );
    expect(geladen.document.gross).toBe(142_800);
    expect(geladen.document.statedGross).toBe(142_800);
  });
});
