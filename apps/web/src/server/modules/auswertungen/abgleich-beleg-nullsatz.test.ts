import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/*
 * Abgleich „Rechnung gegen Buchung“ (abgleich-beleg.ts) für eine Rechnung regulär zu 0 % (#3407). Ihr Netto steht auf
 * 8290/4290 mit dem Schlüssel USt0; ohne USt0 in ERLOES_SCHLUESSEL fiele jede solche Rechnung als abweichendes Netto auf.
 */
describe.skipIf(!testDatabaseUrl)("Abgleich Rechnung gegen Buchung zu 0 % (Postgres, #3407)", () => {
  let abgleich: typeof import("./abgleich.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  const actor = "abgleich-nullsatz";

  beforeAll(async () => {
    sql = await setupTestDb();
    abgleich = await import("./abgleich.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)("%s/%s: Photovoltaik zu 0 % ohne Abweichung zwischen Rechnung und Buchung", async (kontenrahmen, versteuerung) => {
    await leeren(sql)`truncate vat_returns, write_offs, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines,
      journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen})`;
    const contact = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Familie Sonnenschein",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "a@b.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const draft = await invoices.createDraft(actor, {
      contactId: contact.id,
      issueDate: "2026-09-20",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Photovoltaikanlage samt Speicher", quantity: 1000, unit: "Psch.", unitPrice: 1_450_099, taxRate: 0 }],
    });
    await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    // Gebucht ist wirklich etwas: das Netto auf „Erlöse 0 % USt“
    const [netto] = await sql`select sum(credit - debit)::bigint as betrag from journal_lines where tax_code = 'USt0'`;
    expect(Number(netto!.betrag)).toBe(1_450_099);

    const jahr = await abgleich.abgleichJahr(2026, "2026-11-15");
    expect(abgleich.abweichungen(jahr.zeilen.filter((z) => z.bereich === "beleg"))).toEqual([]);
  });
});
