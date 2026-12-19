import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * EÜR ab dem Stichjahr aus dem Journal (#542, docs/adr/journal-als-quelle.md, Entscheidung 3): euerForYear rechnet aus dem
 * Journal (euer-quelle.ts), die Nebenbücher sind die Gegenprobe im Abgleich. Gleiche Zeilen, gleicher Gewinn, gleiche Monate.
 */
describe.skipIf(!testDatabaseUrl)("EÜR aus dem Journal: nur im Einzelunternehmen (Postgres)", () => {
  let reports: typeof import("./reports.ts");
  let manual: typeof import("../buchhaltung/manual.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    reports = await import("./reports.ts");
    manual = await import("../buchhaltung/manual.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  /** GmbH mit Soll-Versteuerung */
  async function reset(kontenrahmen: "SKR03" | "SKR04") {
    await leeren(sql)`truncate asset_depreciations, assets, pauschalen, allocations, bank_transactions, bank_imports, bank_accounts,
      cash_entries, write_offs, year_closings, loans, journal_lines, journal_entries, document_splits, document_amounts, documents, invoice_lines, invoices, invoice_number_counters,
      contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, kleinunternehmer, rechtsform)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'soll', ${kontenrahmen}, false, 'gmbh')`;
  }

  for (const [kr, konto, rueckstellung] of [
    ["SKR03", "4955", "0970"],
    ["SKR04", "6830", "3070"],
  ] as const) {
    it(`GmbH: Rückstellung im Jahresabschluss (manuelle Buchung) ist keine Ausgabe nach Zahlung (${kr})`, async () => {
      await reset(kr);
      await manual.createManualEntry(
        actor,
        {
          date: "2026-12-31",
          description: "Rückstellung Abschlusskosten",
          lines: [
            { account: konto, debit: 150_000, credit: 0 },
            { account: rueckstellung, debit: 0, credit: 150_000 },
          ],
        },
        "2027-01-15",
      );
      const euer = await reports.euerForYear(2026);
      expect(euer.ausgaben.map((l) => l.key)).not.toContain("ausgabe:buchfuehrung");
      expect(euer.gewinn).toBe(0);
      expect(euer.monthly.ausgaben[11]).toBe(0);
    }, 60_000);
  }
});
