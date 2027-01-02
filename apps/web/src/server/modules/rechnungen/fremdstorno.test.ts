import { buildEInvoice, type IncomingInvoice } from "@haben/dokumente";
import { setTimeout as pause } from "node:timers/promises";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kuerzeKorrektur } from "./test-korrektur.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { cancellationMismatch } from "./fremdstorno-pruefung.ts";
import { loadFile } from "../../storage.ts";

/*
 * Storno einer aus dem Fremdsystem übernommenen Rechnung (#1900): Rechnung 2026-034 und Storno 2026-035 kommen als
 * ZUGFeRD aus einem anderen Programm, das Storno nennt die Rechnung in BT-25. Haben bucht das Storno zum Datum der
 * Gutschrift; danach steht nichts mehr offen. SKR03 und SKR04, Ist und Soll.
 */
const rechnung = { number: "2026-034", issueDate: "2026-10-02", taxes: [{ rate: 1900, base: 1_462_990, tax: 277_968 }] };

describe("Storno aus dem Fremdsystem prüfen", () => {
  const xml = (over: Partial<IncomingInvoice> = {}) =>
    ({
      isCreditNote: true,
      rounding: 0,
      currency: "EUR",
      number: "2026-035",
      issueDate: "2026-10-02",
      precedingInvoices: [{ number: "2026-034" }],
      taxes: [{ rate: 1900, category: "S", base: -1_462_990, tax: -277_968 }],
      gross: -1_740_958,
      ...over,
    }) as IncomingInvoice;
  const input = { number: "2026-035", issueDate: "2026-10-02" };

  it("nimmt das volle Storno als Gutschrift oder als Rechnung mit negativem Betrag", () => {
    expect(cancellationMismatch(xml(), rechnung, input)).toBeNull();
    expect(cancellationMismatch(xml({ isCreditNote: false }), rechnung, input)).toBeNull();
  });

  it("lehnt einen Rundungsbetrag ab einem Euro ab, auch wenn die Beträge je Satz aufheben (BT-114, #4610)", () => {
    expect(cancellationMismatch(xml({ rounding: -99 }), rechnung, input)).toBeNull();
    expect(cancellationMismatch(xml({ rounding: -100 }), rechnung, input)).toMatch(/BT-114/);
  });

  it("lehnt Teilbeträge, fehlenden Bezug, Fremdwährung und abweichende Angaben ab", () => {
    expect(cancellationMismatch(xml({ taxes: [{ rate: 1900, category: "S", base: -100_000, tax: -19_000 }] }), rechnung, input)).toMatch(
      /nicht genau auf .*als Korrektur/,
    );
    expect(cancellationMismatch(xml({ precedingInvoices: [{ number: "2026-033" }] }), rechnung, input)).toMatch(/nennt die Rechnung 2026-034 nicht/);
    expect(cancellationMismatch(xml({ precedingInvoices: undefined }), rechnung, input)).toMatch(/BT-25/);
    expect(cancellationMismatch(xml({ currency: "USD" }), rechnung, input)).toMatch(/USD/);
    expect(cancellationMismatch(xml({ number: "2026-036" }), rechnung, input)).toMatch(/Nummer 2026-036/);
    expect(cancellationMismatch(xml({ isCreditNote: false, gross: 1_740_958 }), rechnung, input)).toMatch(/keine Gutschrift/);
    // BT-26: nennt die Datei ein Datum der Rechnung, muss es stimmen; ohne Datum genügt die Nummer
    expect(cancellationMismatch(xml({ precedingInvoices: [{ number: "2026-034", issueDate: "2026-09-30" }] }), rechnung, input)).toMatch(/BT-26/);
    expect(cancellationMismatch(xml({ precedingInvoices: [{ number: "2026-034", issueDate: "2026-10-02" }] }), rechnung, input)).toBeNull();
  });
});

describe.skipIf(!testDatabaseUrl)("Storno aus dem Fremdsystem übernehmen (Postgres)", () => {
  let foreign: typeof import("./fremdrechnung.ts");
  let storno: typeof import("./fremdstorno.ts");
  let invoices: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let rechnungPdf: Uint8Array;
  let stornoPdf: Uint8Array;
  let teilstornoPdf: Uint8Array;

  beforeAll(async () => {
    sql = await setupTestDb();
    foreign = await import("./fremdrechnung.ts");
    storno = await import("./fremdstorno.ts");
    invoices = await import("./index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    vat = await import("../umsatzsteuer/index.ts");
    rechnungPdf = (await buildEInvoice({ ...sampleDocument(), references: { contract: "RV-7", invoicedObject: "ZP-1", invoicedObjectScheme: "AVE" } })).pdf;
    // Das Beispiel-Storno nennt die Rechnung mit dem Datum aus samples.ts; hier das der Beispiel-Rechnung (BT-26)
    const stornoDoc = { ...sampleDocument({ kind: "storno" }), corrects: { number: "2026-034", issueDate: "2026-10-02" } };
    stornoPdf = (await buildEInvoice(stornoDoc)).pdf;
    teilstornoPdf = (
      await buildEInvoice({
        ...sampleDocument({ kind: "storno", lines: [{ description: "Teil", quantity: 1000, unit: "Psch.", unitPrice: 10_000, taxRate: 1900 }] }),
        corrects: stornoDoc.corrects,
      })
    ).pdf;
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function company(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate write_offs, allocations, cash_entries, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto)
      values (1, 'Erika Mustermann', 'Lindenstraße 12', '10969', 'Berlin', 'rechnung@mustermann.example', '+49 30 1234567', '13/345/67890',
              'DE123456789', 'BE', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, 14, '[]'::jsonb)`;
    const { id } = await contacts.createContact(actor, kunde);
    return id;
  }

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

  const datei = (bytes: Uint8Array, filename: string) => ({ bytes, filename, mimeType: "application/pdf" });

  /** Rechnung 2026-034 wie über „Ausgangsrechnung hochladen“ übernehmen */
  async function rechnungUebernehmen(contactId: string, referenzen: Record<string, string> = {}) {
    const proposal = await foreign.foreignInvoiceProposal(datei(rechnungPdf, "2026-034.pdf"));
    return foreign.adoptForeignInvoiceFile(actor, { ...proposal, ...referenzen, contactId }, datei(rechnungPdf, "2026-034.pdf"), kleinunternehmerStand);
  }

  async function stornoUebernehmen() {
    const proposal = await foreign.foreignInvoiceProposal(datei(stornoPdf, "2026-035.pdf"));
    expect(proposal.warnings).toEqual([]);
    expect(proposal.cancels).toMatchObject({ number: "2026-034", issueDate: "2026-10-02", gross: 1_740_958, problem: null });
    return storno.adoptForeignCancellationFile(
      actor,
      { invoiceId: proposal.cancels!.invoiceId, number: proposal.number, issueDate: proposal.issueDate },
      datei(stornoPdf, "2026-035.pdf"),
    );
  }

  const balances = async () =>
    Object.fromEntries(
      (await sql`select account, sum(debit - credit)::int as saldo from journal_lines group by account having sum(debit - credit) <> 0 order by 1`).map((r) => [
        r.account,
        r.saldo,
      ]),
    );

  it("Rechnung und Storno als reine XML: die Salden heben sich auf, beide Dateien sind das Original (#4203)", async () => {
    const contactId = await company("SKR03", "soll");
    const xml = async (doc: ReturnType<typeof sampleDocument>) => ({
      bytes: new TextEncoder().encode((await buildEInvoice(doc)).xml),
      filename: "rechnung.xml",
      mimeType: "application/xml",
    });
    const rechnung = await xml(sampleDocument());
    const gegen = await xml({ ...sampleDocument({ kind: "storno" }), corrects: { number: "2026-034", issueDate: "2026-10-02" } });
    await foreign.adoptForeignInvoiceFile(actor, { ...(await foreign.foreignInvoiceProposal(rechnung)), contactId }, rechnung, kleinunternehmerStand);
    const proposal = await foreign.foreignInvoiceProposal(gegen);
    await storno.adoptForeignCancellationFile(actor, { invoiceId: proposal.cancels!.invoiceId, number: proposal.number, issueDate: proposal.issueDate }, gegen);
    expect(await balances()).toEqual({});
    expect(await sql`select pdf_sha256, note like '%die XML-Datei ist das Original.' as xml from invoices where xml_file_sha256 is not null`).toEqual([
      { pdf_sha256: null, xml: true },
      { pdf_sha256: null, xml: true },
    ]);
  }, 60_000);

  // #3491: Nummern mit Schrägstrich, BT-25 nennt die Rechnung mit Schrägstrich
  it("Storno zu einer Rechnung mit Schrägstrich in der Nummer wird zugeordnet und übernommen", async () => {
    const contactId = await company("SKR03", "soll");
    const rechnungMitStrich = (await buildEInvoice(sampleDocument({ number: "RE-2026/0042" }))).pdf;
    const stornoMitStrich = (
      await buildEInvoice({
        ...sampleDocument({ kind: "storno", number: "RE-2026/0043" }),
        corrects: { number: "RE-2026/0042", issueDate: "2026-10-02" },
      })
    ).pdf;
    const vorschlag = await foreign.foreignInvoiceProposal(datei(rechnungMitStrich, "r.pdf"));
    expect(vorschlag.number).toBe("RE-2026/0042");
    const { id: rechnungId } = await foreign.adoptForeignInvoiceFile(
      actor,
      { ...vorschlag, contactId },
      datei(rechnungMitStrich, "r.pdf"),
      kleinunternehmerStand,
    );
    const proposal = await foreign.foreignInvoiceProposal(datei(stornoMitStrich, "s.pdf"));
    expect(proposal.cancels).toMatchObject({ invoiceId: rechnungId, number: "RE-2026/0042", problem: null });
    const { id } = await storno.adoptForeignCancellationFile(
      actor,
      { invoiceId: proposal.cancels!.invoiceId, number: proposal.number, issueDate: proposal.issueDate },
      datei(stornoMitStrich, "s.pdf"),
    );
    expect(await sql`select number, corrects_id, external_id from invoices where id = ${id}`).toEqual([
      { number: "RE-2026/0043", corrects_id: rechnungId, external_id: "RE-2026/0043" },
    ]);
    expect(await balances()).toEqual({});
  }, 60_000);

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "soll"],
    ["SKR03", "ist"],
    ["SKR04", "ist"],
  ] as const)(
    "%s, %s: Storno mit Nummer und Original aus dem Fremdsystem, danach ist nichts mehr offen",
    async (kontenrahmen, versteuerung) => {
      const contactId = await company(kontenrahmen, versteuerung);
      const { id: rechnungId } = await rechnungUebernehmen(contactId);
      const { id } = await stornoUebernehmen();

      const [row] = await sql`select kind, status, number, corrects_id, external_source, external_id, issue_date::text, net, tax, gross, pdf, pdf_sha256, xml
      from invoices where id = ${id}`;
      expect(row).toMatchObject({
        kind: "storno",
        status: "final",
        number: "2026-035",
        corrects_id: rechnungId,
        external_source: "fremdsystem",
        external_id: "2026-035",
        issue_date: "2026-10-02",
        net: -1_462_990,
        tax: -277_968,
        gross: -1_740_958,
      });
      // Das Original liegt im Dokumentenspeicher, nicht in der Zeile (#2835)
      expect(row!.pdf).toBeNull();
      expect((await loadFile(row!.pdf_sha256)).equals(Buffer.from(stornoPdf))).toBe(true);
      expect(row!.xml).toContain("2026-034");
      // Rechnung und Storno tragen Nummern im eigenen Format {JJJJ}-{NNN}: Der eigene Zähler springt dahinter (#2569)
      expect(await sql`select year, contact_id, last from invoice_number_counters`).toEqual([{ year: 2026, contact_id: null, last: 35 }]);
      // Forderung, Erlös und Umsatzsteuer (bei Ist: noch nicht fällig) heben sich auf
      expect(await balances()).toEqual({});
      // Soll: die Rechnung im Monat der Leistung (September), das Storno im Monat der Gutschrift (§ 17 Abs. 1 UStG)
      const september = await vat.computeVatFigures({ year: 2026, month: 9 });
      const oktober = await vat.computeVatFigures({ year: 2026, month: 10 });
      if (versteuerung === "soll") {
        expect(september).toMatchObject({ kz81: 1_462_990, tax81: 277_968 });
        expect(oktober).toMatchObject({ kz81: -1_462_990, tax81: -277_968 });
      } else {
        // Ist: nichts gezahlt, nichts zu melden
        expect(september).toMatchObject({ kz81: 0, tax81: 0 });
        expect(oktober).toMatchObject({ kz81: 0, tax81: 0 });
      }
      // Ein zweites Mal geht nicht: Die Rechnung ist storniert
      await expect(
        storno.adoptForeignCancellationFile(actor, { invoiceId: rechnungId, number: "2026-035", issueDate: "2026-10-02" }, datei(stornoPdf, "2026-035.pdf")),
      ).rejects.toThrow(/storniert/);
    },
    60_000,
  );

  it("Käufer des Stornos ist der der Rechnung, wie beim Storno in Haben (buyerForFinalization), auch wenn der Kontakt sich seither geändert hat (Review #1993)", async () => {
    const contactId = await company("SKR03", "soll");
    const { id: rechnungId } = await rechnungUebernehmen(contactId);
    await contacts.updateContact(actor, contactId, { ...kunde, name: "Musterkunde Neu GmbH", ort: "München", plz: "80331" });
    const { id } = await storno.adoptForeignCancellationFile(
      actor,
      { invoiceId: rechnungId, number: "2026-035", issueDate: "2026-10-02" },
      datei(stornoPdf, "2026-035.pdf"),
    );
    const [rechnung] = await sql`select buyer from invoices where id = ${rechnungId}`;
    const [beleg] = await sql`select buyer from invoices where id = ${id}`;
    expect(beleg!.buyer).toEqual(rechnung!.buyer);
  }, 60_000);

  it("erbt die Referenzen der Rechnung wie das Storno in Haben, nicht ihren Verwendungszweck (#2554, #688)", async () => {
    // Die Erstattung beim Zahlungsdienstleister nennt die Bestellnummer; über sie findet der Abgleich das Storno (#389)
    const contactId = await company("SKR03", "ist");
    await rechnungUebernehmen(contactId, {
      buyerOrderReference: "PO-77812",
      sellerOrderReference: "AU-1042",
      paymentReference: "Shop-Bestellung 2026-1042-AX",
    });
    const { id } = await stornoUebernehmen();
    const [beleg] = await sql`select buyer_order_reference, seller_order_reference, contract_reference, invoiced_object_identifier, invoiced_object_scheme,
      payment_reference from invoices where id = ${id}`;
    expect(beleg).toEqual({
      ...{ buyer_order_reference: "PO-77812", seller_order_reference: "AU-1042", contract_reference: "RV-7" },
      ...{ invoiced_object_identifier: "ZP-1", invoiced_object_scheme: "AVE", payment_reference: "" },
    });
  }, 60_000);

  it("lehnt ab, wenn die Rechnung eine Korrektur hat; ohne übernommene Rechnung gibt es keinen Vorschlag, ein Teilstorno ist eine Korrektur", async () => {
    const contactId = await company("SKR03", "soll");
    // Ohne übernommene Rechnung: kein Storno, nur der Hinweis auf die Gutschrift
    const ohne = await foreign.foreignInvoiceProposal(datei(stornoPdf, "2026-035.pdf"));
    expect(ohne.cancels).toBeNull();
    expect(ohne.warnings).toEqual([
      "Das ist ein Storno oder eine Korrektur zu 2026-034; eine solche Rechnung aus dem Fremdsystem gibt es in Haben nicht. Ob Haben sie als Korrektur zu einer Rechnung vor dem Start übernimmt, zeigt das Formular unter „Zu übernehmen“.",
    ]);

    const { id: rechnungId } = await rechnungUebernehmen(contactId);
    // Ein Teilstorno ist kein Storno, sondern eine Korrektur der Rechnung (#3108, fremdkorrektur-uebernommen.test.ts)
    const teil = await foreign.foreignInvoiceProposal(datei(teilstornoPdf, "teil.pdf"));
    expect(teil.cancels).toBeNull();
    expect(teil.korrigiert).toMatchObject({ number: "2026-034", problem: null });
    const korrektur = await invoices.createCorrection(actor, rechnungId, "2026-10-05");
    // Nicht die ganze unbezahlte Rechnung aufheben, das ist seit #2037 ein Storno: Entwurf kürzen
    await kuerzeKorrektur(invoices, actor, korrektur.id);
    await invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    await expect(
      storno.adoptForeignCancellationFile(actor, { invoiceId: rechnungId, number: "2026-035", issueDate: "2026-10-02" }, datei(stornoPdf, "2026-035.pdf")),
    ).rejects.toThrow(/hat eine Korrektur/);
    expect(await sql`select 1 from invoices where kind = 'storno'`).toHaveLength(0);
  }, 60_000);
  it("Abgleich ordnet die Erstattung beim Dienstleister über die Bestellnummer dem Storno zu (Review #2596)", async () => {
    const contactId = await company("SKR04", "soll");
    const bank = await import("../bank/index.ts");
    const rechnung = await rechnungUebernehmen(contactId, { buyerOrderReference: "PO-77812", sellerOrderReference: "AU-1042" });
    const head = '"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n"Kontostand vom 20.10.2026:";"0,00 €"\n""\n';
    const columns =
      '"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n';
    const rows = [
      ["05.10.26", "Auszahlung Verkauf", "17.409,58"],
      ["20.10.26", "Refund for Order PO-77812", "-17.409,58"],
    ].map(([date, purpose, amount]) => [date, date, "Gebucht", "Shop Payments", "Erika Mustermann", purpose, "Umsatz", "", amount, "", "", ""]);
    const csv = `\uFEFF${head}${columns}${rows.map((row) => row.map((v) => `"${v}"`).join(";")).join("\n")}\n`;
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(csv), filename: "a.csv" }, null);
    const [payment] = await sql`select id from bank_transactions where amount = 1740958`;
    await bank.allocate(actor, { kind: "invoice", transactionId: payment!.id, invoiceId: rechnung.id, amount: 1_740_958 });
    const { id } = await stornoUebernehmen();
    const [refund] = await sql`select id from bank_transactions where amount = -1740958`;
    const detail = await bank.transactionDetail(refund!.id);
    expect(detail?.suggestions[0]?.item.id).toBe(id);
    expect(detail?.suggestions[0]?.reasons).toContain("Bestellnummer im Verwendungszweck (PO-77812)");
  }, 60_000);

  it("kennzeichnet auch ein als XML übernommenes Storno mit offener Erstattung als reine XML-Rechnung (#4203)", async () => {
    const contactId = await company("SKR03", "soll");
    const bank = await import("../bank/index.ts");
    const rechnung = await rechnungUebernehmen(contactId);
    await zahle(bank, rechnung.id);
    const { readEInvoice } = await import("@haben/dokumente");
    const xml = (await readEInvoice({ bytes: stornoPdf, mimeType: "application/pdf", filename: "2026-035.pdf" }))!.xml;
    const { id } = await storno.adoptForeignCancellationFile(
      actor,
      { invoiceId: rechnung.id, number: "2026-035", issueDate: "2026-10-02" },
      { bytes: new TextEncoder().encode(xml), filename: "2026-035.xml", mimeType: "application/xml" },
    );
    expect(await sql`select xml_file_sha256 is not null as nur_xml from invoices where id = ${id}`).toEqual([{ nur_xml: true }]);
    expect((await bank.openItems()).find((posten) => posten.id === id)).toMatchObject({ nurXml: true });
  }, 60_000);

  async function zahle(bank: typeof import("../bank/index.ts"), invoiceId: string) {
    const head = '"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n"Kontostand vom 20.10.2026:";"0,00 €"\n""\n';
    const columns =
      '"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n';
    const row = ["05.10.26", "05.10.26", "Gebucht", "Musterkunde GmbH", "Erika Mustermann", "2026-034", "Umsatz", "", "17.409,58", "", "", ""];
    const csv = `\uFEFF${head}${columns}${row.map((v) => `"${v}"`).join(";")}\n`;
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(csv), filename: "z.csv" }, null);
    const [payment] = await sql`select id from bank_transactions where amount = 1740958`;
    await bank.allocate(actor, { kind: "invoice", transactionId: payment!.id, invoiceId, amount: 1_740_958 });
  }

  it("rollt das Storno zurück, wenn gleichzeitig der durchlaufende Zähler eingeschaltet wird (#2569)", async () => {
    const formats = await import("./number-formats.ts");
    const contactId = await company("SKR03", "soll");
    const { id: rechnungId } = await rechnungUebernehmen(contactId);
    const settled = <T>(promise: Promise<T>) => Promise.allSettled([promise]).then(([result]) => result!);
    const uebernehmen = () =>
      storno.adoptForeignCancellationFile(actor, { invoiceId: rechnungId, number: "2026-035", issueDate: "2026-10-02" }, datei(stornoPdf, "2026-035.pdf"));
    let ergebnis: Promise<PromiseSettledResult<{ id: string }>> | undefined;
    await sql.begin(async (blocker) => {
      // Das Storno liest die alten Einstellungen (Zähler je Jahr) und wartet dann auf den Kreis 2026
      await blocker`select pg_advisory_xact_lock(hashtext('haben.nummernkreis.rechnung.2026'))`;
      ergebnis = settled(uebernehmen());
      const deadline = Date.now() + 5_000;
      for (;;) {
        // pg_locks gilt für den ganzen Server; parallele Testdateien warten in ihren eigenen Datenbanken
        const [row] = await blocker`select count(*)::int as count from pg_locks where locktype = 'advisory' and not granted
          and database = (select oid from pg_database where datname = current_database())`;
        if (row!.count >= 1) break;
        if (Date.now() > deadline) throw new Error("Das Storno wartet nicht");
        await pause(20);
      }
      // Der durchlaufende Kreis beginnt hinter 2026-034; das Storno 2026-035 ist noch nicht gezählt
      await formats.saveNumberFormats(actor, { invoice: "{JJJJ}-{NNN}", quote: "AN-{JJJJ}-{NNN}", invoiceRunning: true });
    });
    const r = await ergebnis;
    expect(r?.status === "rejected" ? String(r.reason) : "übernommen").toContain("wurden gerade in den Einstellungen geändert");
    // Noch einmal übernommen, zählt es im durchlaufenden Kreis: Die nächste eigene Rechnung ist 2026-036
    await uebernehmen();
    const draft = await invoices.createDraft(actor, {
      ...(await invoices.newDraftDefaults("2026-11-02")),
      contactId,
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 10_000, taxRate: 1900 }],
    });
    expect((await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).number).toBe("2026-036");
  }, 60_000);
});
