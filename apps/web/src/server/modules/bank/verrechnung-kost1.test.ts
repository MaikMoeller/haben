import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

const KONTEN = {
  SKR03: { zwischen: "1548", vorsteuer: "1576", verrechnung: "1590", verbindlichkeiten: "1600" },
  SKR04: { zwischen: "1434", vorsteuer: "1406", verrechnung: "1370", verbindlichkeiten: "3300" },
} as const;

describe.skipIf(!testDatabaseUrl)("Aufheben einer Verrechnung mit KOST1 (Postgres, #484)", () => {
  let documents: typeof import("../belege/documents.ts");
  let verrechnung: typeof import("./verrechnung.ts");
  let kostenstellen: typeof import("../kostenstellen/index.ts");
  let sql: postgres.Sql;
  const actor = "kost1-verrechnung";
  let lauf = 0;
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 17]);

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("../belege/documents.ts");
    verrechnung = await import("./verrechnung.ts");
    kostenstellen = await import("../kostenstellen/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04" = "SKR03") {
    await leeren(sql)`truncate document_cancellations, document_settlements, vat_returns, year_closings, write_offs, allocations,
      cash_entries, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, document_amounts,
      document_splits, documents, contact_versions, contacts, cost_centers, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban,
        versteuerung, kontenrahmen, rechtsform, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'ist', ${kontenrahmen}, 'einzelunternehmen', 14)`;
  }

  /** Gebuchter Beleg über die Bank; negative Beträge ergeben eine Gutschrift des Lieferanten */
  async function beleg(input: { datum: string; net: number; tax: number; erstattetBezahltes?: boolean; nummer?: string; positions?: unknown[] }) {
    lauf++;
    const bytes = new Uint8Array([...JPEG, lauf % 251, Math.floor(lauf / 251)]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `beleg-${lauf}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Stadtwerke Beispiel GmbH",
        supplierUstId: "",
        invoiceNumber: input.nummer ?? `B-${lauf}`,
        documentDate: input.datum,
        dueDate: null,
        category: "software",
        payment: "bank",
        note: "",
        erstattetBezahltes: input.erstattetBezahltes ?? false,
        currency: "EUR",
        exchangeRate: null,
        amounts: [{ taxRate: 1900, net: input.net, tax: input.tax }],
        ...(input.positions ? { positions: input.positions } : {}),
      } as never),
    );
    await documents.bookDocument(actor, id);
    return id;
  }

  async function saldoJeKost1(konto: string) {
    const rows = await sql`select kost1, sum(debit - credit)::int as saldo from journal_lines where account = ${konto}
      group by kost1 having sum(debit - credit) <> 0 order by kost1`;
    return rows.map((r) => `${r.kost1}|${r.saldo}`);
  }

  it("Aufheben dreht die Umbuchung der Vorsteuer je KOST1 zurück (SKR03)", async () => {
    await firma();
    const k = KONTEN.SKR03;
    const a = await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "KOST_A", name: "A" });
    const b = await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "KOST_B", name: "B" });
    const rechnung = await beleg({ datum: "2026-03-10", net: 10_000, tax: 1_900, nummer: "RE-300" });
    const gutschrift = await beleg({
      datum: "2026-03-12",
      net: -10_000,
      tax: -1_900,
      erstattetBezahltes: true,
      nummer: "GS-300",
      positions: [
        { category: "software", taxRate: 1900, net: -6_000, kost1Id: a },
        { category: "software", taxRate: 1900, net: -4_000, kost1Id: b },
      ],
    });
    const vorher = await saldoJeKost1(k.zwischen);
    expect(vorher).toEqual(["KOST_A|-1140", "KOST_B|-760"]);
    const { ids } = await verrechnung.settleDocuments(actor, {
      documentId: rechnung,
      counterDocumentId: gutschrift,
      amount: 5_950,
      date: "2026-03-12",
      note: "Teilverrechnung",
    });
    expect(await saldoJeKost1(k.zwischen)).toEqual(["KOST_A|-570", "KOST_B|-380"]);
    await verrechnung.reverseSettlement(actor, ids[0]!, "2026-03-20", "Korrektur");
    expect(await saldoJeKost1(k.zwischen)).toEqual(vorher);
  }, 30_000);
});
