import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";

/*
 * Belegzeilen aus Auslesung und E-Rechnung buchen wie die Summe je Steuersatz (#1975). Die Zeilen teilen nur auf, was der
 * Beleg je Satz ausweist: Die Vorsteuer ist die Steuer laut Rechnung je Satz (§ 15 Abs. 1 Satz 1 Nr. 1 UStG mit § 14
 * Abs. 4 Satz 1 Nr. 8 UStG), nicht die Summe einer Rundung je Zeile. Deshalb bucht derselbe Beleg mit Zeilen auf jedem
 * Konto genau wie ohne Zeilen (Gegenrechnung), in SKR03 und SKR04, Ist und Soll.
 */

vi.mock("./extraction.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./extraction.ts")>();
  return { ...original, extractionAvailable: vi.fn(() => true), extractDocument: vi.fn() };
});

type Felder = import("./extraction.ts").ExtractedFields;
type Zeile = NonNullable<Felder["positionen"]>[number];

describe.skipIf(!testDatabaseUrl)("Belegzeilen buchen wie die Summe je Steuersatz (Postgres, #1975)", () => {
  let documents: typeof import("./index.ts");
  let extraction: typeof import("./extraction.ts");
  let vat: typeof import("../umsatzsteuer/vat-figures.ts");
  let cancellation: typeof import("./cancellation.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./index.ts");
    extraction = await import("./extraction.ts");
    vat = await import("../umsatzsteuer/vat-figures.ts");
    cancellation = await import("./cancellation.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll", privateShares: Record<string, number> = {}) {
    await leeren(sql)`truncate document_cancellations, vat_returns, write_offs, allocations, cash_entries, asset_depreciations, assets,
      journal_lines, journal_entries, document_splits, document_amounts, documents, exchange_rates, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, kleinunternehmer, private_shares)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', ${versteuerung}, ${kontenrahmen}, false,
              ${JSON.stringify(privateShares)}::jsonb)`;
  }

  /** Lädt einen Beleg mit diesen ausgelesenen Feldern hoch; die Auslesung ist gemockt */
  async function hochladen(felder: Omit<Felder, "invoiceNumber" | "warnings">) {
    seq++;
    const fields: Felder = { ...felder, invoiceNumber: `R-${seq}`, warnings: [] };
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({
      extraction: { quelle: "test" } as unknown as import("./extraction.ts").Extraction,
      fields,
    });
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 99, seq % 256, Math.floor(seq / 256)]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `beleg-${seq}.jpg` });
    return id;
  }

  /** Saldo je Konto der Buchungen des Belegs */
  async function salden(id: string) {
    const rows = await sql<{ account: string; saldo: number }[]>`select l.account, sum(l.debit - l.credit)::int as saldo
      from journal_lines l join journal_entries e on e.id = l.entry_id where e.source_id = ${id}
      group by l.account order by l.account`;
    return rows.map((r) => [r.account, r.saldo]);
  }

  /** Bucht den Beleg, wie er ausgelesen wurde, und gibt die Salden zurück */
  async function buchen(id: string) {
    const geladen = (await documents.getDocument(id))!;
    expect(documents.bookingIssues(geladen.document, geladen.amounts, today(), geladen.positionen)).toEqual([]);
    await documents.bookDocument(actor, id);
    return salden(id);
  }

  const basis = {
    supplierName: "Telekom Deutschland GmbH",
    supplierUstId: "DE123475223",
    documentDate: "2026-09-29",
    dueDate: null,
    currency: "EUR",
    category: "telefon" as const,
  };

  /** Telefonrechnung: zwei Zeilen zu 19 % (42,13 € netto, 8,00 € Steuer), eine Zeile zu 7 % (10,00 €, 0,70 €) */
  const telefon = {
    ...basis,
    amounts: [
      { taxRate: 1900 as const, net: 4_213, tax: 800 },
      { taxRate: 700 as const, net: 1_000, tax: 70 },
    ],
  };
  const telefonZeilen: Zeile[] = [
    { description: "Internet", taxRate: 1900, net: 3_360 },
    { description: "Telefon", taxRate: 1900, net: 853 },
    { description: "Zeitschrift", taxRate: 700, net: 1_000 },
  ];

  describe.each([
    ["SKR03", "ist"],
    ["SKR03", "soll"],
    ["SKR04", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s, %s", (kontenrahmen, versteuerung) => {
    it("mit 40 % Privatanteil: jedes Konto wie ohne Zeilen, Vorsteuer je Satz aus der Steuer laut Beleg", async () => {
      await firma(kontenrahmen, versteuerung, { telefon: 40 });
      const mit = await hochladen({ ...telefon, positionen: telefonZeilen });
      const ohne = await hochladen(telefon);
      const zeilen = (await documents.getDocument(mit))!.positionen;
      // Drei Zeilen und je Zeile eine Entnahme mit Verweis; zusammen genau die Beträge des Belegs
      // (1.685 = 1.344 + 341, 320 = 255 + 65)
      expect(zeilen.map((p) => [p.category, p.description, p.taxRate, p.net, p.tax])).toEqual([
        ["telefon", "Internet", 1900, 2_016, 383],
        ["telefon", "Telefon", 1900, 512, 97],
        ["telefon", "Zeitschrift", 700, 600, 42],
        ["privatentnahme", "", 1900, 1_344, 255],
        ["privatentnahme", "", 1900, 341, 65],
        ["privatentnahme", "", 700, 400, 28],
      ]);
      const gebucht = await buchen(mit);
      expect(gebucht).toEqual(await buchen(ohne));
      // Gegenrechnung: abziehbar sind 60 % der Steuer je Satz, 8,00 € → 4,80 € und 0,70 € → 0,42 €
      const vorsteuer = kontenrahmen === "SKR03" ? ["1576", "1571"] : ["1406", "1401"];
      expect(gebucht.filter(([konto]) => vorsteuer.includes(konto as string))).toEqual(
        kontenrahmen === "SKR03"
          ? [
              ["1571", 42],
              ["1576", 480],
            ]
          : [
              ["1401", 42],
              ["1406", 480],
            ],
      );
    }, 30_000);
  });

  it("Rundung je Zeile gegen je Beleg: die Vorsteuer bleibt die Steuer des Belegs", async () => {
    await firma("SKR03", "soll");
    // Drei Zeilen zu je 0,03 €: je Zeile gerundet wären es 3 × 0,01 € Steuer, auf dem Beleg stehen 0,02 € (19 % von 0,09 €)
    const id = await hochladen({
      ...basis,
      amounts: [{ taxRate: 1900, net: 9, tax: 2 }],
      positionen: [
        { description: "A", taxRate: 1900, net: 3 },
        { description: "B", taxRate: 1900, net: 3 },
        { description: "C", taxRate: 1900, net: 3 },
      ],
    });
    const zeilen = (await documents.getDocument(id))!.positionen;
    expect(zeilen.reduce((summe, p) => summe + p.tax, 0)).toBe(2);
    expect((await buchen(id)).filter(([konto]) => konto === "1576")).toEqual([["1576", 2]]);
    expect((await vat.computeVatFigures({ year: 2026, month: 9 })).kz66).toBe(2);
  }, 30_000);

  it("§ 13b mit Zeilen: Steuer und Vorsteuer wie ohne Zeilen", async () => {
    await firma("SKR03", "soll");
    const rc = {
      ...basis,
      supplierName: "Serverwerk Wien GmbH",
      supplierUstId: "ATU66123456",
      category: "edv" as const,
      reverseCharge: "eu" as const,
      amounts: [{ taxRate: 0 as const, net: 12_001, tax: 0 }],
    };
    const mit = await hochladen({
      ...rc,
      positionen: [
        { description: "Server A", taxRate: 0, net: 5_000 },
        { description: "Server B", taxRate: 0, net: 4_001 },
        { description: "Montage", taxRate: 0, net: 3_000 },
      ],
    });
    const ohne = await hochladen(rc);
    expect(await buchen(mit)).toEqual(await buchen(ohne));
  }, 30_000);

  it("innergemeinschaftlicher Erwerb mit Zeilen: bucht wie ohne Zeilen", async () => {
    await firma("SKR04", "ist");
    const erwerb = {
      ...basis,
      supplierName: "Bürobedarf Wien GmbH",
      supplierUstId: "ATU66123456",
      category: "buero" as const,
      reverseCharge: "ig_erwerb" as const,
      amounts: [{ taxRate: 0 as const, net: 20_000, tax: 0 }],
    };
    const mit = await hochladen({
      ...erwerb,
      positionen: [
        { description: "Papier", taxRate: 0, net: 15_000 },
        { description: "Toner", taxRate: 0, net: 5_000 },
      ],
    });
    const ohne = await hochladen(erwerb);
    expect(await buchen(mit)).toEqual(await buchen(ohne));
  }, 30_000);

  it("Fremdwährung mit Zeilen: die Positionen stehen in Euro, wie die Beträge des Belegs", async () => {
    await firma("SKR03", "soll");
    await sql`insert into exchange_rates (currency, month, rate, source) values ('USD', '2026-09', 1.0812, 'bmf')`;
    const usd = {
      ...basis,
      supplierName: "DigitalOcean LLC",
      supplierUstId: "",
      category: "edv" as const,
      currency: "USD",
      amounts: [{ taxRate: 0 as const, net: 10_000, tax: 0 }],
    };
    const mit = await hochladen({
      ...usd,
      positionen: [
        { description: "Droplet", taxRate: 0, net: 6_000 },
        { description: "Backup", taxRate: 0, net: 4_000 },
      ],
    });
    const geladen = (await documents.getDocument(mit))!;
    // 100,00 USD / 1,0812 = 92,49 €
    expect(geladen.amounts.map((a) => [a.net, a.originalNet])).toEqual([[9_249, 10_000]]);
    expect(geladen.positionen.reduce((summe, p) => summe + p.net, 0)).toBe(9_249);
    expect(geladen.positionen.map((p) => p.originalNet)).toEqual([6_000, 4_000]);
    const ohne = await hochladen(usd);
    expect(await buchen(mit)).toEqual(await buchen(ohne));
  }, 30_000);
  it("Fremdwährung mit Zeilen und Privatanteil: Netto laut Beleg je Position, auch an der Entnahme", async () => {
    await firma("SKR03", "soll", { edv: 25 });
    await sql`insert into exchange_rates (currency, month, rate, source) values ('USD', '2026-09', 1.0812, 'bmf')`;
    const usd = {
      ...basis,
      supplierName: "DigitalOcean LLC",
      supplierUstId: "",
      category: "edv" as const,
      currency: "USD",
      amounts: [{ taxRate: 0 as const, net: 10_000, tax: 0 }],
    };
    const mit = await hochladen({
      ...usd,
      positionen: [
        { description: "Droplet", taxRate: 0, net: 6_000 },
        { description: "Backup", taxRate: 0, net: 4_000 },
      ],
    });
    const geladen = (await documents.getDocument(mit))!;
    // 25 % privat je Zeile: Entnahme 25 % von 60,00 = 15,00 und von 40,00 = 10,00 USD, betrieblich 45,00 und 30,00 USD;
    // in Euro 92,49 € zusammen
    expect(geladen.positionen.map((p) => [p.category, p.originalNet])).toEqual([
      ["edv", 4_500],
      ["edv", 3_000],
      ["privatentnahme", 1_500],
      ["privatentnahme", 1_000],
    ]);
    expect(geladen.positionen.reduce((summe, p) => summe + p.net, 0)).toBe(9_249);
    const ohne = await hochladen(usd);
    expect(await buchen(mit)).toEqual(await buchen(ohne));
  }, 30_000);
  it("Fremdwährung mit Zeilen und Privatanteil, der Kurs kommt erst später: die Entnahme bleibt", async () => {
    await firma("SKR03", "soll", { edv: 25 });
    const usd = {
      ...basis,
      supplierName: "DigitalOcean LLC",
      supplierUstId: "",
      category: "edv" as const,
      currency: "USD",
      amounts: [{ taxRate: 0 as const, net: 10_000, tax: 0 }],
    };
    // Ausgelesen vor dem Kurs des Monats: alle Euro-Beträge 0, die Entnahme trägt nur das Netto laut Beleg
    const mit = await hochladen({
      ...usd,
      positionen: [
        { description: "Droplet", taxRate: 0, net: 6_000 },
        { description: "Backup", taxRate: 0, net: 4_000 },
      ],
    });
    const ohne = await hochladen(usd);
    expect((await documents.getDocument(mit))!.positionen.map((p) => [p.category, p.net, p.originalNet])).toEqual([
      ["edv", 0, 4_500],
      ["edv", 0, 3_000],
      ["privatentnahme", 0, 1_500],
      ["privatentnahme", 0, 1_000],
    ]);
    await sql`insert into exchange_rates (currency, month, rate, source) values ('USD', '2026-09', 1.0812, 'bmf')`;
    const { applyPublishedRates } = await import("./kurs.ts");
    expect(await applyPublishedRates(actor)).toBe(2);
    // 92,49 €, davon 25 % privat wie ohne Zeilen: 4.500 und 3.000 USD netto laut Beleg ergeben 41,62 € und 27,75 €
    // betrieblich; die Entnahmen tragen 13,87 € und 9,25 €, zusammen 23,12 €
    expect((await documents.getDocument(mit))!.positionen.map((p) => [p.category, p.net])).toEqual([
      ["edv", 4_162],
      ["edv", 2_775],
      ["privatentnahme", 1_387],
      ["privatentnahme", 925],
    ]);
    expect(await buchen(mit)).toEqual(await buchen(ohne));
  }, 30_000);

  it("Storno und Neu erfassen: die Gegenbuchung hebt jedes Konto auf, der neue Entwurf trägt dieselben Zeilen", async () => {
    await firma("SKR04", "soll", { telefon: 40 });
    const id = await hochladen({ ...telefon, positionen: telefonZeilen });
    const vorher = (await documents.getDocument(id))!.positionen;
    const gebucht = await buchen(id);
    expect((await vat.computeVatFigures({ year: 2026, month: 9 })).kz66).toBe(480 + 42);
    // September ist nicht gemeldet: Die Gegenbuchung steht im Monat der Belegbuchung und hebt dort alles auf
    await cancellation.cancelDocument(actor, id, { reason: "falscher Lieferant" }, "2026-10-05");
    expect((await salden(id)).every(([, saldo]) => saldo === 0)).toBe(true);
    expect((await vat.computeVatFigures({ year: 2026, month: 9 })).kz66).toBe(0);
    const neu = await cancellation.reenterDocument(actor, id);
    const kopie = (await documents.getDocument(neu))!.positionen;
    const ohneNummer = (p: (typeof vorher)[number]) => [p.category, p.description, p.taxRate, p.net, p.tax];
    expect(kopie.map(ohneNummer)).toEqual(vorher.map(ohneNummer));
    expect(await buchen(neu)).toEqual(gebucht);
    expect((await vat.computeVatFigures({ year: 2026, month: 9 })).kz66).toBe(480 + 42);
  }, 30_000);

  it("eine erkannte Zeile mit 0,00 € hindert das Buchen nicht", async () => {
    await firma("SKR03", "ist");
    const id = await hochladen({
      ...basis,
      amounts: [{ taxRate: 1900, net: 5_000, tax: 950 }],
      positionen: [
        { description: "Tarif", taxRate: 1900, net: 5_000 },
        { description: "Gutschrift Treuebonus", taxRate: 1900, net: 0 },
      ],
    });
    const geladen = (await documents.getDocument(id))!;
    expect(documents.bookingIssues(geladen.document, geladen.amounts, today(), geladen.positionen)).toEqual([]);
  }, 30_000);
});
