import type { Kontenrahmen } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Das Blatt des Arbeitszimmers und die Anlage EÜR teilen eine Zahlung auf dieselben Journalzeilen auf (zahlungsAnteil). Tragen
 * zwei Positionen denselben Betrag, entscheidet die Reihenfolge der Zeilen, welche den Rundungscent bekommt (#3437). Beide
 * müssen deshalb dieselbe Reihenfolge nehmen, sonst meldet das Blatt eine Differenz zur Zeile E6003101.
 */
describe.skipIf(!testDatabaseUrl)("Jahresaufstellung Arbeitszimmer: dieselbe Zeilenfolge wie die EÜR (Postgres, #3437)", () => {
  let bank: typeof import("../bank/index.ts");
  let documents: typeof import("../belege/documents.ts");
  let annual: typeof import("./annual.ts");
  let aufstellung: typeof import("./arbeitszimmer-aufstellung.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("../bank/index.ts");
    documents = await import("../belege/documents.ts");
    annual = await import("./annual.ts");
    aufstellung = await import("./arbeitszimmer-aufstellung.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate document_settlements, document_cancellations, write_offs, vat_returns, allocations, cash_entries, bank_transactions, bank_imports,
      bank_accounts, journal_lines, journal_entries, document_splits, document_amounts, documents, recurring_documents, pauschalen, year_closings, company cascade`;
  });

  async function firma(kontenrahmen: Kontenrahmen) {
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, kleinunternehmer, rechtsform)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'ist', ${kontenrahmen}, false, 'einzelunternehmen')`;
  }

  /** Beleg über 238,00 € mit zwei Positionen zu je 100,00 € netto, davon 50,02 € bezahlt */
  async function belegMitTeilzahlung(kategorien: readonly string[], kennung: number) {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x5a, kennung]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: "az-folge.jpg" });
    await documents.updateDocument(actor, id, {
      supplierName: "Malerbetrieb Muster",
      supplierUstId: "",
      invoiceNumber: "AZ-1",
      documentDate: "2026-02-10",
      dueDate: null,
      category: null,
      payment: "bank",
      paidAt: null,
      note: "",
      privateShare: 0,
      reverseCharge: null,
      currency: "EUR",
      exchangeRate: null,
      amounts: [{ taxRate: 1900, net: 20_000, tax: 3_800 }],
      positions: kategorien.map((category) => ({ category, ownAccountId: null, taxRate: 1900, net: 10_000, description: category, parentId: null })),
    } as Parameters<typeof documents.updateDocument>[2]);
    await documents.bookDocument(actor, id);
    const csv = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n"15.03.26";"15.03.26";"Gebucht";"Testfirma";"Malerbetrieb Muster";"AZ-1";"Ausgang";"DE02100100100006820101";"-50,02";"";"";""\n`;
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(csv), filename: "auszug.csv" }, null);
    const [umsatz] = await sql<{ id: string }[]>`select id from bank_transactions`;
    await bank.allocate(actor, { kind: "document", transactionId: umsatz!.id, documentId: id, amount: -5_002 });
  }

  // Vorsteuer 38,00 × 50,02 / 238,00 = 7,99 €, netto 42,03 €: je Position 21,02 € oder 21,01 €. Welche den Cent trägt, steht
  // nirgends vor; Blatt und Anlage EÜR müssen aber dieselbe nehmen.
  it.each([
    { kontenrahmen: "SKR03" as const, kategorien: ["arbeitszimmer", "reparatur"] },
    { kontenrahmen: "SKR03" as const, kategorien: ["reparatur", "arbeitszimmer"] },
    { kontenrahmen: "SKR04" as const, kategorien: ["arbeitszimmer", "reparatur"] },
    { kontenrahmen: "SKR04" as const, kategorien: ["reparatur", "arbeitszimmer"] },
  ])(
    "Teilzahlung auf zwei gleich hohe Positionen $kategorien: Blatt und Anlage EÜR gleich, $kontenrahmen",
    async ({ kontenrahmen, kategorien }) => {
      await firma(kontenrahmen);
      await belegMitTeilzahlung(kategorien, kontenrahmen === "SKR03" ? 1 : 2);
      const blatt = (await aufstellung.arbeitszimmerAufstellungJahr(2026))!;
      const zeilen = blatt.halbjahre.flatMap((h) => h.monate.flatMap((m) => m.zeilen));
      const euer = (await annual.euerYear(2026)).figures.arbeitszimmer;
      expect([2_101, 2_102]).toContain(euer);
      expect(zeilen.map((z) => z.betrieblich)).toEqual([euer]);
      expect(blatt.hinweise.filter((h) => h.startsWith("Abgleich mit der Anlage EÜR"))).toEqual([]);
    },
    30_000,
  );
});
