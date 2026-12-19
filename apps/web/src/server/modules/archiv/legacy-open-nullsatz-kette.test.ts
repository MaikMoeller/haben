import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Zahlungen und Ausbuchungen zu 0 % folgen der Korrekturkette (zeilenZurRechnung, ausDerVorgaengerBuchhaltung, #3407):
 * Storno, Korrektur und Storno der Korrektur (Tiefe 2) einer übernommenen Rechnung bleiben ohne Kennzahl, samt Herleitung
 * der Quellen; Rechnungen ohne Bezug zur Vorgänger-Buchhaltung buchen weiter in Kz 87, ebenso Anzahlungen zu 0 %.
 */

function dkbCsv(rows: string[][]) {
  const header = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  return new TextEncoder().encode(`${header + columns + rows.map((r) => r.map((c) => `"${c}"`).join(";")).join("\n")}\n`);
}

const PDF = new TextEncoder().encode("%PDF-1.4\n% RE-0 aus Lexoffice\n%%EOF\n");

const zeile = (datum: string, betrag: string, zweck: string) =>
  betrag.startsWith("-")
    ? [datum, datum, "Gebucht", "Testfirma", "Nordwerk Software GmbH", zweck, "Ausgang", "DE02100100100006820101", betrag, "", "", ""]
    : [datum, datum, "Gebucht", "Nordwerk Software GmbH", "Testfirma", zweck, "Eingang", "DE02100100100006820101", betrag, "", "", ""];

describe.skipIf(!testDatabaseUrl)("Korrekturkette und Anzahlung zu 0 % (Postgres, #3407)", { timeout: 90_000 }, () => {
  let legacy: typeof import("./legacy-open.ts");
  let bank: typeof import("../bank/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let figures: typeof import("../umsatzsteuer/vat-figures.ts");
  let storage: typeof import("../../storage.ts");
  let sql: postgres.Sql;
  const actor = "nullsatz-kette";

  beforeAll(async () => {
    sql = await setupTestDb();
    legacy = await import("./legacy-open.ts");
    bank = await import("../bank/index.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    figures = await import("../umsatzsteuer/vat-figures.ts");
    storage = await import("../../storage.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate cash_entries, write_offs, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, invoice_lines,
      invoices, invoice_number_counters, lexoffice_voucher_files, lexoffice_vouchers, lexoffice_imports, contact_versions, contacts, company, seals,
      audit_log, audit_chain cascade`;
    await sql`insert into lexoffice_imports (status, progress) values ('fertig', ${JSON.stringify({ phase: "fertig" })}::jsonb)`;
  });

  async function firma(kontenrahmen: string, versteuerung: string) {
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen})`;
  }

  /** Offene Rechnung aus Lexoffice über 4.000 € zu 0 %, übernommen */
  async function uebernommen(kontenrahmen: string, versteuerung: string) {
    await firma(kontenrahmen, versteuerung);
    const [kontakt] =
      await sql`insert into contacts (name, strasse, plz, ort) values ('Nordwerk Software GmbH', 'Hafenstraße 5', '20457', 'Hamburg') returning id`;
    const [row] = await sql`insert into lexoffice_vouchers (source, lexoffice_id, import_id, type, direction, number, date, due_date, status,
        contact_id, contact_name, net, tax, gross, taxes, categories, payment, raw)
      values ('lexoffice', ${crypto.randomUUID()}, (select id from lexoffice_imports limit 1), 'invoice', 'einnahme', 'RE-0', '2026-09-20',
        '2026-09-20', 'open', ${kontakt!.id}, 'Nordwerk Software GmbH', 400_000, 0, 400_000, ${JSON.stringify([{ rate: 0, net: 400_000, tax: 0 }])}::jsonb, '[]'::jsonb,
        ${JSON.stringify({ status: "openRevenue", openAmount: 400_000, paidDate: null, items: [] })}::jsonb,
        ${JSON.stringify({ address: { name: "Nordwerk Software GmbH" } })}::jsonb)
      returning id`;
    const sha = await storage.storeFile(PDF);
    await sql`insert into lexoffice_voucher_files (voucher_id, role, filename, mime_type, sha256, size)
      values (${row!.id}, 'pdf', 'RE-0.pdf', 'application/pdf', ${sha}, ${PDF.byteLength})`;
    return (await legacy.takeOverLegacyItem(actor, row!.id)).id;
  }

  /** In Haben geschriebene Rechnung zu 0 % über 4.000 € (Photovoltaik), ohne Bezug zur Vorgänger-Buchhaltung */
  async function inHaben(kontenrahmen: string, versteuerung: string) {
    await firma(kontenrahmen, versteuerung);
    const contact = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Nordwerk Software GmbH",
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
      lines: [{ description: "Photovoltaikanlage samt Speicher", quantity: 1000, unit: "Psch.", unitPrice: 400_000, taxRate: 0 }],
    });
    return (await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).id;
  }

  /** Teilkorrektur in Haben: alle Positionen zum Anteil `anteil` des Preises */
  async function korrektur(invoiceId: string, datum: string, anteil: number) {
    const draft = await invoices.createCorrection(actor, invoiceId, datum);
    const detail = await invoices.getInvoice(draft.id);
    if (!detail) throw new Error("Korrektur fehlt");
    const { invoice, lines } = detail;
    await invoices.updateDraft(actor, draft.id, {
      contactId: invoice.contactId,
      issueDate: invoice.issueDate,
      serviceFrom: invoice.serviceFrom,
      serviceTo: invoice.serviceTo,
      paymentTermDays: 0,
      format: invoice.format,
      note: "",
      taxTreatment: invoice.taxTreatment,
      exemptionReason: invoice.exemptionReason,
      priceMode: invoice.priceMode,
      lines: lines.map((l) => ({
        description: l.description,
        quantity: l.quantity,
        unit: l.unit,
        unitPrice: Math.round(l.unitPrice * anteil),
        taxRate: l.taxRate,
      })),
    } as never);
    return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  /** Quellen, die die Seite unter Kz 87 zeigt (wie -zeitraum-zeilen.ts): regulär 0 % ohne die Markierung ohneKennzahl */
  const unterKz87 = (f: Awaited<ReturnType<typeof figures.computeVatFigures>>) =>
    f.revenue.filter((r) => r.treatment === "regulaer" && r.rate === 0 && !r.ohneKennzahl).map((r) => r.base);

  it.each(["SKR03", "SKR04"])("Ist (%s): die Erstattung auf das Storno steht nicht unter Kz 87, wenn Kz 87 sie nicht enthält", async (kontenrahmen) => {
    const id = await uebernommen(kontenrahmen, "ist");
    await bank.importStatement(
      actor,
      { bytes: dkbCsv([zeile("05.10.26", "4.000,00", "RE-0"), zeile("12.11.26", "-4.000,00", "Erstattung RE-0")]), filename: "a.csv" },
      null,
    );
    const [zahlung] = await sql`select id from bank_transactions where amount > 0`;
    const [rueck] = await sql`select id from bank_transactions where amount < 0`;
    await bank.allocate(actor, { kind: "invoice", transactionId: zahlung!.id, invoiceId: id, amount: 400_000 });
    const storno = await invoices.cancelInvoice(actor, id, "2026-11-10");
    await bank.allocate(actor, { kind: "invoice", transactionId: rueck!.id, invoiceId: storno.id, amount: -400_000 });
    const november = await figures.computeVatFigures({ year: 2026, month: 11 });
    expect(november).toMatchObject({ kz87: 0, steuerfrei: -400_000 });
    expect(unterKz87(november)).toEqual([]);
  });

  it.each(["SKR03", "SKR04"])("Ist (%s): Erstattung auf die Korrektur und auf das Storno der Korrektur (Tiefe 2) ohne Kz 87", async (kontenrahmen) => {
    const id = await uebernommen(kontenrahmen, "ist");
    await bank.importStatement(
      actor,
      {
        bytes: dkbCsv([
          zeile("05.10.26", "4.000,00", "RE-0"),
          zeile("12.11.26", "-1.000,00", "Erstattung Korrektur RE-0"),
          zeile("07.12.26", "-4.000,00", "Erstattung Storno RE-0"),
          zeile("08.12.26", "1.000,00", "Storno der Korrektur RE-0"),
        ]),
        filename: "a.csv",
      },
      null,
    );
    const tx = async (betrag: number) => (await sql`select id from bank_transactions where amount = ${betrag}`)[0]!.id as string;
    await bank.allocate(actor, { kind: "invoice", transactionId: await tx(400_000), invoiceId: id, amount: 400_000 });
    // Korrektur −1.000 € (createCorrection beginnt mit den negierten Positionen)
    const k = await korrektur(id, "2026-11-10", 0.25);
    await bank.allocate(actor, { kind: "invoice", transactionId: await tx(-100_000), invoiceId: k.id, amount: -100_000 });
    expect(await figures.computeVatFigures({ year: 2026, month: 11 })).toMatchObject({ kz87: 0, steuerfrei: -100_000 });
    // Storno der Rechnung samt Storno der Korrektur; dieses korrigiert die Korrektur, nicht die übernommene Rechnung
    const storno = await invoices.cancelInvoice(actor, id, "2026-12-03");
    const [stornoK] = await sql`select id from invoices where corrects_id = ${k.id} and kind = 'storno'`;
    await bank.allocate(actor, { kind: "invoice", transactionId: await tx(-400_000), invoiceId: storno.id, amount: -400_000 });
    await bank.allocate(actor, { kind: "invoice", transactionId: await tx(100_000), invoiceId: stornoK!.id, amount: 100_000 });
    const dezember = await figures.computeVatFigures({ year: 2026, month: 12 });
    expect(dezember).toMatchObject({ kz87: 0, steuerfrei: -300_000 });
    expect(unterKz87(dezember)).toEqual([]);
  });

  it.each(["SKR03", "SKR04"])("Ist (%s): ohne Bezug zur Vorgänger-Buchhaltung bleiben Zahlung und Erstattung auf das Storno in Kz 87", async (kontenrahmen) => {
    const id = await inHaben(kontenrahmen, "ist");
    await bank.importStatement(
      actor,
      { bytes: dkbCsv([zeile("05.10.26", "4.000,00", "RE"), zeile("12.11.26", "-4.000,00", "Erstattung")]), filename: "a.csv" },
      null,
    );
    const [zahlung] = await sql`select id from bank_transactions where amount > 0`;
    const [rueck] = await sql`select id from bank_transactions where amount < 0`;
    await bank.allocate(actor, { kind: "invoice", transactionId: zahlung!.id, invoiceId: id, amount: 400_000 });
    expect(await figures.computeVatFigures({ year: 2026, month: 10 })).toMatchObject({ kz87: 400_000, steuerfrei: 0 });
    const storno = await invoices.cancelInvoice(actor, id, "2026-11-10");
    await bank.allocate(actor, { kind: "invoice", transactionId: rueck!.id, invoiceId: storno.id, amount: -400_000 });
    const november = await figures.computeVatFigures({ year: 2026, month: 11 });
    expect(november).toMatchObject({ kz87: -400_000, steuerfrei: 0 });
    expect(unterKz87(november)).toEqual([-400_000]);
  });

  it.each(["SKR03", "SKR04"])(
    "Soll (%s): ohne Bezug zur Vorgänger-Buchhaltung mindert der Forderungsausfall nach einer Korrektur Kz 87 und zählt in Kz 50",
    async (kontenrahmen) => {
      const id = await inHaben(kontenrahmen, "soll");
      // Korrektur −1.000 € (createCorrection beginnt mit den negierten Positionen), Ausfall des Rests 3.000 €
      await korrektur(id, "2026-10-02", 0.25);
      await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-10-05" });
      const oktober = await figures.computeVatFigures({ year: 2026, month: 10 });
      expect(oktober).toMatchObject({ kz87: -400_000, kz50: 300_000, steuerfrei: 0 });
    },
  );

  it.each(["SKR03", "SKR04"])(
    "Soll (%s): Forderungsausfall auf eine übernommene Rechnung nach einer Korrektur in Haben ohne Kz 87 und Kz 50",
    async (kontenrahmen) => {
      const id = await uebernommen(kontenrahmen, "soll");
      await korrektur(id, "2026-10-02", 0.25);
      await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-10-05" });
      const oktober = await figures.computeVatFigures({ year: 2026, month: 10 });
      expect(oktober).toMatchObject({ kz87: 0, kz50: 0, steuerfrei: -400_000 });
      expect(unterKz87(oktober)).toEqual([]);
      expect(oktober.revenue.filter((r) => r.writeOffKind === "forderungsausfall" && !r.ohneKennzahl)).toEqual([]);
    },
  );

  it.each(["SKR03", "SKR04"])("Soll (%s): Ausbuchung des Guthabens aus einer Korrektur zur übernommenen Rechnung ohne Kz 87", async (kontenrahmen) => {
    const id = await uebernommen(kontenrahmen, "soll");
    const k = await korrektur(id, "2026-10-02", 0.25);
    await bank.writeOff(actor, { kind: "skonto", invoiceId: k.id, date: "2026-10-05" });
    const codes = await sql`select distinct l.tax_code from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_type = 'ausbuchung' and e.source_id in (select id from write_offs where invoice_id = ${k.id}) and l.tax_code is not null`;
    expect(codes.map((r) => r.tax_code)).toEqual(["frei"]);
    expect(await figures.computeVatFigures({ year: 2026, month: 10 })).toMatchObject({ kz87: 0, kz50: 0 });
  });

  /*
   * Anleitung zur UStVA 2026, Zeile 15 (Kz 87): „Umsätze und erhaltenen Anzahlungen zum ermäßigten Steuersatz von 0 %“. Die
   * Anzahlung zählt im Monat der Vereinnahmung (§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG), die Schlussrechnung bei Soll nur mit
   * dem Rest im Monat der Leistung, bei Ist mit der Zahlung des Rests.
   */
  for (const kontenrahmen of ["SKR03", "SKR04"] as const)
    for (const versteuerung of ["soll", "ist"] as const)
      it(`${versteuerung} (${kontenrahmen}): Anzahlung zu 0 % in Kz 87 im Monat der Zahlung, die Schlussrechnung mit dem Rest`, async () => {
        await firma(kontenrahmen, versteuerung);
        const [kontakt] =
          await sql`insert into contacts (name, strasse, plz, ort) values ('Familie Sonnenschein', 'Hafenstraße 5', '20457', 'Hamburg') returning id`;
        const anforderung = await invoices.createDraft(actor, {
          contactId: kontakt!.id,
          issueDate: "2026-10-01",
          serviceFrom: null,
          serviceTo: null,
          paymentTermDays: 14,
          format: "zugferd",
          note: "",
          variant: "abschlag",
          advanceType: "anzahlung",
          lines: [{ description: "Anzahlung Photovoltaikanlage", quantity: 1000, unit: "Psch.", unitPrice: 300_000, taxRate: 0 }],
        } as never);
        const anzahlung = await invoices.finalizeInvoice(actor, anforderung.id, kleinunternehmerStand);
        await bank.createCashInvoiceEntry(actor, { invoiceId: anzahlung.id, date: "2026-10-12", amount: 300_000 }, "2026-12-18");
        const schlussEntwurf = await invoices.createDraft(actor, {
          contactId: kontakt!.id,
          issueDate: "2026-11-10",
          serviceFrom: "2026-11-10",
          serviceTo: null,
          paymentTermDays: 14,
          format: "zugferd",
          note: "",
          variant: "schluss",
          deducts: [anzahlung.id],
          lines: [{ description: "Photovoltaikanlage samt Speicher", quantity: 1000, unit: "Psch.", unitPrice: 1_000_000, taxRate: 0 }],
        } as never);
        const schluss = await invoices.finalizeInvoice(actor, schlussEntwurf.id, kleinunternehmerStand);
        await bank.createCashInvoiceEntry(actor, { invoiceId: schluss.id, date: "2026-12-04", amount: 700_000 }, "2026-12-18");
        const kz87 = async (month: number) => (await figures.computeVatFigures({ year: 2026, month })).kz87;
        expect({ 10: await kz87(10), 11: await kz87(11), 12: await kz87(12) }).toEqual(
          versteuerung === "soll" ? { 10: 300_000, 11: 700_000, 12: 0 } : { 10: 300_000, 11: 0, 12: 700_000 },
        );
      });
});
