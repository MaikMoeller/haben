import { buildEInvoice } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Storno und Korrektur aus dem Fremdsystem zu einer bezahlten, übernommenen Rechnung bei Soll (#3108, #853): Wie beim eigenen
 * Festschreiben hält Haben die Minderung der Umsatzsteuer bis zur Rückzahlung (§ 17 Abs. 1 UStG, Abschn. 17.1 Abs. 2 UStAE),
 * mit der Umbuchung „Umsatzsteuer bis zur Rückzahlung“, und gibt sie mit der Rückzahlung im Bankabgleich genau einmal frei.
 * Beispiel aus dem Issue (erfunden): SHOP-1042 über 119,00 €, bezahlt; Teilretoure SHOP-G-0077 über −59,50 €.
 */
describe.skipIf(!testDatabaseUrl)("Storno und Korrektur aus dem Fremdsystem nach Zahlung, Soll (Postgres, #3108)", () => {
  let foreign: typeof import("./fremdrechnung.ts");
  let korrektur: typeof import("./fremdkorrektur-uebernommen.ts");
  let storno: typeof import("./fremdstorno.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let bank: typeof import("../bank/index.ts");
  let reports: typeof import("../auswertungen/index.ts");
  let sql: postgres.Sql;
  const actor = "test:fremdkorrektur-rueckgewaehr";
  let rechnungPdf: Uint8Array;
  let stornoPdf: Uint8Array;
  let gutschriftPdf: Uint8Array;
  const bezug = { number: "SHOP-1042", issueDate: "2026-10-02" };
  const artikel = (description: string) => ({ description, quantity: 1000, unit: "Psch." as const, unitPrice: 5_000, taxRate: 1900 as const });

  beforeAll(async () => {
    sql = await setupTestDb();
    foreign = await import("./fremdrechnung.ts");
    korrektur = await import("./fremdkorrektur-uebernommen.ts");
    storno = await import("./fremdstorno.ts");
    contacts = await import("../stammdaten/contacts.ts");
    vat = await import("../umsatzsteuer/index.ts");
    bank = await import("../bank/index.ts");
    reports = await import("../auswertungen/index.ts");
    const lines = [artikel("Artikel A"), artikel("Artikel B")];
    rechnungPdf = (await buildEInvoice(sampleDocument({ number: "SHOP-1042", lines }))).pdf;
    stornoPdf = (await buildEInvoice({ ...sampleDocument({ kind: "storno", number: "SHOP-S-0001", lines }), issueDate: "2026-10-09", corrects: bezug })).pdf;
    gutschriftPdf = (
      await buildEInvoice({
        ...sampleDocument({ kind: "korrektur", number: "SHOP-G-0077", lines: [artikel("Artikel B")] }),
        issueDate: "2026-10-09",
        dueDate: "2026-10-09",
        corrects: bezug,
      })
    ).pdf;
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  const datei = (bytes: Uint8Array, filename: string) => ({ bytes, filename, mimeType: "application/pdf" });

  async function firma(kontenrahmen: "SKR03" | "SKR04") {
    await leeren(sql)`truncate seals, audit_log, write_offs, allocations, cash_entries, bank_transactions, bank_imports, bank_accounts,
      journal_lines, journal_entries, invoice_settlements, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto)
      values (1, 'Erika Mustermann', 'Lindenstraße 12', '10969', 'Berlin', 'rechnung@mustermann.example', '+49 30 1234567', '13/345/67890',
              'DE123456789', 'BE', 'DE89370400440532013000', 'soll', ${kontenrahmen}, 14, '[]'::jsonb)`;
    const { id } = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Musterkunde GmbH",
      strasse: "Marktplatz 3",
      plz: "93047",
      ort: "Regensburg",
      land: "DE",
      email: "",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const [konto] = await sql`insert into bank_accounts (name, iban, purpose) values ('Geschäftskonto', 'DE89370400440532013000', 'geschaeft') returning id`;
    const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'konto.csv', ${"a".repeat(64)}, 'swan', 2, 0) returning id`;
    /** Zahlungseingang oder Rückzahlung am Bankkonto, zugeordnet im Bankabgleich */
    const buchen = async (invoiceId: string, datum: string, betrag: number) => {
      const [zeile] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, dedup_hash)
        values (${konto!.id}, ${imp!.id}, ${datum}, ${betrag}, 'Musterkunde GmbH', ${`${datum}-${betrag}`}) returning id`;
      await bank.allocate(actor, { kind: "invoice", transactionId: zeile!.id as string, invoiceId, amount: betrag });
    };
    const proposal = await foreign.foreignInvoiceProposal(datei(rechnungPdf, "SHOP-1042.pdf"));
    const rechnung = await foreign.adoptForeignInvoiceFile(actor, { ...proposal, contactId: id }, datei(rechnungPdf, "SHOP-1042.pdf"), kleinunternehmerStand);
    return { rechnungId: rechnung.id, buchen };
  }

  /** Voranmeldung, Journal und Nebenbuch stimmen überein, die Integritätsprüfung findet nichts */
  async function stimmig(month: number) {
    expect((await reports.vatAbgleich({ year: 2026, month })).zeilen.filter((row) => row.journal !== row.quelle)).toEqual([]);
    expect((await reports.checkIntegrity("2027-01-01")).abgleich.abweichungen).toEqual([]);
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  }

  const gehalten = async () =>
    (await sql`select count(*)::int as n from journal_entries where description like 'Umsatzsteuer bis zur Rückzahlung%'`)[0]!.n as number;

  it.each(["SKR03", "SKR04"] as const)(
    "%s: Korrektur hält die Minderung bis zur Rückzahlung und gibt sie dann einmal frei",
    async (kontenrahmen) => {
      const { rechnungId, buchen } = await firma(kontenrahmen);
      await buchen(rechnungId, "2026-10-05", 11_900);

      const vorschlag = await foreign.foreignInvoiceProposal(datei(gutschriftPdf, "SHOP-G-0077.pdf"));
      const { id } = await korrektur.adoptForeignCorrectionFile(
        actor,
        { invoiceId: vorschlag.korrigiert!.invoiceId, number: vorschlag.number, issueDate: vorschlag.issueDate },
        datei(gutschriftPdf, "SHOP-G-0077.pdf"),
      );
      // Bezahlt: die Minderung wartet auf die Rückzahlung, in der Voranmeldung und im Journal
      expect(await vat.computeVatFigures({ year: 2026, month: 10 })).toMatchObject({ kz81: 0, tax81: 0 });
      expect(await gehalten()).toBe(1);
      await stimmig(10);

      await buchen(id, "2026-11-03", -5_950);
      expect(await vat.computeVatFigures({ year: 2026, month: 11 })).toMatchObject({ kz81: -5_000, tax81: -950 });
      expect(await gehalten()).toBe(2);
      await stimmig(11);
    },
    60_000,
  );

  it("SKR04: Storno einer bezahlten Rechnung ebenso", async () => {
    const { rechnungId, buchen } = await firma("SKR04");
    await buchen(rechnungId, "2026-10-05", 11_900);

    const vorschlag = await foreign.foreignInvoiceProposal(datei(stornoPdf, "SHOP-S-0001.pdf"));
    const { id } = await storno.adoptForeignCancellationFile(
      actor,
      { invoiceId: vorschlag.cancels!.invoiceId, number: vorschlag.number, issueDate: vorschlag.issueDate },
      datei(stornoPdf, "SHOP-S-0001.pdf"),
    );
    expect(await vat.computeVatFigures({ year: 2026, month: 10 })).toMatchObject({ kz81: 0, tax81: 0 });
    await stimmig(10);

    await buchen(id, "2026-11-03", -11_900);
    expect(await vat.computeVatFigures({ year: 2026, month: 11 })).toMatchObject({ kz81: -10_000, tax81: -1_900 });
    await stimmig(11);
  }, 60_000);
});
