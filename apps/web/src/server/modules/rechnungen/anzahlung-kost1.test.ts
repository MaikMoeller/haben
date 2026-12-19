import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** #622: Die Anforderung einer Anzahlung ist bei Soll noch kein ausgeführter Umsatz (§ 13 Abs. 1 Nr. 1 a UStG). */
describe.skipIf(!testDatabaseUrl)("Anzahlung und Schlussrechnung mit KOST1 (Postgres, #484)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let reports: typeof import("../auswertungen/index.ts");
  let contacts: typeof import("../stammdaten/index.ts");
  let contactId: string;
  const actor = "kost1-anzahlung";

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
    bank = await import("../bank/index.ts");
    vat = await import("../umsatzsteuer/index.ts");
    reports = await import("../auswertungen/index.ts");
    contacts = await import("../stammdaten/index.ts");
  });
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    // Jede Probe beginnt mit einem leeren Bestand samt dessen Siegeln und Kette. Sonst blieben nach CASCADE die
    // Siegel gelöschter Fixture-Belege zurück und die Integritätsprüfung meldete zu Recht fehlende Datensätze.
    await leeren(
      sql,
    )`truncate seals, audit_log, company, invoices, invoice_number_counters, contacts, journal_entries, bank_accounts, cash_entries, cost_centers cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, bundesland, iban, kontenrahmen, versteuerung)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '0941 1', '198/113/10010',
      'BY', 'DE89370400440532013000', 'SKR03', 'soll')`;
    contactId = (
      await contacts.createContact(actor, {
        kundennummer: "",
        name: "Nordwerk Software GmbH",
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "rechnung@nordwerk.example",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;
  });

  async function _advance(rate: 1900 | 700 = 1900) {
    const input = {
      contactId,
      issueDate: "2026-12-01",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd" as const,
      note: "",
      variant: "abschlag" as const,
      advanceType: "anzahlung" as const,
      lines: [{ description: "Anzahlung vor Leistung", quantity: 1000, unit: "Psch." as const, unitPrice: 30_000, taxRate: rate }],
    };
    return invoices.finalizeInvoice(actor, (await invoices.createDraft(actor, input)).id, kleinunternehmerStand);
  }

  async function tax(year: number, month: number, base: number, amount: number, rate: 1900 | 700 = 1900) {
    expect(await vat.computeVatFigures({ year, month })).toMatchObject(rate === 1900 ? { kz81: base, tax81: amount } : { kz86: base, tax86: amount });
    expect((await reports.vatAbgleich({ year, month })).zeilen.filter((z) => z.journal !== z.quelle)).toEqual([]);
  }

  /** Saldo (Soll minus Haben) je Konto und KOST1 */
  async function saldoJeKost1(konten: readonly string[]) {
    const rows = await sql<{ account: string; kost1: string | null; saldo: number }[]>`
      select l.account, l.kost1, sum(l.debit - l.credit)::int as saldo from journal_lines l where l.account in ${sql([...konten])}
       group by l.account, l.kost1 having sum(l.debit - l.credit) <> 0 order by l.account, l.kost1`;
    return rows.map((r) => `${r.account}|${r.kost1}|${r.saldo}`);
  }

  it("Soll: unbezahlter Abschlag, Schlussrechnung 60/40 auf A/B; alles bezahlt, „USt nicht fällig“ je KOST1 auf 0", async () => {
    const kostenstellen = await import("../kostenstellen/index.ts");
    const a = await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "KOST_A", name: "A" });
    const b = await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "KOST_B", name: "B" });
    const abschlag = await invoices.finalizeInvoice(
      actor,
      (
        await invoices.createDraft(actor, {
          contactId,
          issueDate: "2026-12-01",
          serviceFrom: null,
          serviceTo: null,
          paymentTermDays: 14,
          format: "zugferd",
          note: "",
          variant: "abschlag",
          advanceType: "anzahlung",
          lines: [{ description: "Anzahlung vor Leistung", quantity: 1000, unit: "Psch.", unitPrice: 30_000, taxRate: 1900 }],
        } as never)
      ).id,
      kleinunternehmerStand,
    );
    const schluss = await invoices.finalizeInvoice(
      actor,
      (
        await invoices.createDraft(actor, {
          contactId,
          issueDate: "2027-01-20",
          serviceFrom: "2027-01-20",
          serviceTo: null,
          paymentTermDays: 14,
          format: "zugferd",
          note: "",
          variant: "schluss",
          deducts: [abschlag.id],
          lines: [
            { description: "Leistung A", quantity: 1000, unit: "Psch.", unitPrice: 60_000, taxRate: 1900, kost1Id: a },
            { description: "Leistung B", quantity: 1000, unit: "Psch.", unitPrice: 40_000, taxRate: 1900, kost1Id: b },
          ],
        } as never)
      ).id,
      kleinunternehmerStand,
    );
    await bank.createCashInvoiceEntry(actor, { invoiceId: abschlag.id, date: "2027-02-12", amount: 35_700 }, "2027-02-12");
    await bank.createCashInvoiceEntry(actor, { invoiceId: schluss.id, date: "2027-02-13", amount: schluss.gross }, "2027-02-13");
    await tax(2027, 1, 100_000, 19_000);
    const a3 = ACCOUNTS.SKR03;
    expect(await saldoJeKost1([a3.ustNichtFaellig[1900]])).toEqual([]);
  });
});
