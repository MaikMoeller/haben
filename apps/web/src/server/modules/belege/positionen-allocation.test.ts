import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "./test-kontierung.ts";

/*
 * Privatanteil nach Fläche (#2721, document_splits.allocation): Die Fläche geht mit der Entnahme in die Datenbank, kommt
 * beim Laden wieder und bleibt auf den Wegen, die Positionen neu schreiben (duplizieren, nach dem Storno neu erfassen).
 * Eine Fläche, zu der der Betrag nicht passt, lehnt der Server ab, der CHECK eine an einer anderen Position. Miete einer
 * Wohnung, 1.150,00 € zu 0 %, davon 14,77 von 80,42 qm betrieblich: 81,63 % privat, 938,75 €.
 */

describe.skipIf(!testDatabaseUrl)("Privatanteil nach Fläche (Postgres)", () => {
  let documents: typeof import("./index.ts");
  let duplizieren: typeof import("./duplizieren.ts");
  let cancellation: typeof import("./cancellation.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let fileSeq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./index.ts");
    duplizieren = await import("./duplizieren.ts");
    cancellation = await import("./cancellation.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function reset(kontenrahmen: "SKR03" | "SKR04") {
    await leeren(sql)`truncate document_cancellations, write_offs, allocations, bank_transactions, bank_imports, bank_accounts, cash_entries,
      journal_lines, journal_entries, document_splits, document_amounts, documents, recurring_documents, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', ${kontenrahmen}, false)`;
  }

  type Eingabe = Parameters<typeof documents.updateDocument>[2];

  const flaeche = { kind: "area", business: 14_770, total: 80_420 } as const;
  const miete = { category: "miete", ownAccountId: null, taxRate: 0, net: 21_125, description: "Miete Dezember", parentId: null };
  const entnahme = { category: "privatentnahme", ownAccountId: null, taxRate: 0, net: 93_875, description: "", parentId: 1, allocation: flaeche };

  const eingabe = (fall: Partial<Eingabe>) =>
    ({
      supplierName: "Hausverwaltung Muster",
      supplierUstId: "",
      invoiceNumber: `M-${fileSeq}`,
      documentDate: "2026-12-01",
      dueDate: null,
      category: null,
      payment: "bank",
      note: "",
      privateShare: 0,
      reverseCharge: null,
      currency: "EUR",
      exchangeRate: null,
      amounts: [{ taxRate: 0, net: 115_000, tax: 0 }],
      positions: [miete, entnahme],
      ...fall,
    }) as Eingabe;

  const datei = () => {
    fileSeq++;
    return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x52, fileSeq % 256, Math.floor(fileSeq / 256), 92]);
  };

  async function beleg(fall: Partial<Eingabe> = {}) {
    const { id } = await documents.uploadDocument(actor, { bytes: datei(), filename: `miete-${fileSeq}.jpg` });
    await documents.updateDocument(actor, id, mitKontierung(eingabe(fall)));
    return id;
  }

  const geladen = async (id: string) =>
    (await documents.getDocument(id))!.positionen.map(({ category, net, parentId, allocation }) => [category, net, parentId ?? null, allocation ?? null]);

  const erwartet = [
    ["miete", 21_125, null, null],
    ["privatentnahme", 93_875, 1, flaeche],
  ];

  for (const kontenrahmen of ["SKR03", "SKR04"] as const) {
    it(`${kontenrahmen}: Die Fläche kommt beim Laden wieder, auch nach erneutem Speichern`, async () => {
      await reset(kontenrahmen);
      const id = await beleg();
      expect(await geladen(id)).toEqual(erwartet);
      await documents.updateDocument(actor, id, mitKontierung(eingabe({ note: "zweimal" })));
      expect(await geladen(id)).toEqual(erwartet);
    });

    it(`${kontenrahmen}: Duplikat und Neuerfassung nach dem Storno behalten die Fläche`, async () => {
      await reset(kontenrahmen);
      const id = await beleg();
      const kopie = await duplizieren.duplicateDocument(actor, id, { bytes: datei(), filename: "kopie.jpg" });
      expect(await geladen(kopie.id)).toEqual(erwartet);
      await documents.bookDocument(actor, id);
      await cancellation.cancelDocument(actor, id, { reason: "falscher Monat" }, "2026-12-05");
      expect(await geladen(await cancellation.reenterDocument(actor, id))).toEqual(erwartet);
    });

    it(`${kontenrahmen}: Gebucht ist die Fläche mit dem Beleg gesperrt`, async () => {
      await reset(kontenrahmen);
      const id = await beleg();
      await documents.bookDocument(actor, id);
      await expect(sql`update document_splits set allocation = null where document_id = ${id} and allocation is not null`).rejects.toThrow();
    });
  }

  it("verwendet beim späteren Kurs die gespeicherte Fläche auch bei gerundet ganz privatem Netto in GBP", async () => {
    await reset("SKR03");
    const allocation = { kind: "area", business: 10_000, total: 100_000 } as const;
    const fall = {
      currency: "GBP",
      amounts: [{ taxRate: 0, net: 0, tax: 0, originalNet: 5, originalTax: 0 }],
      positions: [
        { ...miete, net: 0 },
        { ...entnahme, net: 5, allocation },
      ],
    } as Partial<Eingabe>;
    const wartend = await beleg(fall);
    const { storeExchangeRates } = await import("../stammdaten/index.ts");
    await storeExchangeRates(actor, [{ currency: "GBP", month: "2026-12", rate: "0.80" }], "bmf");
    expect(await documents.applyPublishedRates(actor)).toBe(1);
    // 0,05 GBP ergeben 0,06 €. Auf 90 % privat entfallen gerundet 0,05 €, auf die betriebliche Fläche 0,01 €.
    for (const id of [wartend, await beleg(fall)]) {
      expect(await geladen(id)).toEqual([
        ["miete", 1, null, null],
        ["privatentnahme", 5, 1, allocation],
      ]);
    }
  });

  it("Duplikat einer Miete ohne Beschreibung mit glattem Satz behält die Fläche", async () => {
    // 20 von 80 qm sind 75 % privat: Ohne Fläche wäre das eine Kategorie mit Privatanteil
    await reset("SKR03");
    const glatt = { kind: "area", business: 20_000, total: 80_000 } as const;
    const id = await beleg({
      amounts: [{ taxRate: 0, net: 100_000, tax: 0 }],
      positions: [
        { ...miete, net: 25_000, description: "" },
        { ...entnahme, net: 75_000, allocation: glatt },
      ],
    } as Partial<Eingabe>);
    const kopie = await duplizieren.duplicateDocument(actor, id, { bytes: datei(), filename: "glatt.jpg" });
    expect(await geladen(kopie.id)).toEqual([
      ["miete", 25_000, null, null],
      ["privatentnahme", 75_000, 1, glatt],
    ]);
  });

  it("lehnt eine Fläche ab, zu der der Betrag nicht passt", async () => {
    await reset("SKR03");
    const { id } = await documents.uploadDocument(actor, { bytes: datei(), filename: "falsch.jpg" });
    await expect(
      documents.updateDocument(
        actor,
        id,
        mitKontierung(
          eingabe({
            positions: [
              { ...miete, net: 31_125 },
              { ...entnahme, net: 83_875 },
            ],
          } as Partial<Eingabe>),
        ),
      ),
    ).rejects.toThrow("Position 2: Der Privatanteil passt nicht zur Fläche, laut Fläche sind 81,63 % privat");
  });

  it("speichert die Fläche bei Steuer laut Rechnung, die von der gerechneten abweicht", async () => {
    // 1.000,00 € netto zu 19 %, 40 von 80 qm: Das Formular spaltet vom Brutto der Position 1.190,00 € die Hälfte ab, 500,00 €
    // und 95,00 € Steuer. Die Rechnung weist 190,05 € Steuer aus (§ 14 Abs. 4 Nr. 8 UStG), die 5 Cent trägt der Betrieb.
    // Mit einem gewöhnlichen „davon privat“ zu 50 % speichert der Beleg so; mit der Fläche muss er es genauso.
    await reset("SKR03");
    const halb = { kind: "area", business: 40_000, total: 80_000 } as const;
    const positionen = [
      { ...miete, taxRate: 1900, net: 50_000 },
      { ...entnahme, taxRate: 1900, net: 50_000, tax: 9_500, allocation: halb },
    ];
    const id = await beleg({ amounts: [{ taxRate: 1900, net: 100_000, tax: 19_005 }], positions: positionen } as Partial<Eingabe>);
    expect(await geladen(id)).toEqual([
      ["miete", 50_000, null, null],
      ["privatentnahme", 50_000, 1, halb],
    ]);
  });

  it("lehnt eine Fläche unter einer Kategorie ohne Anteil nach Fläche ab", async () => {
    await reset("SKR03");
    const { id } = await documents.uploadDocument(actor, { bytes: datei(), filename: "telefon.jpg" });
    await expect(
      documents.updateDocument(actor, id, mitKontierung(eingabe({ positions: [{ ...miete, category: "telefon" }, entnahme] } as Partial<Eingabe>))),
    ).rejects.toThrow(
      "Position 2: Für Telefon gibt es keinen Privatanteil nach Fläche; möglich ist er nur bei Miete für Geschäftsräume und beim häuslichen Arbeitszimmer",
    );
  });

  it("speichert die Fläche auch unter dem Arbeitszimmer (#2853)", async () => {
    await reset("SKR03");
    const id = await beleg({ positions: [{ ...miete, category: "arbeitszimmer" }, entnahme] } as Partial<Eingabe>);
    expect(await geladen(id)).toEqual([
      ["arbeitszimmer", 21_125, null, null],
      ["privatentnahme", 93_875, 1, flaeche],
    ]);
  });

  it("CHECK: eine Fläche nur an einer Entnahme und nur mit bekannter Art", async () => {
    await reset("SKR03");
    const id = await beleg();
    await expect(
      sql`insert into document_splits (document_id, position, category, tax_rate, net, tax, allocation)
        values (${id}, 9, 'miete', 0, 1, 0, ${JSON.stringify(flaeche)}::jsonb)`,
    ).rejects.toThrow(/document_splits_allocation_entnahme/);
    await expect(
      sql`insert into document_splits (document_id, position, category, tax_rate, net, tax, allocation)
        values (${id}, 9, 'privatentnahme', 0, 1, 0, ${JSON.stringify({ kind: "distance", business: 1, total: 2 })}::jsonb)`,
    ).rejects.toThrow(/document_splits_allocation_entnahme/);
    // Ohne Art, JSON-null oder ohne Flächen ergäbe der Vergleich SQL-NULL, und den nähme ein CHECK an
    for (const wert of ["{}", "null", JSON.stringify({ kind: "area" }), JSON.stringify({ kind: "area", business: "1", total: 2 })]) {
      await expect(
        sql`insert into document_splits (document_id, position, category, tax_rate, net, tax, allocation)
          values (${id}, 9, 'privatentnahme', 0, 1, 0, ${wert}::jsonb)`,
        wert,
      ).rejects.toThrow(/document_splits_allocation_entnahme/);
    }
  });
});

describe("Privatanteil nach Fläche bei neuem Kurs (#2721)", () => {
  it("behält die Fläche, wenn der Kurs die Positionen neu rechnet", async () => {
    const { positionenZumKurs } = await import("./beleg-eingabe.ts");
    const flaeche = { kind: "area", business: 20_000, total: 80_000 } as const;
    const neu = positionenZumKurs(
      [
        {
          position: 1,
          category: "miete",
          ownAccountId: null,
          taxRate: 0,
          net: 0,
          tax: 0,
          description: "",
          originalNet: 25_000,
          parentId: null,
          allocation: null,
        },
        {
          position: 2,
          category: "privatentnahme",
          ownAccountId: null,
          taxRate: 0,
          net: 0,
          tax: 0,
          description: "",
          originalNet: 75_000,
          parentId: 1,
          allocation: flaeche,
        },
      ],
      [{ taxRate: 0, net: 90_000, tax: 0, originalNet: 100_000, originalTax: 0, vorsteuerAnteil: null }],
    );
    expect(neu.map((p) => [p.category, p.net, p.parentId ?? null, p.allocation ?? null])).toEqual([
      ["miete", 22_500, null, null],
      ["privatentnahme", 67_500, 1, flaeche],
    ]);
  });
});
