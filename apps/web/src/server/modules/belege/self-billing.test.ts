import type postgres from "postgres";
import { bevorzugteIban, type KontaktBankverbindung } from "@haben/core";
import { extractFacturXXml } from "@haben/dokumente";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Selbst ausgestellte Gutschrift (#1208): Festschreiben vergibt die Nummer, erzeugt das ZUGFeRD-PDF und bucht den Beleg in
 * einem Schritt. Der Widerspruch des Leistenden wirkt erst im Zeitraum, in dem er erklärt wird (UStAE 14.3 Abs. 4).
 */

const KONTEN = {
  SKR03: { aufwand: "3100", vorsteuer: "1576", verbindlichkeiten: "1600" },
  SKR04: { aufwand: "5900", vorsteuer: "1406", verbindlichkeiten: "3300" },
} as const;

describe.skipIf(!testDatabaseUrl)("Gutschrift ausstellen (Postgres)", () => {
  let selfBilling: typeof import("./self-billing.ts");
  let cancellation: typeof import("./cancellation.ts");
  let vat: typeof import("../umsatzsteuer/vat-figures.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let bank: typeof import("../bank/index.ts");
  let files: typeof import("./belegdatei.ts");
  let payees: typeof import("../bank/document-payees.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const supplier = "11111111-1111-4111-8111-111111111111";
  const today = "2026-10-02";

  beforeAll(async () => {
    sql = await setupTestDb();
    selfBilling = await import("./self-billing.ts");
    cancellation = await import("./cancellation.ts");
    vat = await import("../umsatzsteuer/vat-figures.ts");
    reports = await import("../auswertungen/reports.ts");
    bank = await import("../bank/index.ts");
    files = await import("./belegdatei.ts");
    payees = await import("../bank/document-payees.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function reset(kontenrahmen: "SKR03" | "SKR04" = "SKR03", versteuerung: "ist" | "soll" = "ist") {
    await leeren(sql)`truncate self_billings, document_cancellations, vat_returns, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines,
      journal_entries, document_amounts, documents, year_closings, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, iban)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', ${versteuerung}, ${kontenrahmen},
        'DE89370400440532013000')`;
    await sql`insert into contacts (id, name, strasse, plz, ort, land, email, ust_id, iban, is_customer, is_supplier)
      values (${supplier}, 'Studio Beispiel', 'Musterweg 7', '50667', 'Köln', 'DE', 'studio@example.com', 'DE987654321', 'DE02120300000000202051', false, true)`;
  }

  beforeEach(() => reset());

  type Input = Parameters<typeof selfBilling.createSelfBilling>[2];
  const input = (patch: Partial<Input> = {}): Input => ({
    contactId: supplier,
    supplierTaxNumber: "",
    supplierSmallBusiness: false,
    serviceFrom: "2026-09-01",
    serviceTo: "2026-09-30",
    paymentTermDays: 14,
    category: "fremdleistung",
    priceMode: "netto",
    intro: "",
    note: "",
    lines: [{ description: "Gestaltung September", quantity: 10_000, unit: "Std.", unitPrice: 10_000, taxRate: 1900 }],
    ...patch,
  });
  const create = (patch: Partial<Input> = {}, id: string = crypto.randomUUID(), day = today) => selfBilling.createSelfBilling(actor, id, input(patch), day);

  for (const kontenrahmen of ["SKR03", "SKR04"] as const) {
    for (const versteuerung of ["ist", "soll"] as const) {
      it(`${kontenrahmen}, ${versteuerung}: bucht Aufwand mit Vorsteuer im Monat der Gutschrift, der Betrag ist offen`, async () => {
        await reset(kontenrahmen, versteuerung);
        const konten = KONTEN[kontenrahmen];
        const { documentId, number } = await create();
        expect(number).toBe("GS-2026-001");
        const lines = await sql`select l.account, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
          where e.source_type = 'document' and e.source_id = ${documentId} order by l.account`;
        expect(lines).toEqual(
          [
            { account: konten.aufwand, debit: 100_000, credit: 0 },
            { account: konten.vorsteuer, debit: 19_000, credit: 0 },
            { account: konten.verbindlichkeiten, debit: 0, credit: 119_000 },
          ].sort((a, b) => a.account.localeCompare(b.account)),
        );
        // Vorsteuer mit Leistung und Rechnung (§ 15 Abs. 1 Satz 1 Nr. 1 UStG), bei Ist wie bei Soll
        expect((await vat.computeVatFigures({ year: 2026, month: 10 })).kz66).toBe(19_000);
        expect((await vat.computeVatFigures({ year: 2026, month: 9 })).kz66).toBe(0);
        expect((await reports.openPositions("2026-10-05")).payables).toHaveLength(1);
        expect((await bank.openItems()).filter((item) => item.id === documentId)).toHaveLength(1);
      });
    }
  }

  it("legt den Beleg mit den Angaben der Gutschrift an, die Datei ist die E-Rechnung mit Belegart 389", async () => {
    const { documentId } = await create();
    const [doc] = await sql`select status, locked_at, supplier_name, supplier_ust_id, supplier_contact_id, invoice_number, document_date, due_date,
      service_from, service_to, net, tax, gross, extracted_by from documents where id = ${documentId}`;
    expect(doc).toMatchObject({
      status: "gebucht",
      supplier_name: "Studio Beispiel",
      supplier_ust_id: "DE987654321",
      supplier_contact_id: supplier,
      invoice_number: "GS-2026-001",
      document_date: "2026-10-02",
      due_date: "2026-10-16",
      service_from: "2026-09-01",
      service_to: "2026-09-30",
      net: 100_000,
      tax: 19_000,
      gross: 119_000,
      extracted_by: "zugferd",
    });
    const file = await files.loadDocumentFile(documentId);
    const xml = extractFacturXXml(new Uint8Array(file!.bytes))!;
    expect(xml).toContain("<ram:TypeCode>389</ram:TypeCode>");
    expect(xml).toMatch(/<ram:SellerTradeParty>.*Studio Beispiel.*<\/ram:SellerTradeParty>.*<ram:BuyerTradeParty>.*Testfirma/s);
  });

  it("lässt sich wie jeder Beleg an einen Kunden weiterberechnen, bis zum Storno (#1519)", async () => {
    const recharges = await import("../weiterberechnung/index.ts");
    const [customer] = await sql`insert into contacts (name, is_customer) values ('Nordwerk Software GmbH', true) returning id`;
    const { documentId } = await create();
    expect((await recharges.rechargesOfDocument(documentId)).cost).toBe(100_000);
    const recharge = {
      contactId: customer!.id as string,
      description: "Gestaltung",
      quantity: 1000,
      unit: "Stk.",
      costCents: 100_000,
      unitPriceCents: 120_000,
    };
    await recharges.createRecharge(actor, documentId, recharge);
    await cancellation.cancelDocument(actor, documentId, {}, today);
    expect((await recharges.rechargesOfDocument(documentId)).cost).toBeNull();
  });

  it("vergibt je Jahr fortlaufende Nummern und wiederholt eine Anfrage ohne zweite Gutschrift", async () => {
    const id = crypto.randomUUID();
    const first = await create({}, id);
    expect(await create({}, id)).toEqual(first);
    expect((await create()).number).toBe("GS-2026-002");
    expect((await create({}, undefined, "2027-01-04")).number).toBe("GS-2027-001");
    expect(await sql`select count(*)::int as n from documents`).toEqual([{ n: 3 }]);
  });

  it("lehnt geänderte Angaben zur schon festgeschriebenen Gutschrift ab, statt sie still zu verwerfen", async () => {
    const id = crypto.randomUUID();
    await create({}, id);
    const line = input().lines[0]!;
    const changed: Partial<Input>[] = [
      { lines: [{ ...line, unitPrice: 77_700 }] },
      { category: "software" },
      { supplierTaxNumber: "214/5678/1230" },
      { note: "Neu" },
    ];
    for (const patch of changed) await expect(create(patch, id)).rejects.toThrow(/schon als GS-2026-001 festgeschrieben/);
    expect(await sql`select count(*)::int as n from self_billings`).toEqual([{ n: 1 }]);
  });

  it("findet die Gutschrift einer wiederholten Anfrage auch, wenn dem Kontakt inzwischen etwas fehlt", async () => {
    const id = crypto.randomUUID();
    const patch: Partial<Input> = { priceMode: "brutto", serviceFrom: null, lines: [{ ...input().lines[0]!, discount: { kind: "prozent", value: 1_000 } }] };
    const first = await create(patch, id);
    await sql`update contacts set iban = ''`;
    expect(await create(patch, id, "2026-10-03")).toEqual(first);
  });

  it("erkennt die Wiederholung auch, wenn die Steuer eines kleinen Abzugs auf 0 rundet", async () => {
    const id = crypto.randomUUID();
    const line = input().lines[0]!;
    const patch: Partial<Input> = { lines: [line, { ...line, quantity: 1_000, unitPrice: -2, taxRate: 700 }] };
    const first = await create(patch, id);
    expect(await create(patch, id)).toEqual(first);
  });

  it("vergibt gleichzeitig keine Nummer doppelt", async () => {
    const numbers = (await Promise.all([create(), create(), create()])).map((row) => row.number);
    expect(numbers.sort()).toEqual(["GS-2026-001", "GS-2026-002", "GS-2026-003"]);
  });

  it("bucht mehrere Steuersätze mit der Steuer der Gutschrift", async () => {
    const { documentId } = await create({
      priceMode: "brutto",
      lines: [
        { description: "Entwurf", quantity: 3_000, unit: "Std.", unitPrice: 9_999, taxRate: 1900 },
        { description: "Druckrechte", quantity: 1_000, unit: "Psch.", unitPrice: 5_555, taxRate: 700 },
      ],
    });
    const [row] = await sql`select document from self_billings where document_id = ${documentId}`;
    const amounts = await sql`select tax_rate, net, tax from document_amounts where document_id = ${documentId} order by tax_rate`;
    const taxes = (row!.document as { totals: { taxes: { rate: number; base: number; tax: number }[] } }).totals.taxes;
    expect(amounts).toEqual(taxes.map((t) => ({ tax_rate: t.rate, net: t.base, tax: t.tax })).sort((a, b) => a.tax_rate - b.tax_rate));
    expect(amounts.reduce((sum, a) => sum + a.net + a.tax, 0)).toBe(35_552);
  });

  it("weist für einen Kleinunternehmer keine Steuer aus und bucht keine Vorsteuer (§ 19 UStG, § 14c UStG)", async () => {
    await sql`update contacts set ust_id = ''`;
    const { documentId } = await create({ supplierSmallBusiness: true, supplierTaxNumber: "214/5678/1230", priceMode: "brutto" });
    const [doc] = await sql`select net, tax, gross from documents where id = ${documentId}`;
    expect(doc).toEqual({ net: 100_000, tax: 0, gross: 100_000 });
    expect((await vat.computeVatFigures({ year: 2026, month: 10 })).kz66).toBe(0);
    // Für die nächste Gutschrift an denselben Kontakt
    expect(await selfBilling.lastSupplierTaxData()).toEqual({ [supplier]: { taxNumber: "214/5678/1230", smallBusiness: true } });
  });

  it.each([
    ["Steuernummer und USt-IdNr.", `update contacts set ust_id = ''`, /Steuernummer oder USt-IdNr\. des Lieferanten fehlt/],
    ["Anschrift", `update contacts set strasse = ''`, /Am Kontakt fehlt: vollständige Anschrift/],
    ["E-Mail-Adresse", `update contacts set email = ''`, /Am Kontakt fehlt: E-Mail-Adresse/],
    ["gültige IBAN", `update contacts set iban = 'DE00120300000000202051'`, /Die IBAN am Kontakt ist ungültig/],
    ["IBAN", `update contacts set iban = ''`, /Am Kontakt fehlt: IBAN/],
    ["deutsche USt-IdNr. oder Steuernummer", `update contacts set ust_id = 'ATU12345678'`, /Steuernummer oder USt-IdNr\. des Lieferanten fehlt/],
    ["Unternehmer als Leistenden", `update contacts set kundenart = 'privatperson'`, /nur an Unternehmer/],
    ["Kostenstelle bei eingeschalteten Sphären", `update company set rechtsform = 'gmbh', sphaeren = true`, /Sphären/],
    ["Sitz im Steuerinland", `update contacts set vat_territory = 'buesingen'`, /Sitz in Deutschland/],
    ["Sitz im Inland", `update contacts set land = 'AT', ust_id = 'ATU12345678'`, /Sitz in Deutschland/],
    ["Rolle Lieferant", `update contacts set is_supplier = false, is_customer = true`, /Lieferant/],
    ["eigene Anschrift", `update company set strasse = ''`, /Firmendaten: Anschrift unvollständig/],
  ])("sperrt das Festschreiben ohne %s, ohne Beleg und Nummer", async (_name, change, message) => {
    await sql.unsafe(change);
    await expect(create()).rejects.toThrow(message);
    expect(await sql`select (select count(*) from documents)::int + (select count(*) from self_billings)::int as n`).toEqual([{ n: 0 }]);
  });

  it("nimmt an regulär besteuerten Positionen nur 19 und 7 % und keinen Betrag bis null", async () => {
    const [line] = input().lines;
    await expect(create({ lines: [{ ...line!, taxRate: 0 }] })).rejects.toThrow(/0 %/);
    await expect(create({ lines: [{ ...line!, unitPrice: -100 }] })).rejects.toThrow(/über 0/);
    await expect(create({ serviceFrom: "2026-10-01" })).rejects.toThrow(/Leistungszeitraum/);
    await expect(create({ serviceTo: "2026-10-03" })).rejects.toThrow(/ausgeführt/);
  });

  it("ist nur anhängbar", async () => {
    const id = crypto.randomUUID();
    await create({}, id);
    await expect(sql`update self_billings set number = 'GS-2026-009'`).rejects.toThrow();
    await expect(sql`delete from self_billings`).rejects.toThrow();
    expect(await sql`select count(*)::int as n from audit_log where table_name = 'self_billings' and row_id = ${id}`).toEqual([{ n: 1 }]);
  });

  it("nimmt einen Fehler im noch nicht gemeldeten Monat der Gutschrift zurück, wie jeden Beleg", async () => {
    const { documentId } = await create();
    expect(await cancellation.plannedCancellationDate(documentId, "2026-11-06")).toBe("2026-10-02");
    expect((await cancellation.cancelDocument(actor, documentId, {}, "2026-11-06")).date).toBe("2026-10-02");
    expect((await vat.computeVatFigures({ year: 2026, month: 10 })).kz66).toBe(0);
  });

  it("nimmt einen Widerspruch nur zwischen Gutschrift und heute an", async () => {
    const { documentId } = await create();
    const cancel = (objectedOn: string) => cancellation.cancelDocument(actor, documentId, { objectedOn }, "2026-11-06");
    await expect(cancel("2026-10-01")).rejects.toThrow(/nicht vor dem Datum/);
    await expect(cancel("2026-11-07")).rejects.toThrow(/Zukunft/);
    await expect(cancel("2026-11-05")).resolves.toMatchObject({ date: "2026-11-05" });
  });

  it("bucht den Widerspruch heute, wenn sein Zeitraum schon gemeldet ist", async () => {
    const { documentId } = await create();
    await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (2026, 11, 'sent', 0, 0, 0, 0, now())`;
    const row = await cancellation.cancelDocument(actor, documentId, { objectedOn: "2026-11-05" }, "2026-12-01");
    expect(row).toMatchObject({ date: "2026-12-01", reason: "Widerspruch vom 05.11.2026" });
  });

  it("nimmt einen Widerspruch nicht an einem Beleg des Lieferanten an", async () => {
    const documents = await import("./documents.ts");
    const { mitKontierung } = await import("./test-kontierung.ts");
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 8]), filename: "b.jpg" });
    const angaben = {
      supplierName: "A",
      supplierUstId: "",
      invoiceNumber: "1",
      documentDate: "2026-09-15",
      dueDate: null,
      category: "software",
      payment: "bank",
      note: "",
    } as const;
    await documents.updateDocument(actor, id, mitKontierung({ ...angaben, amounts: [{ taxRate: 1900, net: 100, tax: 19 }] }));
    await documents.bookDocument(actor, id);
    await expect(cancellation.cancelDocument(actor, id, { objectedOn: "2026-10-01" }, "2026-10-02")).rejects.toThrow(/nur bei einer Gutschrift/);
  });

  it("schlägt die Steuerangaben der letzten Gutschrift vor, nicht die einer älteren", async () => {
    await create({ supplierSmallBusiness: true, supplierTaxNumber: "214/5678/1230" });
    await create({ supplierTaxNumber: "214/5678/9999" });
    expect(await selfBilling.lastSupplierTaxData()).toEqual({ [supplier]: { taxNumber: "214/5678/9999", smallBusiness: false } });
  });

  it("nimmt eigene Einheiten mit ihrem Code und lehnt unbekannte ab", async () => {
    const { createUnit } = await import("../stammdaten/index.ts");
    await createUnit(actor, { label: "Karton", code: "XCT" });
    const [line] = input().lines;
    const { documentId } = await create({ intro: "Danke", note: "Wie besprochen", lines: [{ ...line!, unit: "Karton" }] });
    expect(extractFacturXXml(new Uint8Array((await files.loadDocumentFile(documentId))!.bytes))).toContain('unitCode="XCT"');
    expect((await sql`select document from self_billings where document_id = ${documentId}`)[0]!.document).toMatchObject({
      intro: "Danke",
      note: "Wie besprochen",
    });
    await expect(create({ lines: [{ ...line!, unit: "Kiste" }] })).rejects.toThrow(/Unbekannte Einheit „Kiste“/);
  });

  // Wie die Kontaktseite seit #915: die Liste und in `iban` die bevorzugte
  const setBankAccounts = (accounts: Partial<KontaktBankverbindung>[]) => {
    const list = accounts.map((account) => ({ bic: "", kontoinhaber: "", bezeichnung: "", bevorzugt: false, aktiv: true, iban: "", ...account }));
    return sql`update contacts set bankverbindungen = ${JSON.stringify(list)}::text::jsonb, iban = ${bevorzugteIban(list)} where id = ${supplier}`;
  };
  const [FIRST, SECOND] = ["DE02120300000000202051", "DE89370400440532013000"];

  it("hält die IBAN der Gutschrift fest, auch wenn der Kontakt eine andere bevorzugt (#410, #915)", async () => {
    await setBankAccounts([{ iban: FIRST, bevorzugt: true }, { iban: SECOND }]);
    const { documentId } = await create();
    await setBankAccounts([{ iban: FIRST }, { iban: SECOND, bevorzugt: true }]);
    const payee = (await payees.documentPayees([documentId])).get(documentId);
    expect(payees.ibanQuellen(payee)).toEqual({ kontaktIban: SECOND, weitereIbans: [FIRST], deaktivierteIbans: [], rechnungsIban: FIRST });
  });

  it("nennt in der E-Rechnung die bevorzugte Bankverbindung mit BIC und Kontoinhaber (BT-84 bis BT-86)", async () => {
    await setBankAccounts([{ iban: SECOND }, { iban: FIRST, bic: "BYLADEM1001", kontoinhaber: "Alex Beispiel", bevorzugt: true }]);
    const { documentId } = await create();
    const xml = extractFacturXXml(new Uint8Array((await files.loadDocumentFile(documentId))!.bytes))!;
    expect(xml).toContain(`<ram:IBANID>${FIRST}</ram:IBANID>`);
    expect(xml).not.toContain(SECOND);
    expect(xml).toContain("<ram:AccountName>Alex Beispiel</ram:AccountName>");
    expect(xml).toContain("<ram:BICID>BYLADEM1001</ram:BICID>");
  });

  it("schreibt keine Gutschrift, wenn jede Bankverbindung deaktiviert ist", async () => {
    await setBankAccounts([{ iban: FIRST, aktiv: false }]);
    await expect(create()).rejects.toThrow(/Am Kontakt fehlt: IBAN/);
  });

  it("nennt dem Formular je Lieferant, was am Kontakt fehlt", async () => {
    expect(await selfBilling.selfBillingSupplierProblems()).toEqual({});
    await sql`update contacts set iban = '', strasse = '' where id = ${supplier}`;
    expect(await selfBilling.selfBillingSupplierProblems()).toEqual({ [supplier]: "Am Kontakt fehlt: vollständige Anschrift, IBAN." });
  });

  it("lehnt eine Steuernummer ohne 10 bis 13 Ziffern ab", async () => {
    await expect(create({ supplierTaxNumber: "x" })).rejects.toThrow(/10 bis 13 Ziffern/);
  });

  it("nimmt sie mit dem Widerspruch an dessen Tag zurück, auch wenn der Monat der Gutschrift noch nicht gemeldet ist", async () => {
    const { documentId } = await create();
    const row = await cancellation.cancelDocument(actor, documentId, { reason: "Preis strittig", objectedOn: "2026-11-05" }, "2026-12-01");
    expect(row).toMatchObject({ date: "2026-11-05", reason: "Widerspruch vom 05.11.2026. Preis strittig" });
    expect((await vat.computeVatFigures({ year: 2026, month: 10 })).kz66).toBe(19_000);
    expect((await vat.computeVatFigures({ year: 2026, month: 11 })).kz66).toBe(-19_000);
    expect((await bank.openItems()).filter((item) => item.id === documentId)).toEqual([]);
  });

  it("lässt sich nach dem Storno nicht unter derselben Nummer neu erfassen", async () => {
    const { documentId } = await create();
    await cancellation.cancelDocument(actor, documentId, {}, "2026-11-06");
    await expect(cancellation.reenterDocument(actor, documentId)).rejects.toThrow(/neue Gutschrift/);
    expect((await create()).number).toBe("GS-2026-002");
  });
});
