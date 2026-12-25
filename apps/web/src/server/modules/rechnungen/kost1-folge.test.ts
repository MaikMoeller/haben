import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import type { DraftInput } from "./draft-schema.ts";

/*
 * #484: Folgebuchungen auf Rechnungen mit KOST1 bei Ist. Nach der vollen Zahlung steht „Umsatzsteuer nicht
 * fällig“ je KOST1 auf 0 (Beschreibung des Pull Requests, docs/buchhaltung.md, Kostenstellen), auch auf Wegen, auf denen
 * die Erlöse nicht an der Buchung der bezahlten Rechnung selbst stehen oder sich durch eine Korrektur verschoben haben.
 */
describe.skipIf(!testDatabaseUrl)("Folgebuchungen mit KOST1 bei Ist (Postgres, #484)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let contactId: string;
  const actor = "kost1-folge";

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
    bank = await import("../bank/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate seals, audit_log, company, invoice_settlements, invoices, invoice_number_counters, contacts, journal_entries, cash_entries, cost_centers cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, bundesland, iban, kontenrahmen, versteuerung)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '0941 1', '198/113/10010',
      'BY', 'DE89370400440532013000', 'SKR03', 'ist')`;
    const contacts = await import("../stammdaten/index.ts");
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

  /** Saldo (Soll minus Haben) je Konto und KOST1 */
  async function saldoJeKost1(konten: readonly string[]) {
    const rows = await sql<{ account: string; kost1: string | null; saldo: number }[]>`
      select l.account, l.kost1, sum(l.debit - l.credit)::int as saldo from journal_lines l where l.account in ${sql([...konten])}
       group by l.account, l.kost1 having sum(l.debit - l.credit) <> 0 order by l.account, l.kost1`;
    return rows.map((r) => `${r.account}|${r.kost1}|${r.saldo}`);
  }

  async function kostenstellen() {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const a = await createCostCenter(actor, { dimension: "kost1", code: "KOST_A", name: "A" });
    const b = await createCostCenter(actor, { dimension: "kost1", code: "KOST_B", name: "B" });
    return { a, b };
  }

  it.each(["SKR03", "SKR04"] as const)("%s: verlangt eine Sphäre erst beim Festschreiben und nur bei eingeschaltetem Schalter (#3325)", async (kr) => {
    await sql`update company set rechtsform = 'gmbh', sphaeren = true, kontenrahmen = ${kr}`;
    const { a } = await kostenstellen();
    const draft = await invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-10-05",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Leistung", quantity: 1000, unit: "Psch.", unitPrice: 25_000, taxRate: 1900, kost1Id: a }],
    } as DraftInput);
    const buchen = () => invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    await expect(buchen()).rejects.toThrow(/Position 1.*KOST_A.*Sphäre/);
    expect(await sql`select id from journal_entries`).toEqual([]);
    await sql`update company set sphaeren = false`;
    await buchen();
  });

  const unf = ACCOUNTS.SKR03.ustNichtFaellig[1900];

  it("Ersatz einer stornierten Rechnung mit A/B, voll bezahlt: „Umsatzsteuer nicht fällig“ je KOST1 auf 0", async () => {
    const { a, b } = await kostenstellen();
    const input = (issueDate: string, extra: Partial<DraftInput> = {}): DraftInput =>
      ({
        contactId,
        issueDate,
        serviceFrom: null,
        serviceTo: null,
        paymentTermDays: 14,
        format: "zugferd",
        note: "",
        lines: [
          { description: "Leistung A", quantity: 1000, unit: "Psch.", unitPrice: 60_000, taxRate: 1900, kost1Id: a },
          { description: "Leistung B", quantity: 1000, unit: "Psch.", unitPrice: 40_000, taxRate: 1900, kost1Id: b },
        ],
        ...extra,
      }) as DraftInput;
    const source = await invoices.finalizeInvoice(actor, (await invoices.createDraft(actor, input("2026-10-05"))).id, kleinunternehmerStand);
    await invoices.cancelInvoice(actor, source.id, "2026-10-15");
    const ersatz = await invoices.finalizeInvoice(
      actor,
      (await invoices.createDraft(actor, input("2026-10-20", { replacesInvoiceId: source.id }))).id,
      kleinunternehmerStand,
    );
    await bank.createCashInvoiceEntry(actor, { invoiceId: ersatz.id, date: "2026-11-02", amount: 119_000 }, "2026-11-02");
    // Die Summe stimmt in jedem Fall; je KOST1 muss das Konto ebenfalls leer sein
    expect((await saldoJeKost1([unf])).reduce((s, z) => s + Number(z.split("|")[2]), 0)).toBe(0);
    expect(await saldoJeKost1([unf])).toEqual([]);
  });

  it("Verkauf aus dem Anlagevermögen mit A/B, voll bezahlt: „Umsatzsteuer nicht fällig“ je KOST1 auf 0 (Gegenprobe)", async () => {
    const { a, b } = await kostenstellen();
    const draft = await invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-10-05",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      taxDetails: { exemption: null, ancillary: null, foreignPlace: null, assetDisposal: true },
      lines: [
        { description: "Transporter", quantity: 1000, unit: "Psch.", unitPrice: 30_000, taxRate: 1900, kost1Id: a },
        { description: "Regalsystem", quantity: 1000, unit: "Psch.", unitPrice: 10_000, taxRate: 1900, kost1Id: b },
      ],
    } as DraftInput);
    const rechnung = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    await bank.createCashInvoiceEntry(actor, { invoiceId: rechnung.id, date: "2026-10-20", amount: 47_600 }, "2026-10-20");
    expect(await saldoJeKost1([unf])).toEqual([]);
    // Die Erlöse stehen auf dem Verkaufskonto, nicht auf einem Erlöskonto
    const [verkauf] = await sql<{ anzahl: number }[]>`select count(*)::int as anzahl from journal_lines where account = '8820'`;
    expect(verkauf?.anzahl).toBeGreaterThan(0);
  });

  it("Korrektur nur auf B, mit der Rechnung verrechnet, Rest bezahlt: „Umsatzsteuer nicht fällig“ je KOST1 auf 0", async () => {
    const { a, b } = await kostenstellen();
    const entwurf = (issueDate: string, lines: DraftInput["lines"], art?: { kind: "korrektur"; correctsId: string }) =>
      invoices.createDraft(
        actor,
        { contactId, issueDate, serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "", lines } as DraftInput,
        ...(art ? [art] : []),
      );
    const rechnung = await invoices.finalizeInvoice(
      actor,
      (
        await entwurf("2026-10-05", [
          { description: "Leistung A", quantity: 1000, unit: "Psch.", unitPrice: 60_000, taxRate: 1900, kost1Id: a },
          { description: "Leistung B", quantity: 1000, unit: "Psch.", unitPrice: 40_000, taxRate: 1900, kost1Id: b },
        ] as DraftInput["lines"])
      ).id,
      kleinunternehmerStand,
    );
    // Nachlass von 200,00 € netto nur auf Leistung B: 38,00 € weniger Umsatzsteuer, alles bei B
    const korrektur = await invoices.finalizeInvoice(
      actor,
      (
        await entwurf(
          "2026-10-10",
          [{ description: "Nachlass Leistung B", quantity: 1000, unit: "Psch.", unitPrice: -20_000, taxRate: 1900, kost1Id: b }] as DraftInput["lines"],
          { kind: "korrektur", correctsId: rechnung.id },
        )
      ).id,
      kleinunternehmerStand,
    );
    const { settleInvoices } = await import("./verrechnung.ts");
    await settleInvoices(actor, { invoiceId: rechnung.id, counterInvoiceId: korrektur.id, amount: 23_800, date: "2026-10-12", note: "Nachlass Leistung B" });
    await bank.createCashInvoiceEntry(actor, { invoiceId: rechnung.id, date: "2026-11-02", amount: 95_200 }, "2026-11-02");
    // Fällig sind 152,00 €: 114,00 € aus A (600 €) und 38,00 € aus B (400 € − 200 €)
    expect((await saldoJeKost1([unf])).reduce((s, z) => s + Number(z.split("|")[2]), 0)).toBe(0);
    expect(await saldoJeKost1([unf])).toEqual([]);
  });

  /** Rechnung über 1.000,00 € (A) und 100,00 € (B) zu 19 %, die verrechnete Korrektur stellt B auf 7 % um: offen sind 1.297,00 € */
  async function aufSiebenProzent() {
    const { a, b } = await kostenstellen();
    const festgeschrieben = async (issueDate: string, zeilen: { netto: number; satz: 1900 | 700; kost1Id: string }[], correctsId?: string) => {
      const lines = zeilen.map((z) => ({ description: "Leistung", quantity: 1000, unit: "Psch.", unitPrice: z.netto, taxRate: z.satz, kost1Id: z.kost1Id }));
      const input = { contactId, issueDate, serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "", lines } as DraftInput;
      const draft = await invoices.createDraft(actor, input, correctsId ? { kind: "korrektur", correctsId } : {});
      return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    };
    const rechnung = await festgeschrieben("2026-10-05", [
      { netto: 100_000, satz: 1900, kost1Id: a },
      { netto: 10_000, satz: 1900, kost1Id: b },
    ]);
    const korrektur = await festgeschrieben(
      "2026-10-10",
      [
        { netto: -10_000, satz: 1900, kost1Id: b },
        { netto: 10_000, satz: 700, kost1Id: b },
      ],
      rechnung.id,
    );
    const { ids } = await invoices.settleInvoices(actor, {
      invoiceId: rechnung.id,
      counterInvoiceId: korrektur.id,
      amount: 1_200,
      date: "2026-10-12",
      note: "Steuersatz berichtigt",
    });
    return { rechnung, verrechnung: ids[0]! };
  }

  it("Korrektur stellt B auf 7 % um, verrechnet, Rest bezahlt: beide „Umsatzsteuer nicht fällig“ je KOST1 auf 0 (#3862)", async () => {
    const { rechnung } = await aufSiebenProzent();
    await bank.createCashInvoiceEntry(actor, { invoiceId: rechnung.id, date: "2026-11-02", amount: 129_700 }, "2026-11-02");
    const { ust, ustNichtFaellig } = ACCOUNTS.SKR03;
    expect(await saldoJeKost1([ustNichtFaellig[1900], ustNichtFaellig[700]])).toEqual([]);
    // Fällig sind 190,00 € aus A und 7,00 € aus B
    expect(await saldoJeKost1([ust[1900], ust[700]])).toEqual([`${ust[700]}|KOST_B|-700`, `${ust[1900]}|KOST_A|-19000`]);
  });

  /** Einnahmen der EÜR 2026 je Kostenstelle, nur Beträge ungleich 0 */
  async function ertragJeKost1() {
    const { kostenstellenBericht } = await import("../auswertungen/index.ts");
    const { gruppen } = await kostenstellenBericht({ von: "2026-01-01", bis: "2026-12-31", seite: 1, modus: "euer" });
    return gruppen.filter((g) => g.ertrag !== 0).map((g) => `${g.kost1}|${g.ertrag}`);
  }

  it("Danach storniert und erstattet: Umsatzsteuer, „nicht fällig“ und EÜR stehen auch je KOST1 auf 0 (#3862)", async () => {
    const { rechnung, verrechnung } = await aufSiebenProzent();
    await bank.createCashInvoiceEntry(actor, { invoiceId: rechnung.id, date: "2026-11-02", amount: 64_850 }, "2026-11-02");
    // Die Hälfte des Rests brutto: 500,00 € und 95,00 € aus A, 50,00 € und 3,50 € aus B
    expect(await ertragJeKost1()).toEqual(["KOST_A|59500", "KOST_B|5350"]);
    await invoices.reverseInvoiceSettlement(actor, verrechnung, "2026-11-05");
    const storno = await invoices.cancelInvoice(actor, rechnung.id, "2026-11-05");
    const [konto] = await sql<
      { id: string }[]
    >`insert into bank_accounts (name, iban, purpose) values ('Konto', 'DE89370400440532013000', 'geschaeft') returning id`;
    const [auszug] = await sql<{ id: string }[]>`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'erstattung.csv', ${"a".repeat(64)}, 'swan', 1, 0) returning id`;
    const [umsatz] = await sql<{ id: string }[]>`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, dedup_hash)
      values (${konto!.id}, ${auszug!.id}, '2026-11-10', -64850, 'Nordwerk Software GmbH', 'erstattung') returning id`;
    await bank.allocate(actor, { kind: "invoice", transactionId: umsatz!.id, invoiceId: storno.id, amount: -64_850 });
    const { ust, ustNichtFaellig } = ACCOUNTS.SKR03;
    expect(await saldoJeKost1([ust[1900], ust[700]])).toEqual([]);
    expect(await saldoJeKost1([ustNichtFaellig[1900], ustNichtFaellig[700]])).toEqual([]);
    expect(await ertragJeKost1()).toEqual([]);
  });
});
