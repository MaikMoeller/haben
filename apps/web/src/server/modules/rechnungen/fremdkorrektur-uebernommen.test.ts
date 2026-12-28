import { ACCOUNTS } from "@haben/core";
import { buildEInvoice } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Rechnungskorrektur aus dem Fremdsystem zu einer übernommenen Rechnung (#3108), Beispiel aus dem Issue (erfunden): Der Shop
 * schreibt SHOP-1042 über 119,00 € (zwei Artikel zu je 50,00 € + 19 % USt), Haben übernimmt sie. Der Kunde schickt einen
 * Artikel zurück, der Shop schreibt die Gutschrift SHOP-G-0077 über −59,50 € mit Bezug auf SHOP-1042. Haben bucht sie wie
 * eine eigene Korrektur zum Datum der Gutschrift (§ 17 Abs. 1 UStG). SKR03 und SKR04, Ist und Soll.
 */
describe.skipIf(!testDatabaseUrl)("Korrektur aus dem Fremdsystem übernehmen (Postgres, #3108)", () => {
  let foreign: typeof import("./fremdrechnung.ts");
  let korrektur: typeof import("./fremdkorrektur-uebernommen.ts");
  let storno: typeof import("./fremdstorno.ts");
  let invoices: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test:fremdkorrektur";
  let rechnungPdf: Uint8Array;
  let stornoPdf: Uint8Array;
  const bezug = { number: "SHOP-1042", issueDate: "2026-10-02" };
  const artikel = (description: string, unitPrice: number, taxRate: 1900 | 700 = 1900) => ({
    description,
    quantity: 1000,
    unit: "Psch." as const,
    unitPrice,
    taxRate,
  });

  /** Gutschrift des Shops mit Bezug auf SHOP-1042 (BT-25, BT-26); Beträge positiv, sampleDocument dreht das Vorzeichen */
  const gutschrift = async (number: string, issueDate: string, lines: ReturnType<typeof artikel>[]) =>
    (await buildEInvoice({ ...sampleDocument({ kind: "korrektur", number, lines }), issueDate, dueDate: issueDate, corrects: bezug })).pdf;

  beforeAll(async () => {
    sql = await setupTestDb();
    foreign = await import("./fremdrechnung.ts");
    korrektur = await import("./fremdkorrektur-uebernommen.ts");
    storno = await import("./fremdstorno.ts");
    invoices = await import("./index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    vat = await import("../umsatzsteuer/index.ts");
    bank = await import("../bank/index.ts");
    const lines = [artikel("Artikel A", 5_000), artikel("Artikel B", 5_000)];
    rechnungPdf = (await buildEInvoice({ ...sampleDocument({ number: "SHOP-1042", lines }), references: { contract: "RV-7", project: "P-4711" } })).pdf;
    stornoPdf = (await buildEInvoice({ ...sampleDocument({ kind: "storno", number: "SHOP-S-0001", lines }), corrects: bezug })).pdf;
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  const kunde = {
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
  };

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate write_offs, allocations, cash_entries, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      invoice_settlements, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto)
      values (1, 'Erika Mustermann', 'Lindenstraße 12', '10969', 'Berlin', 'rechnung@mustermann.example', '+49 30 1234567', '13/345/67890',
              'DE123456789', 'BE', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, 14, '[]'::jsonb)`;
    const { id } = await contacts.createContact(actor, kunde);
    return id;
  }

  const datei = (bytes: Uint8Array, filename: string) => ({ bytes, filename, mimeType: "application/pdf" });

  /** SHOP-1042 wie über „Ausgangsrechnung hochladen“ übernehmen */
  async function rechnungUebernehmen(contactId: string) {
    const proposal = await foreign.foreignInvoiceProposal(datei(rechnungPdf, "SHOP-1042.pdf"));
    return foreign.adoptForeignInvoiceFile(actor, { ...proposal, contactId }, datei(rechnungPdf, "SHOP-1042.pdf"), kleinunternehmerStand);
  }

  /** Wie im Formular: erst einlesen, dann mit Rechnung, Nummer und Datum aus dem Vorschlag übernehmen */
  async function uebernehmen(pdf: Uint8Array) {
    const proposal = await foreign.foreignInvoiceProposal(datei(pdf, "korrektur.pdf"));
    if (!proposal.korrigiert) throw new Error("keine Korrektur erkannt");
    return korrektur.adoptForeignCorrectionFile(
      actor,
      { invoiceId: proposal.korrigiert.invoiceId, number: proposal.number, issueDate: proposal.issueDate },
      datei(pdf, "korrektur.pdf"),
    );
  }

  const offen = async (id: string) => (await invoices.listInvoices("2026-12-01", id))[0]!.open;

  // #3491: Rechnung und Korrektur tragen Nummern mit Schrägstrich, BT-25 nennt die Rechnung mit Schrägstrich
  it("Korrektur zu einer Rechnung mit Schrägstrich in der Nummer wird zugeordnet und übernommen", async () => {
    const contactId = await firma("SKR03", "soll");
    const mitStrich = (await buildEInvoice(sampleDocument({ number: "RE-2026/0042", lines: [artikel("Artikel A", 5_000), artikel("Artikel B", 5_000)] }))).pdf;
    const proposal = await foreign.foreignInvoiceProposal(datei(mitStrich, "r.pdf"));
    const { id: rechnungId } = await foreign.adoptForeignInvoiceFile(actor, { ...proposal, contactId }, datei(mitStrich, "r.pdf"), kleinunternehmerStand);
    const pdf = (
      await buildEInvoice({
        ...sampleDocument({ kind: "korrektur", number: "RE-2026/0043", lines: [artikel("Artikel B", 5_000)] }),
        issueDate: "2026-10-09",
        dueDate: "2026-10-09",
        corrects: { number: "RE-2026/0042", issueDate: "2026-10-02" },
      })
    ).pdf;
    const vorschlag = await foreign.foreignInvoiceProposal(datei(pdf, "k.pdf"));
    expect(vorschlag.korrigiert).toMatchObject({ invoiceId: rechnungId, number: "RE-2026/0042", problem: null });
    const { id } = await uebernehmen(pdf);
    expect(await sql`select number, corrects_id, external_id from invoices where id = ${id}`).toEqual([
      { number: "RE-2026/0043", corrects_id: rechnungId, external_id: "RE-2026/0043" },
    ]);
  }, 60_000);

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "soll"],
    ["SKR03", "ist"],
    ["SKR04", "ist"],
  ] as const)(
    "%s, %s: bucht die Gutschrift wie eine eigene Korrektur, offen im Bankabgleich und mit der Rechnung verrechenbar",
    async (kontenrahmen, versteuerung) => {
      const a = ACCOUNTS[kontenrahmen];
      const contactId = await firma(kontenrahmen, versteuerung);
      const { id: rechnungId } = await rechnungUebernehmen(contactId);
      const pdf = await gutschrift("SHOP-G-0077", "2026-10-09", [artikel("Artikel B", 5_000)]);

      const proposal = await foreign.foreignInvoiceProposal(datei(pdf, "SHOP-G-0077.pdf"));
      expect(proposal.cancels).toBeNull();
      expect(proposal.warnings).toEqual([]);
      expect(proposal.korrigiert).toMatchObject({ invoiceId: rechnungId, number: "SHOP-1042", gross: 11_900, vorher: 11_900, danach: 5_950, problem: null });
      expect(proposal.taxes).toEqual([{ rate: 1900, net: -5_000, tax: -950 }]);

      const { id } = await uebernehmen(pdf);
      const [row] = await sql`select kind, status, number, corrects_id, external_source, external_id, issue_date::text, tax_treatment, net, tax, gross,
        xml, buyer from invoices where id = ${id}`;
      const [original] = await sql`select buyer from invoices where id = ${rechnungId}`;
      expect(row).toMatchObject({
        kind: "korrektur",
        status: "final",
        number: "SHOP-G-0077",
        corrects_id: rechnungId,
        external_source: "fremdsystem",
        external_id: "SHOP-G-0077",
        issue_date: "2026-10-09",
        tax_treatment: "regulaer",
        net: -5_000,
        tax: -950,
        gross: -5_950,
      });
      expect(row!.xml).toContain("SHOP-1042");
      expect(row!.buyer).toEqual(original!.buyer);
      // Fremde Nummern ohne das eigene Format lassen den eigenen Zähler in Ruhe
      expect(await sql`select 1 from invoice_number_counters`).toHaveLength(0);

      const saldo = async (konto: string) =>
        (await sql`select coalesce(sum(debit - credit), 0)::int as saldo from journal_lines where account = ${konto}`)[0]!.saldo;
      expect(await saldo(a.forderungen)).toBe(5_950);
      expect(await saldo(a.erloese[1900])).toBe(-5_000);
      // Soll: Rechnung im Monat der Leistung (September), Korrektur im Monat der Gutschrift; Ist: nichts gezahlt, nichts zu melden
      expect(await vat.computeVatFigures({ year: 2026, month: 9 })).toMatchObject(
        versteuerung === "soll" ? { kz81: 10_000, tax81: 1_900 } : { kz81: 0, tax81: 0 },
      );
      expect(await vat.computeVatFigures({ year: 2026, month: 10 })).toMatchObject(
        versteuerung === "soll" ? { kz81: -5_000, tax81: -950 } : { kz81: 0, tax81: 0 },
      );

      // Offener Posten mit negativem Betrag; verrechnet mit der Rechnung bleibt dort der Rest offen
      expect(await offen(id)).toBe(-5_950);
      await invoices.settleInvoices(actor, { invoiceId: rechnungId, counterInvoiceId: id, amount: 5_950, date: "2026-10-10", note: "Teilretoure" });
      expect(await offen(rechnungId)).toBe(5_950);
      expect(await offen(id)).toBe(0);
    },
    60_000,
  );

  it("Korrektur nach Korrektur geht; ein volles Storno bleibt ein Storno; zusammen nicht die ganze unbezahlte Rechnung", async () => {
    const contactId = await firma("SKR04", "soll");
    const { id: rechnungId } = await rechnungUebernehmen(contactId);
    await uebernehmen(await gutschrift("SHOP-G-0077", "2026-10-09", [artikel("Artikel B", 5_000)]));

    // Netto und Steuer heben die Rechnung allein genau auf: ein Storno, auch nach einer Korrektur
    const voll = await foreign.foreignInvoiceProposal(datei(stornoPdf, "SHOP-S-0001.pdf"));
    expect(voll.korrigiert).toBeNull();
    expect(voll.cancels).toMatchObject({ invoiceId: rechnungId });

    // Der Rest der unbezahlten Rechnung: zusammen ein Storno, das Haben als Korrektur ablehnt (#877, #2037)
    const rest = await gutschrift("SHOP-G-0078", "2026-10-12", [artikel("Artikel A", 5_000)]);
    // Das Formular sagt es schon vor dem Übernehmen, mit derselben Meldung wie das Festschreiben
    expect((await foreign.foreignInvoiceProposal(datei(rest, "rest.pdf"))).korrigiert).toMatchObject({
      vorher: 5_950,
      danach: 0,
      problem: expect.stringMatching(/hebt die ganze Rechnung auf. Das ist ein Storno/),
    });
    await expect(uebernehmen(rest)).rejects.toThrow(/hebt die ganze Rechnung auf. Das ist ein Storno/);

    // Eine zweite Teilkorrektur: Steuer aus dem Gesamtstand
    const { id } = await uebernehmen(await gutschrift("SHOP-G-0079", "2026-10-12", [artikel("Artikel A, Preisnachlass", 2_501)]));
    expect(await sql`select net, tax from invoices where id = ${id}`).toEqual([{ net: -2_501, tax: -475 }]);
    expect(await sql`select number from invoices where kind = 'korrektur' and corrects_id = ${rechnungId} order by number`).toEqual([
      { number: "SHOP-G-0077" },
      { number: "SHOP-G-0079" },
    ]);
  }, 60_000);

  /** Zahlungseingang am Bankkonto für die Zuordnung im Bankabgleich */
  async function zahlung(betrag: number, datum: string): Promise<string> {
    const [konto] = await sql`insert into bank_accounts (name, iban, purpose) values ('Geschäftskonto', 'DE89370400440532013000', 'geschaeft') returning id`;
    const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'zahlung.csv', ${"a".repeat(64)}, 'swan', 1, 0) returning id`;
    const [zeile] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, dedup_hash)
      values (${konto!.id}, ${imp!.id}, ${datum}, ${betrag}, 'Musterkunde GmbH', 'zahlung') returning id`;
    return zeile!.id as string;
  }

  it("bezahlte Rechnung: der Rest geht als Korrektur, ohne Storno-Meldung im Vorschlag, wie beim Festschreiben (Ist)", async () => {
    const contactId = await firma("SKR03", "ist");
    const { id: rechnungId } = await rechnungUebernehmen(contactId);
    await bank.allocate(actor, { kind: "invoice", transactionId: await zahlung(11_900, "2026-10-05"), invoiceId: rechnungId, amount: 11_900 });
    await uebernehmen(await gutschrift("SHOP-G-0077", "2026-10-09", [artikel("Artikel B", 5_000)]));
    const rest = await gutschrift("SHOP-G-0078", "2026-10-12", [artikel("Artikel A", 5_000)]);
    expect((await foreign.foreignInvoiceProposal(datei(rest, "rest.pdf"))).korrigiert).toMatchObject({ vorher: 5_950, danach: 0, problem: null });
    const { id } = await uebernehmen(rest);
    expect(await sql`select gross from invoices where id = ${id}`).toEqual([{ gross: -5_950 }]);
  }, 60_000);

  it("übernimmt Käufer und Referenzen der Rechnung, auch nach einer Änderung am Kontakt; den Verwendungszweck nicht (#2554)", async () => {
    const contactId = await firma("SKR03", "ist");
    const proposal = await foreign.foreignInvoiceProposal(datei(rechnungPdf, "SHOP-1042.pdf"));
    const { id: rechnungId } = await foreign.adoptForeignInvoiceFile(
      actor,
      { ...proposal, contactId, buyerOrderReference: "PO-77812", sellerOrderReference: "AU-1042", paymentReference: "Shop-Bestellung 1042" },
      datei(rechnungPdf, "SHOP-1042.pdf"),
      kleinunternehmerStand,
    );
    await contacts.updateContact(actor, contactId, { ...kunde, name: "Musterkunde Neu GmbH", ort: "München", plz: "80331" });
    const { id } = await uebernehmen(await gutschrift("SHOP-G-0077", "2026-10-09", [artikel("Artikel B", 5_000)]));
    const [rechnung] = await sql`select buyer from invoices where id = ${rechnungId}`;
    const [beleg] =
      await sql`select buyer, buyer_order_reference, seller_order_reference, contract_reference, project_reference, payment_reference from invoices where id = ${id}`;
    expect(beleg).toEqual({
      buyer: rechnung!.buyer,
      ...{ buyer_order_reference: "PO-77812", seller_order_reference: "AU-1042", contract_reference: "RV-7", project_reference: "P-4711" },
      payment_reference: "",
    });
    expect(beleg!.buyer).toMatchObject({ name: "Musterkunde GmbH", ort: "Regensburg" });
  }, 60_000);

  it("lehnt ab: anderer Steuersatz, unter 0, über einen ausgebuchten Teil hinaus, Nummer doppelt, storniert", async () => {
    const contactId = await firma("SKR03", "ist");
    const { id: rechnungId } = await rechnungUebernehmen(contactId);

    const sieben = await gutschrift("SHOP-G-0080", "2026-10-09", [artikel("Artikel B", 5_000, 700)]);
    expect((await foreign.foreignInvoiceProposal(datei(sieben, "7.pdf"))).korrigiert?.problem).toMatch(
      /mindert 7 %, die Rechnung SHOP-1042 hat diesen Steuersatz nicht/,
    );
    await expect(uebernehmen(sieben)).rejects.toThrow(/7 %/);

    const zuViel = await gutschrift("SHOP-G-0081", "2026-10-09", [artikel("Artikel A", 15_000)]);
    expect((await foreign.foreignInvoiceProposal(datei(zuViel, "viel.pdf"))).korrigiert?.problem).toMatch(/unter 0/);
    await expect(uebernehmen(zuViel)).rejects.toThrow(/unter 0/);

    // Die Hälfte ist als Forderungsausfall ausgebucht: Die Korrekturen mindern höchstens bis auf diesen Teil (#2121)
    await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: rechnungId, date: "2026-10-05", amount: 5_950 });
    await expect(uebernehmen(await gutschrift("SHOP-G-0082", "2026-10-09", [artikel("Artikel B", 7_500)]))).rejects.toThrow(/ausgebucht/);
    const { id } = await uebernehmen(await gutschrift("SHOP-G-0083", "2026-10-09", [artikel("Artikel B", 5_000)]));
    expect(await sql`select gross from invoices where id = ${id}`).toEqual([{ gross: -5_950 }]);
    await expect(uebernehmen(await gutschrift("SHOP-G-0083", "2026-10-09", [artikel("Artikel B", 100)]))).rejects.toThrow(/SHOP-G-0083 gibt es in Haben schon/);
    // Nichts von den abgelehnten ist geblieben
    expect(await sql`select number from invoices where kind = 'korrektur'`).toEqual([{ number: "SHOP-G-0083" }]);
  }, 60_000);

  it("lehnt eine Korrektur zu einer stornierten Rechnung ab", async () => {
    const contactId = await firma("SKR04", "ist");
    const { id: rechnungId } = await rechnungUebernehmen(contactId);
    await storno.adoptForeignCancellationFile(actor, { invoiceId: rechnungId, number: "SHOP-S-0001", issueDate: "2026-10-02" }, datei(stornoPdf, "s.pdf"));
    await expect(uebernehmen(await gutschrift("SHOP-G-0077", "2026-10-09", [artikel("Artikel B", 5_000)]))).rejects.toThrow(/storniert/);
  }, 60_000);

  it("eine Datei, die die Rechnung ganz aufhebt, übernimmt Haben nicht als Korrektur", async () => {
    const contactId = await firma("SKR03", "soll");
    const { id: rechnungId } = await rechnungUebernehmen(contactId);
    await expect(
      korrektur.adoptForeignCorrectionFile(actor, { invoiceId: rechnungId, number: "SHOP-S-0001", issueDate: "2026-10-02" }, datei(stornoPdf, "s.pdf")),
    ).rejects.toThrow(/ganz auf; übernimm sie als Storno/);
  }, 60_000);
});
