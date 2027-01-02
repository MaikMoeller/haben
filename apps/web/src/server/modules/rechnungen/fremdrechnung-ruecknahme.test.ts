import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Übernahme aus dem Fremdsystem zurücknehmen und dieselbe Datei beim richtigen Kunden neu übernehmen (#3969) */
describe.skipIf(!testDatabaseUrl)("Übernahme zurücknehmen (Postgres)", () => {
  let invoices: typeof import("./index.ts");
  let ruecknahme: typeof import("./fremdrechnung-ruecknahme.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const pdf = new TextEncoder().encode("%PDF-1.7\n% Original aus Excel\n");

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
    ruecknahme = await import("./fremdrechnung-ruecknahme.ts");
    contacts = await import("../stammdaten/contacts.ts");
    bank = await import("../bank/index.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });

  async function company(kontenrahmen = "SKR03", versteuerung = "ist") {
    await leeren(sql)`truncate invoice_withdrawals, seals, write_offs, allocations, cash_entries, bank_transactions, bank_imports, bank_accounts, journal_lines,
      journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, 14, '[]'::jsonb)`;
  }
  const customer = async (name: string) =>
    (
      await contacts.createContact(actor, {
        kundennummer: "",
        name,
        strasse: "Marktplatz 3",
        plz: "93047",
        ort: "Regensburg",
        land: "DE",
        email: "",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;
  const adopt = (contactId: string, over: Record<string, unknown> = {}) =>
    invoices.adoptForeignInvoice(
      actor,
      { number: "EX-17", issueDate: "2026-09-25", dueDate: "2026-10-09", contactId, taxes: [{ rate: 1900, net: 10_000, tax: 1_900 }], ...over },
      pdf,
      kleinunternehmerStand,
    );
  const salden = async () => [
    ...(await sql`select account, sum(debit - credit)::int as saldo from journal_lines group by 1 having sum(debit - credit) <> 0 order by 1`),
  ];

  for (const kontenrahmen of ["SKR03", "SKR04"]) {
    for (const versteuerung of ["ist", "soll"]) {
      it(`${kontenrahmen}, ${versteuerung}: bucht am selben Tag zurück und gibt die Nummer frei, mehrmals`, async () => {
        await company(kontenrahmen, versteuerung);
        const falsch = await customer("Falsch GmbH");
        const richtig = await customer("Richtig GmbH");
        // Leistung erst im Folgemonat: dazu gehören Umbuchung und Abgrenzung
        const a = await adopt(falsch, { serviceFrom: "2026-10-05", serviceTo: "2026-10-05" });
        await ruecknahme.withdrawForeignInvoice(actor, a.id, "falscher Kunde");
        expect(await salden()).toEqual([]);
        expect(
          (
            await sql`select count(*)::int as n from journal_entries where reverses_id is not null and date not in (select date from journal_entries where reverses_id is null)`
          )[0]!.n,
        ).toBe(0);
        const b = await adopt(falsch);
        await ruecknahme.withdrawForeignInvoice(actor, b.id);
        const alt = (await invoices.getInvoice(a.id))!.invoice;
        expect(await ruecknahme.neuUebernommen(alt)).toBeNull();
        const c = await adopt(richtig);
        expect(await ruecknahme.neuUebernommen(alt)).toEqual({ id: c.id, number: "EX-17" });
        expect(await sql`select number, external_sequence as z, id from invoices order by external_sequence`).toEqual([
          { number: "EX-17", z: 0, id: a.id },
          { number: "EX-17", z: 1, id: b.id },
          { number: "EX-17", z: 2, id: c.id },
        ]);
        expect((await sql`select * from haben_integrity_problems()`).length).toBe(0);
      });
    }
  }

  it("lehnt die vergebene Nummer weiter ab: ohne Rücknahme und nach einem Storno, auch an Haben vorbei", async () => {
    await company();
    const k = await customer("Kunde");
    const { id } = await adopt(k);
    await expect(adopt(k)).rejects.toThrow("gibt es in Haben schon");
    await invoices.cancelInvoice(actor, id, "2026-10-06");
    await expect(adopt(k)).rejects.toThrow("gibt es in Haben schon");
    await expect(ruecknahme.withdrawForeignInvoice(actor, id)).rejects.toThrow("schon ein Storno");
    await expect(sql`insert into invoice_withdrawals (invoice_id) values (${id})`).rejects.toThrow("Storno");
    await expect(sql`insert into invoices (number, external_source, external_id, external_sequence, kind, issue_date, due_date, payment_term_days)
      values ('EX-17', 'fremdsystem', 'EX-17', 1, 'rechnung', '2026-10-01', '2026-10-01', 0)`).rejects.toThrow("ist vergeben");
  });

  it("zurückgenommen gilt sie nirgends mehr als offen und lässt sich weder kassieren, ausbuchen noch stornieren", async () => {
    await company();
    const { id } = await adopt(await customer("Kunde"));
    await ruecknahme.withdrawForeignInvoice(actor, id);
    await expect(ruecknahme.withdrawForeignInvoice(actor, id)).rejects.toThrow("bereits zurückgenommen");
    expect(await bank.openItems()).toEqual([]);
    await expect(invoices.cancelInvoice(actor, id, "2026-10-06")).rejects.toThrow();
    await expect(bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-10-06" } as never)).rejects.toThrow();
  });
});
