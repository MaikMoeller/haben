import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * EÜR nach dem Wechsel zum Kleinunternehmer (#2938): Leistungstag einer übernommenen Rechnung ohne eingefrorenen `serviceDate`. Die Übernahme offener
 * Posten aus dem Altprogramm (archiv/legacy-open-uebernahme.ts, createTakenOverInvoice ohne serviceDate) trägt den
 * Leistungszeitraum nur in serviceFrom/serviceTo. Anleitung zur Anlage EÜR 2026, Zeile 12, letzter Absatz: Vor dem Übergang zur
 * Kleinunternehmerregelung ausgeführte Umsätze gehören unabhängig von der Vereinnahmung in die Zeilen 15 bis 17, ohne
 * Umsatzsteuer also in Zeile 16, nicht in Zeile 12 und nicht in Zeile 13.
 */
describe.skipIf(!testDatabaseUrl)("EÜR: übernommener offener Posten, Leistung vor dem Wechsel (Postgres, #2938)", { timeout: 60_000 }, () => {
  let sql: postgres.Sql;
  let company: typeof import("../stammdaten/company.ts");
  let guard: typeof import("./settings-guard.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let legacy: typeof import("../archiv/legacy-open.ts");
  let bank: typeof import("../bank/index.ts");
  let storage: typeof import("../../storage.ts");
  let reports: typeof import("./reports.ts");
  let annual: typeof import("../jahreserklaerung/annual.ts");
  let vorWechsel: typeof import("./regel-vor-wechsel.ts");
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  const year = Number(today.slice(0, 4));
  const actor = "test:euer-uebernahme-vor-wechsel";
  const PDF = new TextEncoder().encode("%PDF-1.4\n% RE-UE-1 aus dem Altprogramm\n%%EOF\n");

  beforeAll(async () => {
    sql = await setupTestDb();
    company = await import("../stammdaten/company.ts");
    guard = await import("./settings-guard.ts");
    contacts = await import("../stammdaten/contacts.ts");
    legacy = await import("../archiv/legacy-open.ts");
    bank = await import("../bank/index.ts");
    storage = await import("../../storage.ts");
    reports = await import("./reports.ts");
    annual = await import("../jahreserklaerung/annual.ts");
    vorWechsel = await import("./regel-vor-wechsel.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate write_offs, allocations, cash_entries, bank_transactions, bank_imports, bank_accounts, journal_lines,
      journal_entries, document_amounts, documents, invoice_lines, invoices, invoice_number_counters, lexoffice_voucher_files,
      lexoffice_vouchers, lexoffice_imports, contact_versions, contacts, vat_return_submissions, vat_returns, einrichtung, company,
      seals, audit_log, audit_chain cascade`;
    await sql`insert into lexoffice_imports (status, progress) values ('fertig', ${JSON.stringify({ phase: "fertig" })}::jsonb)`;
  });

  /** Regelbesteuert gespeichert, dann heute zum Kleinunternehmer gewechselt: Er gilt ab dem 1. Januar dieses Jahres */
  async function kleinunternehmerAbJanuar(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll", land: "DE" | "US") {
    const input = company.companySchema.parse({
      ...(await company.loadCompany()),
      name: "Musterbetrieb Test",
      strasse: "Musterstraße 1",
      plz: "93047",
      ort: "Regensburg",
      email: "rechnung@example.com",
      steuernummer: "198/113/10010",
      bundesland: "BY",
      iban: "DE89370400440532013000",
      ustId: "DE123456789",
      kleinunternehmer: false,
      kontenrahmen,
      versteuerung,
    });
    await guard.saveCompany(actor, input, today);
    await guard.saveCompany(actor, { ...input, kleinunternehmer: true }, today);
    const { id } = await contacts.createContact(actor, {
      kundennummer: "",
      name: land === "DE" ? "Musterkunde GmbH" : "Example Inc.",
      strasse: "Beispielweg 2",
      plz: land === "DE" ? "93047" : "10001",
      ort: land === "DE" ? "Regensburg" : "New York",
      land,
      email: "kunde@example.com",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    return id;
  }

  /** Offene Ausgangsrechnung über 1.000 € ohne Umsatzsteuer im Altprogramm, mit PDF; in Haben als offener Posten übernommen */
  async function uebernommen(
    quelle: { source: "lexoffice" } | { source: "import"; taxType: string },
    contactId: string,
    datum: string,
    leistung: { von: string; bis: string },
  ) {
    const raw = { address: { name: "" }, ...(quelle.source === "import" ? { sourceName: "Beispiel-App", taxType: quelle.taxType } : {}) };
    const [row] = await sql`insert into lexoffice_vouchers (source, lexoffice_id, import_id, type, direction, number, date, due_date, service_from,
        service_to, status, contact_id, contact_name, net, tax, gross, taxes, categories, payment, raw)
      values (${quelle.source}, ${crypto.randomUUID()}, (select id from lexoffice_imports limit 1), 'invoice', 'einnahme', 'RE-UE-1', ${datum},
        ${datum}, ${leistung.von}, ${leistung.bis}, 'open', ${contactId}, 'Kunde', 100000, 0, 100000,
        ${JSON.stringify([{ rate: 0, net: 100000, tax: 0 }])}::jsonb, '[]'::jsonb,
        ${JSON.stringify({ status: "openRevenue", openAmount: 100000, paidDate: null, items: [] })}::jsonb, ${JSON.stringify(raw)}::jsonb)
      returning id`;
    if (quelle.source === "import") {
      await sql`insert into external_imports (source, external_id, kind, payload_hash, voucher_id, payload)
        values ('Beispiel-App', ${row!.id}, 'invoice', ${"0".repeat(64)}, ${row!.id}, '{}'::jsonb)`;
    }
    const sha = await storage.storeFile(PDF);
    await sql`insert into lexoffice_voucher_files (voucher_id, role, filename, mime_type, sha256, size)
      values (${row!.id}, 'pdf', 'RE-UE-1.pdf', 'application/pdf', ${sha}, ${PDF.byteLength})`;
    const { id } = await legacy.takeOverLegacyItem(actor, row!.id);
    const [invoice] = await sql`select status, tax_treatment, issue_date::text, service_from::text, service_to::text, service_date::text
      from invoices where id = ${id}`;
    return { id, invoice };
  }

  /** Eingang über die Bank heute, der Rechnung zugeordnet */
  async function bezahlt(invoiceId: string) {
    const datum = `${today.slice(8)}.${today.slice(5, 7)}.${today.slice(2, 4)}`;
    const csv =
      `"Girokonto";"DE89370400440532013000"\n\n` +
      `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n` +
      `"${datum}";"${datum}";"Gebucht";"Kunde";"Musterbetrieb Test";"RE-UE-1";"Eingang";"DE02120300000000202051";"1000,00";"";"";""\n`;
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(csv), filename: `${today}.csv` }, null);
    const [transaction] = await sql`select id from bank_transactions where purpose = 'RE-UE-1'`;
    await bank.allocate(actor, { kind: "invoice", transactionId: transaction!.id, invoiceId, amount: 1_000_00 });
  }

  const zeilen = async (jahr: number) => {
    const euer = await reports.euerForYear(jahr);
    const zeile = (key: string) => euer.einnahmen.find((z) => z.key === key)?.amount ?? 0;
    const zeile13 = (await annual.euerYear(jahr)).figures.kleinunternehmerAbzuege ?? 0;
    return { zeile12: zeile("einnahmenKleinunternehmer"), zeile13, zeile16: zeile("einnahmenSteuerfrei") };
  };

  // Rechnung am 1. Januar des Jahres als Kleinunternehmer (nie nach heute) über eine Leistung im Dezember davor (regelbesteuert), am Stichtag der
  // Übernahme offen, in Haben bezahlt. Der Leistungszeitraum steht an der übernommenen Rechnung, einen eingefrorenen Tag hat sie nicht.
  it.each([
    ["SKR03", "ist", { source: "lexoffice" }, "DE", "regulaer"],
    ["SKR04", "soll", { source: "import", taxType: "thirdPartyCountryService" }, "US", "drittland"],
  ] as const)(
    "%s, %s: übernommener offener Posten vom 1. Januar über eine Leistung im Dezember vor dem Wechsel, als Kleinunternehmer bezahlt: Zeile 16, nicht 12 und nicht 13",
    async (kontenrahmen, versteuerung, quelle, land, behandlung) => {
      const kunde = await kleinunternehmerAbJanuar(kontenrahmen, versteuerung, land);
      const { id, invoice } = await uebernommen(quelle, kunde, `${year}-01-01`, { von: `${year - 1}-12-01`, bis: `${year - 1}-12-31` });
      expect(invoice).toEqual({
        status: "final",
        tax_treatment: behandlung,
        issue_date: `${year}-01-01`,
        service_from: `${year - 1}-12-01`,
        service_to: `${year - 1}-12-31`,
        service_date: null,
      });
      await bezahlt(id);
      expect({ vorWechsel: await vorWechsel.rechnungenVorWechsel([id], year), ...(await zeilen(year)) }).toEqual({
        vorWechsel: new Set([id]),
        zeile12: 0,
        zeile13: 0,
        zeile16: 1_000_00,
      });
    },
  );
});
