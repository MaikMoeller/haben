import { buildEInvoice } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Rundungsbetrag der E-Rechnung (BT-114, #4610): Ein Shop rechnet in Bruttopreisen, 36,78 € netto und 6,99 € Steuer
 * ergeben 43,77 €, zu zahlen sind 43,78 €. Haben bucht 43,78 €, den Cent auf dem Erlöskonto, die Steuer wie auf dem Beleg.
 */
const artikel = (unitPrice: number) => ({ description: "Artikel", quantity: 1000, unit: "Psch." as const, unitPrice, taxRate: 1900 as const });
const bezug = { number: "SHOP-117", issueDate: "2026-10-02" };
const ZEILEN = [artikel(3_175), artikel(503)];

/** Die XML mit Rundungsbetrag, wie das Shopsystem sie schreibt; Haben selbst schreibt keinen */
const mitRundung = (xml: string, betrag: string) =>
  xml.replace("<ram:GrandTotalAmount>", `<ram:RoundingAmount>${betrag}</ram:RoundingAmount><ram:GrandTotalAmount>`);
const datei = (xml: string) => ({ bytes: new TextEncoder().encode(xml), filename: "rechnung.xml", mimeType: "application/xml" });

describe.skipIf(!testDatabaseUrl)("Rundungsbetrag beim Übernehmen (Postgres)", () => {
  let foreign: typeof import("./fremdrechnung.ts");
  let storno: typeof import("./fremdstorno.ts");
  let korrektur: typeof import("./fremdkorrektur-uebernommen.ts");
  let invoices: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    foreign = await import("./fremdrechnung.ts");
    storno = await import("./fremdstorno.ts");
    korrektur = await import("./fremdkorrektur-uebernommen.ts");
    invoices = await import("./index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    bank = await import("../bank/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate write_offs, allocations, cash_entries, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      invoice_settlements, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto)
      values (1, 'Erika Mustermann', 'Lindenstraße 12', '10969', 'Berlin', 'rechnung@mustermann.example', '+49 30 1234567', '13/345/67890',
              'DE123456789', 'BE', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, 14, '[]'::jsonb)`;
    const kunde = { name: "Musterkunde GmbH", strasse: "Marktplatz 3", plz: "93047", ort: "Regensburg", land: "DE" };
    const leer = { kundennummer: "", email: "", ustId: "", iban: "", leitwegId: "", defaultFormat: null };
    return (await contacts.createContact(actor, { ...kunde, ...leer })).id;
  }

  const rechnung = async (betrag = "0.01") => datei(mitRundung((await buildEInvoice(sampleDocument({ number: bezug.number, lines: ZEILEN }))).xml, betrag));
  /** Storno oder Korrektur mit Bezug (BT-25); sampleDocument dreht die Vorzeichen, der Leser dreht sie bei Gutschriften zurück */
  const minderung = async (kind: "storno" | "korrektur", number: string, lines: typeof ZEILEN, betrag: string | null) => {
    const { xml } = await buildEInvoice({ ...sampleDocument({ kind, number, lines }), corrects: bezug });
    return datei(betrag ? mitRundung(xml, betrag) : xml);
  };

  async function uebernehmen(contactId: string, file: ReturnType<typeof datei>) {
    const proposal = await foreign.foreignInvoiceProposal(file);
    return foreign.adoptForeignInvoiceFile(actor, { ...proposal, contactId }, file, kleinunternehmerStand);
  }

  async function stornieren(file: ReturnType<typeof datei>) {
    const proposal = await foreign.foreignInvoiceProposal(file);
    expect(proposal.cancels).toMatchObject({ problem: null });
    return storno.adoptForeignCancellationFile(actor, { invoiceId: proposal.cancels!.invoiceId, number: proposal.number, issueDate: proposal.issueDate }, file);
  }

  const salden = async () =>
    Object.fromEntries(
      (await sql`select account, sum(debit - credit)::int as saldo from journal_lines group by account having sum(debit - credit) <> 0 order by 1`).map((r) => [
        r.account,
        r.saldo,
      ]),
    );
  /** Ein Zahlungseingang auf einem Testkonto */
  async function eingang(amount: number) {
    const [konto] = await sql`insert into bank_accounts (name, iban, purpose) values ('Geschäftskonto', 'DE89370400440532013000', 'geschaeft') returning id`;
    const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'eingang.csv', ${"e".repeat(64)}, 'swan', 1, 0) returning id`;
    const [tx] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, dedup_hash)
      values (${konto!.id}, ${imp!.id}, '2026-10-16', ${amount}, 'Musterkunde GmbH', 'rundung') returning id`;
    return tx!.id as string;
  }

  const steuer = (id: string) => sql`select base::int, tax::int from invoice_taxes where invoice_id = ${id}`;

  it.each([
    ["SKR03", "soll", { "1400": 4378, "8400": -3679, "1776": -699 }],
    ["SKR04", "soll", { "1200": 4378, "4400": -3679, "3806": -699 }],
    ["SKR03", "ist", { "1400": 4378, "8400": -3679, "1766": -699 }],
    ["SKR04", "ist", { "1200": 4378, "4400": -3679, "3816": -699 }],
  ] as const)(
    "%s, %s: 43,78 € offen und gebucht, Storno mit Rundungsbetrag hebt alles auf",
    async (kontenrahmen, versteuerung, erwartet) => {
      const contactId = await firma(kontenrahmen, versteuerung);
      const file = await rechnung();
      expect((await foreign.foreignInvoiceProposal(file)).rounding).toBe(1);
      const { id } = await uebernehmen(contactId, file);

      expect(await steuer(id)).toEqual([{ base: 3679, tax: 699 }]);
      expect((await invoices.listInvoices("2026-12-01", id))[0]).toMatchObject({ open: 4378 });
      expect(await salden()).toEqual(erwartet);

      await stornieren(await minderung("storno", "SHOP-118", ZEILEN, "0.01"));
      expect(await salden()).toEqual({});
    },
    60_000,
  );

  it.each([
    ["SKR03", "ist", "1400"],
    ["SKR04", "soll", "1200"],
  ] as const)(
    "%s, %s: der Zahlungseingang über 43,78 € gleicht die Rechnung ohne Rest aus",
    async (kontenrahmen, versteuerung, forderung) => {
      const contactId = await firma(kontenrahmen, versteuerung);
      const { id } = await uebernehmen(contactId, await rechnung());
      await bank.allocate(actor, { kind: "invoice", transactionId: await eingang(4378), invoiceId: id, amount: 4378 });

      expect((await invoices.listInvoices("2026-12-01", id))[0]).toMatchObject({ open: 0 });
      expect(await salden()).not.toHaveProperty(forderung);
    },
    60_000,
  );

  it("Rückfrage beim Übernehmen aller eindeutigen und Buchungsvorschau nennen den Betrag mit Rundung", async () => {
    await firma("SKR03", "soll");
    // Ohne Angaben findet Haben den Kunden über den Käufer der E-Rechnung
    const leer = { kundennummer: "", email: "", ustId: "", iban: "", leitwegId: "", defaultFormat: null };
    const { name, strasse, plz, ort } = sampleDocument({}).buyer!;
    const contactId = (await contacts.createContact(actor, { name, strasse, plz, ort, land: "DE", ...leer })).id;
    const file = await rechnung();
    const { eindeutigeFremdrechnung } = await import("./fremdrechnung-eindeutig-datei.ts");
    expect(await eindeutigeFremdrechnung(file, null)).toMatchObject({ eindeutig: true, brutto: 4378 });

    const { uebernahmeVorschau } = await import("./fremdrechnung-vorschau.ts");
    const proposal = await foreign.foreignInvoiceProposal(file);
    const deps = { umsatzStand: kleinunternehmerStand, startInHaben: async () => "2026-01-01" };
    const vorschau = await uebernahmeVorschau("rechnung", { ...proposal, contactId }, file, deps);
    const zeilen = "buchungen" in vorschau ? vorschau.buchungen.flatMap((b) => b.zeilen) : [];
    expect(zeilen.find((z) => z.account === "1400")).toMatchObject({ debit: 4378 });
    expect(zeilen.find((z) => z.account === "8400")).toMatchObject({ credit: 3679 });
  }, 60_000);

  it("negativer Rundungsbetrag mindert", async () => {
    const contactId = await firma("SKR03", "soll");
    const { id } = await uebernehmen(contactId, await rechnung("-0.01"));
    expect(await steuer(id)).toEqual([{ base: 3677, tax: 699 }]);
    expect((await invoices.listInvoices("2026-12-01", id))[0]).toMatchObject({ open: 4376 });
  }, 60_000);

  it("ab einem Euro lehnt Haben ab", async () => {
    const contactId = await firma("SKR03", "soll");
    await expect(uebernehmen(contactId, await rechnung("1.00"))).rejects.toThrow(/BT-114/);
    expect(await sql`select 1 from invoices`).toHaveLength(0);
  }, 60_000);

  it("vor #4610 ohne den Cent übernommen: das Storno mit Rundungsbetrag passt trotzdem", async () => {
    const contactId = await firma("SKR03", "soll");
    // Ohne Rundungsbetrag in der Datei steht die Rechnung so da wie eine, die vor #4610 übernommen wurde
    const { id } = await uebernehmen(contactId, await rechnung("0.00"));
    expect(await steuer(id)).toEqual([{ base: 3678, tax: 699 }]);
    await stornieren(await minderung("storno", "SHOP-118", ZEILEN, "0.01"));
    expect(await salden()).toEqual({});
  }, 60_000);

  // 699 − USt(3678 − 129) = USt(129) = 25, mit dem Cent im Gesamtstand wären es 24
  it("Teilkorrektur ohne Rundungsbetrag: die Steuer rechnet Haben aus den Beträgen der Rechnungsdatei", async () => {
    const contactId = await firma("SKR03", "soll");
    const { id: rechnungId } = await uebernehmen(contactId, await rechnung());
    const file = await minderung("korrektur", "SHOP-G1", [artikel(129)], null);
    const proposal = await foreign.foreignInvoiceProposal(file);
    expect(proposal.korrigiert).toMatchObject({ vorher: 4378, danach: 4224, problem: null });
    const { id } = await korrektur.adoptForeignCorrectionFile(actor, { invoiceId: rechnungId, number: proposal.number, issueDate: proposal.issueDate }, file);
    expect(await steuer(id)).toEqual([{ base: -129, tax: -25 }]);
    expect(await salden()).toEqual({ "1400": 4224, "8400": -3550, "1776": -674 });
  }, 60_000);

  it("Teilkorrektur mit eigenem Rundungsbetrag", async () => {
    const contactId = await firma("SKR04", "ist");
    const { id: rechnungId } = await uebernehmen(contactId, await rechnung());
    // 5,03 € netto + 0,96 € Steuer + 0,01 € Rundung = 6,00 €
    const file = await minderung("korrektur", "SHOP-G1", [artikel(503)], "0.01");
    const proposal = await foreign.foreignInvoiceProposal(file);
    expect(proposal.korrigiert).toMatchObject({ vorher: 4378, danach: 3778, problem: null });
    const { id } = await korrektur.adoptForeignCorrectionFile(actor, { invoiceId: rechnungId, number: proposal.number, issueDate: proposal.issueDate }, file);
    expect(await steuer(id)).toEqual([{ base: -504, tax: -96 }]);
    expect(await salden()).toEqual({ "1200": 3778, "4400": -3175, "3816": -603 });

    // Gesamtstand ohne beide Cents: 31,74 € netto. 603 − USt(3174 − 3171) = 602, mit dem Cent der ersten Korrektur wären es 603
    const y = await minderung("korrektur", "SHOP-G2", [artikel(504)], "0.01");
    const zweite = await minderung("korrektur", "SHOP-G3", [artikel(3_171)], null);
    await firma("SKR04", "ist").then(async (neu) => {
      const { id: andere } = await uebernehmen(neu, await rechnung());
      const p1 = await foreign.foreignInvoiceProposal(y);
      await korrektur.adoptForeignCorrectionFile(actor, { invoiceId: andere, number: p1.number, issueDate: p1.issueDate }, y);
      const p2 = await foreign.foreignInvoiceProposal(zweite);
      expect(p2.korrigiert).toMatchObject({ problem: null });
      await korrektur.adoptForeignCorrectionFile(actor, { invoiceId: andere, number: p2.number, issueDate: p2.issueDate }, zweite);
    });
    expect(await salden()).toEqual({ "1200": 4, "4400": -3, "3816": -1 });
  }, 60_000);
});
