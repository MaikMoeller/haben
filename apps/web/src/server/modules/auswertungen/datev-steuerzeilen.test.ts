import { parseDatevBuchungsstapel } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { dkbCsv } from "../bank/test-kontoauszug.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * DATEV-Export mit KOST1 an Steuerzeilen (#484): Umsatz- und Vorsteuerzeilen tragen im Journal die KOST1 ihrer Erlös- oder
 * Aufwandszeile. DATEV führt sie dort nicht: Der Stapel bleibt, wie er ohne diese KOST1 war, auch wenn eine Steuerzeile
 * wegen der KOST1 auf mehrere Journalzeilen verteilt ist. Die Gegenprobe für das Weglassen steht in datev-kostenstellen.test.ts.
 */

describe.skipIf(!testDatabaseUrl)("DATEV-Export lässt KOST an Steuerzeilen weg (Postgres, #484)", () => {
  let datev: typeof import("./datev-export.ts");
  let documents: typeof import("../belege/documents.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "datev-steuerzeilen";
  let lauf = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    datev = await import("./datev-export.ts");
    documents = await import("../belege/documents.ts");
    bank = await import("../bank/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function reset(kontenrahmen: "SKR03" | "SKR04") {
    angelegt = null;
    await leeren(sql)`truncate document_cancellations, vat_returns, write_offs, allocations, bank_transactions, bank_imports, bank_accounts,
      cash_entries, journal_lines, journal_entries, document_splits, document_amounts, documents, year_closings, cost_centers, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, kleinunternehmer,
                                   datev_berater_nr, datev_mandant_nr)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'soll', ${kontenrahmen}, false,
              '29098', '55003')`;
  }

  const kostenstelle = async (dimension: "kost1" | "kost2", code: string) =>
    (await import("../kostenstellen/index.ts")).createCostCenter(actor, { dimension, code, name: code });

  let angelegt: { a: string; b: string; standort: string } | null = null;
  /** KFZ_A, KFZ_B und STANDORT, je Durchlauf einmal angelegt */
  async function kostenstellen() {
    angelegt ??= { a: await kostenstelle("kost1", "KFZ_A"), b: await kostenstelle("kost1", "KFZ_B"), standort: await kostenstelle("kost2", "STANDORT") };
    return angelegt;
  }

  /** Beleg über 100,00 € netto zu 19 % in zwei Positionen (60 und 40 €) auf KFZ_A (mit Standort) und KFZ_B */
  async function beleg(felder: Record<string, unknown> = {}) {
    lauf++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, lauf % 256, 5, 84]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `steuerzeilen-${lauf}.jpg` });
    const { a, b, standort } = await kostenstellen();
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Muster-Tankstelle",
        supplierUstId: "",
        invoiceNumber: `T-${lauf}`,
        documentDate: "2026-09-15",
        dueDate: null,
        payment: "bank",
        note: "",
        amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
        positions: [
          { category: "kfzBetrieb", taxRate: 1900, net: 6_000, kost1Id: a, kost2Id: standort },
          { category: "kfzBetrieb", taxRate: 1900, net: 4_000, kost1Id: b },
        ],
        ...felder,
      } as never),
    );
    await documents.bookDocument(actor, id);
    return id;
  }

  const journal = (quelle: string, quellId?: string) => sql<{ account: string; debit: number; credit: number; kost1: string | null; kost2: string | null }[]>`
    select l.account, l.debit::int as debit, l.credit::int as credit, l.kost1, l.kost2 from journal_lines l join journal_entries e on e.id = l.entry_id
     where e.source_type = ${quelle} ${quellId ? sql`and e.source_id = ${quellId}` : sql``} order by l.account, l.debit desc, l.credit desc, l.kost1`;

  const stapel = async () => parseDatevBuchungsstapel((await datev.datevExport(2026)).bytes).bookings;

  it.each([
    ["SKR03", "1576", "4530"],
    ["SKR04", "1406", "6530"],
  ] as const)(
    "%s: die Vorsteuer trägt im Journal KOST1 je Position, im Stapel keine Kostenstelle",
    async (kr, vorsteuer, aufwand) => {
      await reset(kr);
      const id = await beleg();
      const zeilen = await journal("document", id);
      expect(zeilen.filter((l) => l.account === vorsteuer)).toEqual([
        { account: vorsteuer, debit: 1_140, credit: 0, kost1: "KFZ_A", kost2: null },
        { account: vorsteuer, debit: 760, credit: 0, kost1: "KFZ_B", kost2: null },
      ]);
      expect(zeilen.filter((l) => l.account === aufwand).map((l) => [l.debit, l.kost1, l.kost2])).toEqual([
        [6_000, "KFZ_A", "STANDORT"],
        [4_000, "KFZ_B", null],
      ]);

      const buchungen = await stapel();
      const steuer = buchungen.filter((b) => b.account === vorsteuer || b.contraAccount === vorsteuer);
      expect(steuer.map((b) => [b.amount, b.costCenter1, b.costCenter2])).toEqual([[1_900, "", ""]]);
      expect(
        buchungen
          .filter((b) => b.account === aufwand || b.contraAccount === aufwand)
          .map((b) => [b.amount, b.costCenter1, b.costCenter2])
          .sort(),
      ).toEqual([
        [4_000, "KFZ_B", ""],
        [6_000, "KFZ_A", "STANDORT"],
      ]);
    },
    30_000,
  );

  it("eine Position mit, eine ohne KOST1: die Vorsteuer geht trotzdem als ein Buchungssatz hinaus", async () => {
    await reset("SKR03");
    const { a } = await kostenstellen();
    const id = await beleg({
      positions: [
        { category: "kfzBetrieb", taxRate: 1900, net: 6_000, kost1Id: a },
        { category: "kfzBetrieb", taxRate: 1900, net: 4_000 },
      ],
    });
    expect((await journal("document", id)).filter((l) => l.account === "1576").map((l) => [l.debit, l.kost1])).toEqual([
      [1_140, "KFZ_A"],
      [760, null],
    ]);
    const steuer = (await stapel()).filter((b) => b.account === "1576" || b.contraAccount === "1576");
    expect(steuer.map((b) => [b.amount, b.costCenter1, b.costCenter2])).toEqual([[1_900, "", ""]]);
  }, 30_000);

  it("§ 13b ohne Vorsteuerabzug mit zwei KOST1: die Umsatzsteuer trägt sie im Journal, im Stapel nicht", async () => {
    await reset("SKR03");
    const id = await beleg({ reverseCharge: "eu", supplierUstId: "ATU12345678", vorsteuerAbzug: false });
    const zeilen = await journal("document", id);
    expect(zeilen.filter((l) => l.account === "1787").map((l) => [l.credit, l.kost1, l.kost2])).toEqual([
      [1_140, "KFZ_A", null],
      [760, "KFZ_B", null],
    ]);

    const steuer = (await stapel()).filter((b) => b.account === "1787" || b.contraAccount === "1787");
    expect(steuer.map((b) => [b.amount, b.costCenter1, b.costCenter2])).toEqual([[1_900, "", ""]]);
  }, 30_000);

  it("§ 13b mit Vorsteuerabzug: Umsatzsteuer und Vorsteuer tragen KOST1 je Position im Journal, im Stapel keine", async () => {
    await reset("SKR03");
    const id = await beleg({ reverseCharge: "eu", supplierUstId: "ATU12345678" });
    const zeilen = await journal("document", id);
    expect(zeilen.filter((l) => l.account === "1787" || l.account === "1577").map((l) => [l.account, l.debit || l.credit, l.kost1])).toEqual([
      ["1577", 1_140, "KFZ_A"],
      ["1577", 760, "KFZ_B"],
      ["1787", 1_140, "KFZ_A"],
      ["1787", 760, "KFZ_B"],
    ]);
    const steuer = (await stapel()).filter((b) => ["1787", "1577"].some((konto) => b.account === konto || b.contraAccount === konto));
    // Umsatzsteuer und Vorsteuer aus § 13b gleichen sich in einem Buchungssatz aus
    expect(steuer.map((b) => [b.amount, b.costCenter1, b.costCenter2])).toEqual([[1_900, "", ""]]);
  }, 30_000);

  it.each([
    ["SKR03", "8400", "1776"],
    ["SKR04", "4400", "3806"],
  ] as const)(
    "%s: Direktbuchung mit Erlös KOST1 A: die Umsatzsteuer trägt sie im Journal, im Stapel nicht, die Gebühr mit KOST1 B bleibt",
    async (kr, erloes, ust) => {
      await reset(kr);
      const a = await kostenstelle("kost1", "PROJEKT_A");
      const b = await kostenstelle("kost1", "PROJEKT_B");
      await bank.importStatement(actor, dkbCsv([["15.10.26", "Erika Beispiel", "Nettoauszahlung", "118,00"]]), null);
      const [umsatz] = await sql<{ id: string }[]>`select id from bank_transactions where amount = ${118_00}`;
      await bank.allocateSplit(actor, {
        transactionId: umsatz!.id,
        parts: [
          { kind: "kategorie", amount: 119_00, kategorie: { kategorie: "erloese", steuersatz: 1900 }, kost1Id: a },
          { kind: "gebuehren", amount: -100, kost1Id: b },
        ],
      });
      const zeilen = await journal("allocation");
      expect(zeilen.filter((l) => l.account === ust)).toEqual([{ account: ust, debit: 0, credit: 1_900, kost1: "PROJEKT_A", kost2: null }]);

      const buchungen = await stapel();
      expect(buchungen.filter((x) => x.account === ust || x.contraAccount === ust).map((x) => [x.costCenter1, x.costCenter2])).toEqual([["", ""]]);
      expect(buchungen.filter((x) => x.account === erloes || x.contraAccount === erloes).map((x) => x.costCenter1)).toEqual(["PROJEKT_A"]);
      expect(buchungen.filter((x) => x.costCenter1 === "PROJEKT_B")).toHaveLength(1);
    },
    30_000,
  );
});
