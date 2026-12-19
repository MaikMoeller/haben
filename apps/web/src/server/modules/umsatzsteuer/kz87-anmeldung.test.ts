import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Kz 87 in der berichtigten Anmeldung und beim Prüfen gesendeter Anmeldungen (#3407). Kz 87 trägt keine Steuer: Eine
 * Änderung nach dem Senden fällt nur über Kz 87 selbst auf, nicht über Kz 83.
 */
describe.skipIf(!testDatabaseUrl)("Kz 87 in der Anmeldung (Postgres, #3407)", () => {
  let vat: typeof import("./index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  const actor = "kz87-anmeldung";
  const september = { year: 2026, month: 9 };

  beforeAll(async () => {
    sql = await setupTestDb();
    vat = await import("./index.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04") {
    await leeren(sql)`truncate vat_return_submissions, vat_return_filings, vat_returns, write_offs, allocations, bank_transactions, bank_imports,
      bank_accounts, journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts,
      company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'soll', ${kontenrahmen})`;
  }

  /** Photovoltaikanlage regulär zu 0 % (§ 12 Abs. 3 UStG), Rechnung im September 2026 */
  async function pvRechnung(netto: number, issueDate: string) {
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
      issueDate,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Photovoltaikanlage samt Speicher", quantity: 1000, unit: "Psch.", unitPrice: netto, taxRate: 0 }],
    });
    return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  /** Gesendete Anmeldung für September mit einer Rechnung zu 0 % über 4.000 € */
  async function gesendet(kontenrahmen: "SKR03" | "SKR04") {
    await firma(kontenrahmen);
    await pvRechnung(400_000, "2026-09-20");
    const entwurf = await vat.saveDraft(actor, september, { mode: "berechnet" });
    await sql`update vat_returns set status = 'sent', sent_at = now() where id = ${entwurf.id}`;
  }

  for (const kontenrahmen of ["SKR03", "SKR04"] as const) {
    // Gegenprobe: ohne "kz87" in FELDER (gesendet-pruefen.ts) rot
    it(`Soll (${kontenrahmen}): ein nach dem Senden gebuchter Umsatz zu 0 % fällt beim Prüfen gesendeter Anmeldungen auf`, async () => {
      await gesendet(kontenrahmen);
      expect(await vat.gesendeteAbweichungen([2026])).toEqual([]);
      // Nach dem Senden: eine weitere Rechnung zu 0 % im September; Kz 83 bleibt gleich
      await pvRechnung(200_000, "2026-09-25");
      expect(await vat.gesendeteAbweichungen([2026])).toEqual([{ period: september, feld: "Kz 87", gesendet: 400_000, journal: 600_000 }]);
    });

    // Gegenprobe: ohne „kz87: latest.kz87“ in createCorrection (vat.ts) rot
    it(`Soll (${kontenrahmen}): die berichtigte Anmeldung beginnt mit der gesendeten Kz 87`, async () => {
      await gesendet(kontenrahmen);
      expect(await vat.createCorrection(actor, september)).toMatchObject({ berichtigt: true, kz87: 400_000 });
    });
  }
});
