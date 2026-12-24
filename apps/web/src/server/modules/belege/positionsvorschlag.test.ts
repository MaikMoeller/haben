import type { ExpenseCategory } from "@haben/core";
import { buildEInvoice } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sampleDocument, sampleSeller } from "../../../../../../packages/dokumente/src/samples.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";
import { mitKontierung } from "./test-kontierung.ts";

/*
 * Kategorie je Position aus früheren Positionen desselben Lieferanten (#3636), mit Postgres: beim Auslesen und als
 * Begründung am Beleg. Das Beispiel ist die Monatsrechnung eines Marktplatzes mit Provision und Anzeigen. Daten erfunden.
 */

vi.mock("./extraction.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./extraction.ts")>();
  return { ...original, extractionAvailable: vi.fn(() => true), extractDocument: vi.fn() };
});

type Felder = import("./extraction.ts").ExtractedFields;
type Zeile = [beschreibung: string, kategorie: ExpenseCategory];

const ABRECHNUNG = { aufwand: 2_380, zahlungen: [1_190], saldo: 1_190, kostensumme: 2_380, betrag: 1_190 };

describe.skipIf(!testDatabaseUrl)("Kategorie je Position aus früheren Belegen (Postgres, #3636)", () => {
  let documents: typeof import("./index.ts");
  let extraction: typeof import("./extraction.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./index.ts");
    extraction = await import("./extraction.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate document_cancellations, journal_lines, journal_entries, document_splits, document_amounts, documents, exchange_rates,
      cost_centers, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, private_shares)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03', '{"telefon": 20}'::jsonb)`;
  });

  const jpeg = () => {
    seq++;
    return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 36, seq % 256, Math.floor(seq / 256)]);
  };
  const MARKTPLATZ = { supplierName: "Marktplatz Musterstadt GmbH", supplierUstId: "", supplierContactId: null };

  /** Gebuchter Beleg mit je 10,00 € netto je Zeile, zu 19 %, Einfuhrumsatzsteuer zu 0 % */
  async function gebucht(zeilen: Zeile[], supplierName = MARKTPLATZ.supplierName) {
    const satz = (category: ExpenseCategory) => (category === "einfuhrumsatzsteuer" ? 0 : 1900);
    const fields = mitKontierung({
      ...MARKTPLATZ,
      supplierName,
      invoiceNumber: `M-${seq}`,
      documentDate: "2026-10-01",
      dueDate: null,
      payment: "bank",
      note: "",
      amounts: [1900, 0].flatMap((taxRate) => {
        const net = zeilen.filter(([, category]) => satz(category) === taxRate).length * 1_000;
        return net > 0 ? [{ taxRate, net, tax: (net * taxRate) / 10_000 }] : [];
      }),
      positions: zeilen.map(([description, category]) => ({ description, category, taxRate: satz(category), net: 1_000 })),
    });
    const { id } = await documents.uploadDocument(actor, { bytes: jpeg(), filename: `m${seq}.jpg` }, { fields });
    await documents.bookDocument(actor, id);
    return id;
  }

  /** Die gemockte KI liest als Nächstes diese Zeilen mit je 10,00 € netto und die Kategorie „sonstiges“ aus */
  function kiLiest(beschreibungen: string[], over: Partial<Felder> = {}) {
    const netto = beschreibungen.length * 1_000;
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({
      extraction: { quelle: "test" } as unknown as import("./extraction.ts").Extraction,
      fields: {
        supplierName: MARKTPLATZ.supplierName,
        supplierUstId: "",
        invoiceNumber: `N-${seq}`,
        documentDate: "2026-12-01",
        dueDate: null,
        currency: "EUR",
        category: "sonstiges",
        amounts: [{ taxRate: 1900, net: netto, tax: netto * 0.19 }],
        positionen: beschreibungen.map((description) => ({ description, taxRate: 1900, net: 1_000 })),
        warnings: [],
        ...over,
      },
    });
  }

  /** Lädt einen Beleg hoch, den die KI so ausliest */
  async function ausgelesen(beschreibungen: string[], over: Partial<Felder> = {}, options: Parameters<typeof documents.uploadDocument>[2] = {}) {
    kiLiest(beschreibungen, over);
    const { id } = await documents.uploadDocument(actor, { bytes: jpeg(), filename: `n${seq}.jpg` }, options);
    return (await documents.getDocument(id))!;
  }
  const kategorien = ({ positionen }: Awaited<ReturnType<typeof ausgelesen>>) => positionen.map((p) => [p.description, p.category]);

  const monat = (n: number): Zeile[] => [
    [`Verkaufsprovision ${n}/2026`, "fremdleistung"],
    [`Grundgebühr ${n}/2026`, "fremdleistung"],
    [`Anzeigengebühr ${n}/2026`, "werbung"],
  ];

  it("jede ausgelesene Position bekommt die Kategorie, mit der ihre Beschreibung meist gebucht wurde", async () => {
    await gebucht(monat(10));
    await gebucht(monat(11));
    const neu = await ausgelesen(["Verkaufsprovision 12/2026", "ANZEIGENGEBÜHR 12 / 2026", "Versandetiketten"]);
    // Für die Versandetiketten gibt es keine frühere Position: die häufigste Kategorie des Lieferanten
    expect(kategorien(neu)).toEqual([
      ["Verkaufsprovision 12/2026", "fremdleistung"],
      ["ANZEIGENGEBÜHR 12 / 2026", "werbung"],
      ["Versandetiketten", "fremdleistung"],
    ]);
    expect(documents.bookingIssues(neu.document, neu.amounts, today(), neu.positionen)).toEqual([]);
  });

  it("ohne frühere Belege des Lieferanten bleibt die Kategorie der KI", async () => {
    await gebucht(monat(11), "Anderer Marktplatz GmbH");
    expect(kategorien(await ausgelesen(["Anzeigengebühr 12/2026"]))).toEqual([["Anzeigengebühr 12/2026", "sonstiges"]]);
  });

  it("stornierte Belege zählen nicht", async () => {
    await gebucht([["Anzeigengebühr", "werbung"]]);
    for (const _ of [1, 2]) await documents.cancelDocument(actor, await gebucht([["Anzeigengebühr", "buero"]]), { reason: "falsch erfasst" }, "2026-10-05");
    expect(kategorien(await ausgelesen(["Anzeigengebühr"]))).toEqual([["Anzeigengebühr", "werbung"]]);
  });

  it("der Privatanteil der Firmendaten richtet sich nach der Kategorie der Position", async () => {
    await gebucht([
      ["Mobilfunk", "telefon"],
      ["Anzeigengebühr", "werbung"],
      ["Rufnummer", "telefon"],
    ]);
    const neu = await ausgelesen(["Mobilfunk", "Anzeigengebühr"]);
    expect(neu.positionen.map((p) => [p.category, p.net, p.tax, p.parentId])).toEqual([
      ["telefon", 800, 152, null],
      ["werbung", 1_000, 190, null],
      ["privatentnahme", 200, 38, 1],
    ]);
  });

  it.each([
    ["Fremdwährung", { currency: "USD" }],
    ["innergemeinschaftlicher Erwerb", { reverseCharge: "ig_erwerb" as const }],
    // Kosten 23,80 €, davon 11,90 € vorausgezahlt: Gebucht wird die Differenz, auf eine Kontierung (#3005)
    ["Abrechnung über einen Zeitraum", { abrechnung: ABRECHNUNG, amounts: [{ taxRate: 1900, net: 1_000, tax: 190 }] }],
  ])("%s bucht nur mit einer Kategorie: Es bleibt bei der des Lieferanten", async (_, over) => {
    await gebucht(monat(11));
    const neu = await ausgelesen(["Verkaufsprovision", "Anzeigengebühr"], over);
    expect(kategorien(neu)).toEqual([
      ["Verkaufsprovision", "fremdleistung"],
      ["Anzeigengebühr", "fremdleistung"],
    ]);
  });

  it("auch der von Hand gewählte innergemeinschaftliche Erwerb, wenn die KI den Beleg neu ausliest", async () => {
    await gebucht(monat(11));
    const { document } = await ausgelesen(["Verkaufsprovision", "Anzeigengebühr"]);
    await sql`update documents set reverse_charge = 'ig_erwerb' where id = ${document.id}`;
    kiLiest(["Verkaufsprovision", "Anzeigengebühr 12"]);
    await (await documents.reextractQueued(actor, document.id)).work;
    expect(kategorien((await documents.getDocument(document.id))!)).toEqual([
      ["Verkaufsprovision", "fremdleistung"],
      ["Anzeigengebühr 12", "fremdleistung"],
    ]);
  });

  it("§ 13b bucht mehrere Kategorien: Es gilt die der Position", async () => {
    await gebucht(monat(11));
    const neu = await ausgelesen(["Verkaufsprovision", "Anzeigengebühr"], { reverseCharge: "eu", amounts: [{ taxRate: 1900, net: 2_000, tax: 0 }] });
    expect(kategorien(neu).map(([, kategorie]) => kategorie)).toEqual(["fremdleistung", "werbung"]);
  });

  it.each([
    ["Fremdleistung", "Vorlageprovision", "fremdleistung"],
    ["Einfuhrumsatzsteuer", "Einfuhrumsatzsteuer", "einfuhrumsatzsteuer"],
  ] as const)("die Kostenstelle vom Hochladen folgt der Kategorie der Zeile, auch wenn der Lieferant meist %s hat", async (_, meist, kategorie) => {
    await sql`insert into cost_centers (dimension, code, name, created_by) values ('kost1', 'NORD', 'Nord', 'test')`;
    await gebucht([
      ["Einfuhrumsatzsteuer", "einfuhrumsatzsteuer"],
      ["Vorlageprovision", "fremdleistung"],
    ]);
    await gebucht([[meist, kategorie]]);
    const neu = await ausgelesen(["Einfuhrumsatzsteuer", "Vorlageprovision"], {}, { kostenstellen: { kost1: "NORD" } });
    // Einfuhrumsatzsteuer ist kein Aufwand und trägt keine (#313)
    expect(neu.positionen.map((p) => [p.category, Boolean(p.kost1Id)])).toEqual([
      ["einfuhrumsatzsteuer", false],
      ["fremdleistung", true],
    ]);
  });

  it("die Zeilen einer E-Rechnung bekommen den Vorschlag wie die der KI", async () => {
    await gebucht(monat(11), sampleSeller.name);
    const rechnung = sampleDocument({
      number: "MM-2026-12",
      lines: ["Verkaufsprovision 12/2026", "Anzeigengebühr 12/2026"].map((description) => ({
        description,
        quantity: 1000,
        unit: "Psch.",
        unitPrice: 1_000,
        taxRate: 1900 as const,
      })),
    });
    const { id } = await documents.uploadDocument(actor, { bytes: (await buildEInvoice(rechnung)).pdf, filename: "marktplatz.pdf" });
    const neu = (await documents.getDocument(id))!;
    expect(neu.document.extractedBy).not.toBe("ki");
    expect(kategorien(neu)).toEqual([
      ["Verkaufsprovision 12/2026", "fremdleistung"],
      ["Anzeigengebühr 12/2026", "werbung"],
    ]);
  }, 30_000);

  it("wo Haben keine Ausgabe vorschlägt, etwa bei einer erhaltenen Gutschrift, auch keine je Position", async () => {
    await gebucht(monat(11));
    const { vorschlaege } = await import("./vorschlaege.ts");
    const fields = {
      supplierName: MARKTPLATZ.supplierName,
      supplierUstId: "",
      category: "sonstiges",
      positionen: [{ description: "Anzeigengebühr", taxRate: 1900, net: 1_000 }],
    } as unknown as Felder;
    expect(Object.keys((await vorschlaege(fields, true, false, {})).positionen)).toEqual(["anzeigengebühr"]);
    expect((await vorschlaege(fields, true, true, {})).positionen).toEqual({});
  });

  it("ein Anlagegut neben anderem hält beim Buchen an, statt still Betriebsausgabe zu werden", async () => {
    await gebucht([["Tastatur", "buero"]]);
    await gebucht([["Maus", "buero"]]);
    const { id } = await documents.uploadDocument(
      actor,
      { bytes: jpeg(), filename: "notebook.jpg" },
      {
        fields: mitKontierung({
          ...MARKTPLATZ,
          invoiceNumber: "A-1",
          documentDate: "2026-10-01",
          dueDate: null,
          payment: "bank",
          note: "",
          amounts: [{ taxRate: 1900, net: 100_000, tax: 19_000 }],
          positions: [{ description: "Notebook", category: "anlage", taxRate: 1900, net: 100_000 }],
          asset: { name: "Notebook", kind: "edv", method: "digital", usefulLifeMonths: null },
        }),
      },
    );
    await documents.bookDocument(actor, id);
    const neu = await ausgelesen(["Notebook", "Maus"]);
    expect(kategorien(neu)).toEqual([
      ["Notebook", "anlage"],
      ["Maus", "buero"],
    ]);
    expect(documents.bookingIssues(neu.document, neu.amounts, today(), neu.positionen)).toContain(
      "Anlagegüter lassen sich nicht neben anderen Kategorien buchen; erfasse sie als eigenen Beleg",
    );
  });

  it("zur Begründung: Anzahl der Positionen und letzte Buchung, auch zwei Zeilen eines Belegs", async () => {
    await gebucht([
      ["Anzeigengebühr 1", "werbung"],
      ["Anzeigengebühr 2", "werbung"],
    ]);
    const zuletzt = await gebucht([["Anzeigengebühr 3", "werbung"]]);
    await gebucht([["Anzeigengebühr 4", "buero"]]);
    // Nicht gefragt, also nicht in der Antwort
    await gebucht([["Verkaufsprovision", "fremdleistung"]]);
    const [doc] = await sql`select locked_at from documents where id = ${zuletzt}`;
    expect(await documents.positionsvorschlaege(MARKTPLATZ, ["Anzeigengebühr 12/2026", "Versand", "12/2026", ""])).toEqual({
      anzeigengebühr: { category: "werbung", count: 3, total: 4, last: new Date(doc!.locked_at as string).toISOString() },
    });
  });
});
