import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { completion, startTestService, type TestService } from "./test-ki-dienst.ts";
import { GIROCODE, qrPdf } from "./test-girocode.ts";
import { mitKontierung } from "./test-kontierung.ts";

/*
 * Abweichende IBAN auf einem PDF oder Foto (#487): Die Belegseite vergleicht die von der KI gelesene IBAN mit der des
 * Kontakts. Es bleibt ein Hinweis: In SEPA-Datei, GiroCode und Bankabgleich zählt weiter nur die IBAN des Kontakts.
 */

const ACCOUNT_IBAN = "DE89370400440532013000";
const KONTAKT_IBAN = "DE75512108001245126199";
const GELESENE_IBAN = "DE02120300000000202051";
const ANDERE_IBAN = "DE44500105175407324931";
const FUNDSTELLE = "Bankverbindung: Elbdruck GmbH, IBAN DE02 1203 0000 0000 2020 51";

const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 1, 2, 3];

const antwort = (iban: string | null, fundstelle: string | null) => ({
  lieferant: "Elbdruck GmbH",
  lieferantUstId: null,
  lieferantIban: iban,
  lieferantIbanFundstelle: fundstelle,
  empfaenger: null,
  empfaengerUstId: null,
  rechnungsnummer: "ED-2026-118",
  belegdatum: "2026-09-14",
  faelligAm: null,
  waehrung: "EUR",
  istGutschrift: false,
  betraege: [{ steuersatz: "19", netto: "1243.70", steuer: "236.30" }],
  brutto: "1480.00",
  kategorie: "werbung",
  hinweis: null,
});

/** Kontoauszug als camt.053 mit einer Abbuchung über 1.480,00 € */
const camt = (iban: string) =>
  new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>T</MsgId><CreDtTm>2026-09-30T06:00:00+02:00</CreDtTm></GrpHdr>
<Stmt><Id>1</Id><CreDtTm>2026-09-30T06:00:00+02:00</CreDtTm><Acct><Id><IBAN>${ACCOUNT_IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>
<Ntry><Amt Ccy="EUR">1480.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-09-18</Dt></BookgDt>
<AcctSvcrRef>BANK-1</AcctSvcrRef><NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Elbdruck GmbH</Nm></Cdtr><CdtrAcct><Id><IBAN>${iban}</IBAN></Id></CdtrAcct></RltdPties>
<RmtInf><Ustrd>Rechnung</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`);

describe.skipIf(!testDatabaseUrl)("Von der KI gelesene IBAN gegen die des Kontakts (Postgres, #487)", () => {
  let abgleich: typeof import("./ki-iban-abgleich.ts");
  let bank: typeof import("../bank/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let cancellation: typeof import("./cancellation.ts");
  let documents: typeof import("./documents.ts");
  let service: TestService;
  let sql: postgres.Sql;
  const actor = "test-user";
  let counter = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    service = await startTestService(() => ({ body: completion(JSON.stringify(antwort(null, null))) }));
    Object.assign(process.env, { EXTRACTION_BASE_URL: service.baseUrl, EXTRACTION_MODEL: "qwen2.5vl:7b", EXTRACTION_TIMEOUT_SECONDS: "10" });
    abgleich = await import("./ki-iban-abgleich.ts");
    bank = await import("../bank/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    cancellation = await import("./cancellation.ts");
    documents = await import("./documents.ts");
  }, 30_000);

  afterAll(async () => {
    await service?.close();
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate document_iban_decisions, sepa_transfer_items, sepa_transfers, write_offs, allocations, bank_transactions, bank_imports,
      bank_accounts, journal_lines, journal_entries, document_amounts, documents, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, bic, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'a@example.com', '198/113/10010', 'BY',
              ${ACCOUNT_IBAN}, 'COBADEFFXXX', 'ist', 'SKR03')`;
  });

  const kontakt = (iban: string) =>
    contacts.createContact(actor, {
      kundennummer: "",
      name: "Elbdruck GmbH",
      strasse: "",
      plz: "",
      ort: "",
      land: "DE",
      email: "",
      ustId: "",
      iban,
      leitwegId: "",
      defaultFormat: null,
      isCustomer: false,
      isSupplier: true,
    });

  /** Vom KI-Dienst ausgelesener Beleg über 1.480,00 €, mit dem Kontakt gespeichert wie im Formular */
  async function kiBeleg(iban: string | null, contactId: string | null, fundstelle: string | null = FUNDSTELLE) {
    service.reply(() => ({ body: completion(JSON.stringify(antwort(iban, fundstelle))) }));
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, ++counter]), filename: `elbdruck-${counter}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Elbdruck GmbH",
        supplierUstId: "",
        supplierContactId: contactId,
        invoiceNumber: "ED-2026-118",
        documentDate: "2026-09-14",
        dueDate: null,
        category: "werbung",
        payment: "bank",
        note: "",
        amounts: [{ taxRate: 1900, net: 124_370, tax: 23_630 }],
      }),
    );
    return id;
  }

  it("ergänzt fehlende KI-Werte aus dem Code, einen Eurobetrag aber nicht bei Fremdwährung", async () => {
    const { supplierSuggestion } = await import("./lieferantenvorschlag.ts");
    const { girocodeVorschlag } = await import("./girocode-vorschlag.ts");
    for (const waehrung of ["EUR", "USD"]) {
      const daten = { ...antwort(null, null), waehrung, betraege: [], brutto: null };
      service.reply(() => ({ body: completion(JSON.stringify(daten)) }));
      const { id } = await documents.uploadDocument(actor, { filename: "giro.pdf", bytes: qrPdf(GIROCODE + waehrung) });
      const doc = (await documents.getDocument(id))!.document;
      expect(doc).toMatchObject({ extractedBy: "ki", currency: waehrung, statedGross: waehrung === "EUR" ? 11990 : null });
      expect(doc.extraction?.lautBeleg).toMatchObject({ gesamt: waehrung === "EUR" ? 11990 : null });
      expect(await supplierSuggestion(id)).toMatchObject({ iban: { source: "girocode", iban: GELESENE_IBAN } });
      expect(await girocodeVorschlag(doc)).toMatchObject({ andereIban: null, andererBetrag: waehrung !== "EUR", kiBetrag: null });
    }
  });

  it("füllt ein leeres KI-Gesamt nicht über die Beleggrenze hinaus", async () => {
    const daten = { ...antwort(null, null), betraege: [], brutto: null };
    service.reply(() => ({ body: completion(JSON.stringify(daten)) }));
    const { id } = await documents.uploadDocument(actor, { filename: "hoch.pdf", bytes: qrPdf(GIROCODE.replace("119.90", "100000000.01")) });
    const doc = (await documents.getDocument(id))!.document;
    expect(doc).toMatchObject({ extractedBy: "ki", statedGross: null, extraction: { girocode: { amount: 10_000_000_001 } } });
  });

  it("bewahrt den Code beim Neuerfassen und erneuten KI-Lesen, ohne eine alte KI-IBAN mitzunehmen", async () => {
    const { supplierSuggestion } = await import("./lieferantenvorschlag.ts");
    const { girocodeVorschlag } = await import("./girocode-vorschlag.ts");
    const { id: contactId } = await kontakt(KONTAKT_IBAN);
    service.reply(() => ({ body: completion(JSON.stringify(antwort(ANDERE_IBAN, null))) }));
    const { id } = await documents.uploadDocument(actor, { filename: "giro.pdf", bytes: qrPdf(GIROCODE) });
    await sql`update documents set supplier_contact_id = ${contactId} where id = ${id}`;
    await documents.bookDocument(actor, id);
    await cancellation.cancelDocument(actor, id, { reason: "Falsche Kategorie" }, "2026-10-05");
    const neu = await cancellation.reenterDocument(actor, id);
    const doc = (await documents.getDocument(neu))!.document;
    expect(await girocodeVorschlag(doc)).toMatchObject({ text: "Kunde 4711", iban: GELESENE_IBAN });
    expect(await supplierSuggestion(neu)).toMatchObject({ iban: { source: "girocode", iban: GELESENE_IBAN } });
    expect(await abgleich.kiIbanAbweichung(neu)).toMatchObject({ geleseneIban: ANDERE_IBAN });
    service.reply(() => ({ body: completion(JSON.stringify(antwort(null, null))) }));
    await (await documents.reextractQueued(actor, neu)).work;
    expect(await supplierSuggestion(neu)).toMatchObject({ iban: { source: "girocode", iban: GELESENE_IBAN } });
    expect(await abgleich.kiIbanAbweichung(neu)).toMatchObject({ geleseneIban: GELESENE_IBAN, ausGirocode: true });
  });

  it.each([
    { fall: "zeigt nach Korrektur und Neuerfassung weiterhin den Widerspruch zum gelesenen KI-Betrag", ki: {}, kiBetrag: "1.480,00\u00a0€" },
    {
      fall: "warnt nach einer Währungskorrektur auch bei gleicher Zahl vor dem abweichenden KI-Betrag",
      ki: { waehrung: "USD", brutto: "119.00", betraege: [{ steuersatz: "19", netto: "100.00", steuer: "19.00" }] },
      kiBetrag: "119,00 USD",
    },
  ])("$fall", async ({ ki, kiBetrag }) => {
    const { girocodeVorschlag } = await import("./girocode-vorschlag.ts");
    service.reply(() => ({ body: completion(JSON.stringify({ ...antwort(null, null), ...ki })) }));
    const { id } = await documents.uploadDocument(actor, { filename: "giro.pdf", bytes: qrPdf(GIROCODE.replace("119.90", "119.00")) });
    // Im Formular auf die 119,00 € des GiroCodes berichtigen.
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Elbdruck GmbH",
        supplierUstId: "",
        supplierContactId: null,
        invoiceNumber: "ED-2026-118",
        documentDate: "2026-09-14",
        dueDate: null,
        category: "werbung",
        payment: "bank",
        note: "",
        currency: "EUR",
        amounts: [{ taxRate: 1900, net: 10000, tax: 1900 }],
        statedGross: 11900,
      }),
    );
    const hinweis = async (beleg: string) => girocodeVorschlag((await documents.getDocument(beleg))!.document);
    expect(await hinweis(id)).toMatchObject({ amount: 11900, andererBetrag: true, kiBetrag });
    await documents.bookDocument(actor, id);
    await cancellation.cancelDocument(actor, id, { reason: "Falsche Kategorie" }, "2026-10-05");
    const neu = await cancellation.reenterDocument(actor, id);
    expect(await hinweis(neu)).toMatchObject({ amount: 11900, andererBetrag: true, kiBetrag });
  });

  it("behält die KI-Werte und zeigt die Widersprüche zum GiroCode auch bei bekannter KI-IBAN", async () => {
    service.reply(() => ({ body: completion(JSON.stringify({ ...antwort(KONTAKT_IBAN, null), waehrung: "Euro" })) }));
    const { id } = await documents.uploadDocument(actor, { filename: "giro.pdf", bytes: qrPdf(GIROCODE) });
    const { supplierSuggestion } = await import("./lieferantenvorschlag.ts");
    const { girocodeVorschlag } = await import("./girocode-vorschlag.ts");
    const doc = (await documents.getDocument(id))!.document;
    expect(doc.statedGross).toBe(148000);
    expect(await supplierSuggestion(id)).toMatchObject({ iban: { source: "ki", iban: KONTAKT_IBAN } });
    expect(await girocodeVorschlag(doc)).toMatchObject({
      iban: GELESENE_IBAN,
      amount: 11990,
      andereIban: KONTAKT_IBAN,
      andererBetrag: true,
      kiBetrag: "1.480,00\u00a0€",
    });
    const { id: contactId } = await kontakt(KONTAKT_IBAN);
    await sql`update documents set supplier_contact_id = ${contactId} where id = ${id}`;
    expect(await abgleich.kiIbanAbweichung(id)).toMatchObject({ geleseneIban: GELESENE_IBAN, ausGirocode: true });
  });

  it("abweichend und gültig: beide IBANs und die Fundstelle, vor und nach dem Buchen gleich", async () => {
    const { id: contactId } = await kontakt("DE75 5121 0800 1245 1261 99");
    const id = await kiBeleg("DE02 1203 0000 0000 2020 51", contactId);
    const erwartet = { kontaktIbans: [KONTAKT_IBAN], geleseneIban: GELESENE_IBAN, fundstelle: FUNDSTELLE };
    expect(await abgleich.kiIbanAbweichung(id)).toEqual(erwartet);
    await documents.bookDocument(actor, id);
    expect(await abgleich.kiIbanAbweichung(id)).toEqual(erwartet);
  });

  it("ohne Fundstelle bleibt der Hinweis, die Fundstelle fehlt", async () => {
    const { id: contactId } = await kontakt(KONTAKT_IBAN);
    const id = await kiBeleg(GELESENE_IBAN, contactId, null);
    expect(await abgleich.kiIbanAbweichung(id)).toEqual({ kontaktIbans: [KONTAKT_IBAN], geleseneIban: GELESENE_IBAN, fundstelle: null });
  });

  it.each([
    { fall: "gleiche IBAN, anders geschrieben", gelesen: "DE02 1203 0000 0000 2020 51", imKontakt: "de02120300000000202051" },
    { fall: "Kontakt ohne IBAN", gelesen: GELESENE_IBAN, imKontakt: "" },
    { fall: "keine gelesene IBAN", gelesen: null, imKontakt: KONTAKT_IBAN },
    { fall: "falsche Prüfziffer", gelesen: "DE03 1203 0000 0000 2020 51", imKontakt: KONTAKT_IBAN },
    { fall: "maskierte IBAN", gelesen: "DE02 XXXX XXXX XXXX XX20 51", imKontakt: KONTAKT_IBAN },
  ])("kein Hinweis: $fall", async ({ gelesen, imKontakt }) => {
    const { id: contactId } = await kontakt(imKontakt);
    const id = await kiBeleg(gelesen, contactId);
    expect(await abgleich.kiIbanAbweichung(id)).toBeNull();
  });

  it("vergleicht unabhängig von der Schreibweise auf beiden Seiten: Leerzeichen und Kleinbuchstaben auf dem Beleg und im Kontakt", async () => {
    const { id: contactId } = await kontakt(KONTAKT_IBAN);
    const id = await kiBeleg("de02 1203 0000 0000 2020 51", contactId);
    // Das Kontaktformular speichert die IBAN schon ohne Leerzeichen; ein Altbestand muss das nicht sein
    await sql`update contacts set iban = 'de75 5121 0800 1245 1261 99', bankverbindungen = '[]' where id = ${contactId}`;
    expect(await abgleich.kiIbanAbweichung(id)).toEqual({ kontaktIbans: [KONTAKT_IBAN], geleseneIban: GELESENE_IBAN, fundstelle: FUNDSTELLE });
    await sql`update contacts set iban = 'de02 1203 0000 0000 2020 51', bankverbindungen = '[]' where id = ${contactId}`;
    expect(await abgleich.kiIbanAbweichung(id)).toBeNull();
  });

  it("kein Hinweis ohne Kontakt am Beleg", async () => {
    await kontakt(KONTAKT_IBAN);
    expect(await abgleich.kiIbanAbweichung(await kiBeleg(GELESENE_IBAN, null))).toBeNull();
  });

  it("ändert sich die IBAN im Kontakt, vergleicht Haben mit der neuen", async () => {
    const { id: contactId } = await kontakt(KONTAKT_IBAN);
    const id = await kiBeleg(GELESENE_IBAN, contactId);
    await sql`update contacts set iban = ${GELESENE_IBAN}, bankverbindungen = '[]' where id = ${contactId}`;
    expect(await abgleich.kiIbanAbweichung(id)).toBeNull();
  });

  it("E-Rechnung: ihre abweichende IBAN bleibt beim Abgleich aus #410, kein zweiter Hinweis", async () => {
    const { id: contactId } = await kontakt(KONTAKT_IBAN);
    const xml = readFileSync(new URL("../../../test-fixtures/erechnung/cii-prefixes.xml", import.meta.url));
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array(xml), filename: "RE-2026-0815.xml" });
    await sql`update documents set supplier_contact_id = ${contactId} where id = ${id}`;
    expect(await bank.documentIbanCheck(id)).toMatchObject({ art: "abweichend", kontaktIban: KONTAKT_IBAN, rechnungsIban: GELESENE_IBAN });
    expect(await abgleich.kiIbanAbweichung(id)).toBeNull();
  });

  it("Gutschrift: der Hinweis steht wie der Abgleich der E-Rechnung aus #410 auch dort", async () => {
    const { id: contactId } = await kontakt(ANDERE_IBAN);
    service.reply(() => ({ body: completion(JSON.stringify({ ...antwort(GELESENE_IBAN, FUNDSTELLE), istGutschrift: true })) }));
    const ki = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, ++counter]), filename: "gutschrift.jpg" });
    const xml = readFileSync(new URL("../../../test-fixtures/erechnung/ubl-creditnote-cbc-default.xml", import.meta.url));
    const eRechnung = await documents.uploadDocument(actor, { bytes: new Uint8Array(xml), filename: "GS-2026-12.xml" });
    await sql`update documents set supplier_contact_id = ${contactId}`;
    expect(await bank.documentIbanCheck(eRechnung.id)).toMatchObject({ art: "abweichend", kontaktIban: ANDERE_IBAN });
    expect(await abgleich.kiIbanAbweichung(ki.id)).toMatchObject({ kontaktIbans: [ANDERE_IBAN], geleseneIban: GELESENE_IBAN });
  });

  it("nach Storno und „Neu erfassen“ steht der Hinweis auch am neuen Beleg, auch beim zweiten Mal, vor und nach dem Buchen", async () => {
    const { id: contactId } = await kontakt(KONTAKT_IBAN);
    let id = await kiBeleg(GELESENE_IBAN, contactId);
    await documents.bookDocument(actor, id);
    for (const tag of ["2026-10-05", "2026-10-06"]) {
      await cancellation.cancelDocument(actor, id, { reason: "Falsche Kategorie" }, tag);
      id = await cancellation.reenterDocument(actor, id);
      // Dieselbe Datei und derselbe Kontakt, laut Beleg weiter von der KI ausgelesen
      const [neu] = await sql`select extracted_by, supplier_contact_id from documents where id = ${id}`;
      expect(neu).toEqual({ extracted_by: "ki", supplier_contact_id: contactId });
      const erwartet = { kontaktIbans: [KONTAKT_IBAN], geleseneIban: GELESENE_IBAN, fundstelle: FUNDSTELLE };
      expect(await abgleich.kiIbanAbweichung(id)).toEqual(erwartet);
      await documents.bookDocument(actor, id);
      expect(await abgleich.kiIbanAbweichung(id)).toEqual(erwartet);
    }
  });

  it("liest die KI die Neuerfassung noch einmal aus, gilt deren Auslesung, nicht die des stornierten Belegs", async () => {
    const { id: contactId } = await kontakt(KONTAKT_IBAN);
    const alt = await kiBeleg(GELESENE_IBAN, contactId);
    await documents.bookDocument(actor, alt);
    await cancellation.cancelDocument(actor, alt, { reason: "Falsche Kategorie" }, "2026-10-05");
    const neu = await cancellation.reenterDocument(actor, alt);
    await sql`update documents set extraction = ${JSON.stringify(antwort(KONTAKT_IBAN, null))}::jsonb where id = ${neu}`;
    expect(await abgleich.kiIbanAbweichung(neu)).toBeNull();
    expect(await abgleich.kiIbanAbweichung(alt)).not.toBeNull();
  });

  it("bekommt die Neuerfassung einen anderen Kontakt, vergleicht Haben mit dessen IBAN, nicht mit der am stornierten Beleg", async () => {
    const { id: contactId } = await kontakt(KONTAKT_IBAN);
    const alt = await kiBeleg(GELESENE_IBAN, contactId);
    await documents.bookDocument(actor, alt);
    await cancellation.cancelDocument(actor, alt, { reason: "Falscher Lieferant" }, "2026-10-05");
    const neu = await cancellation.reenterDocument(actor, alt);
    const { id: anderer } = await kontakt(ANDERE_IBAN);
    await sql`update documents set supplier_contact_id = ${anderer} where id = ${neu}`;
    expect(await abgleich.kiIbanAbweichung(neu)).toMatchObject({ kontaktIbans: [ANDERE_IBAN], geleseneIban: GELESENE_IBAN });
    await sql`update contacts set iban = ${GELESENE_IBAN}, bankverbindungen = '[]' where id = ${anderer}`;
    expect(await abgleich.kiIbanAbweichung(neu)).toBeNull();
    await sql`update documents set supplier_contact_id = null where id = ${neu}`;
    expect(await abgleich.kiIbanAbweichung(neu)).toBeNull();
    expect(await abgleich.kiIbanAbweichung(alt)).toMatchObject({ kontaktIbans: [KONTAKT_IBAN] });
  });

  it("ersetzen sich Belege im Kreis, endet die Suche ohne Hinweis", async () => {
    const { id: contactId } = await kontakt(KONTAKT_IBAN);
    const a = await kiBeleg(GELESENE_IBAN, contactId);
    const b = await kiBeleg(GELESENE_IBAN, contactId);
    await sql`update documents set extraction = null, replaces_document_id = case id when ${a}::uuid then ${b}::uuid else ${a}::uuid end`;
    expect(await abgleich.kiIbanAbweichung(a)).toBeNull();
  });

  describe("wirkt nicht auf Zahlung und Bankabgleich", () => {
    async function gebucht(iban = KONTAKT_IBAN) {
      const { id: contactId } = await kontakt(iban);
      const id = await kiBeleg(GELESENE_IBAN, contactId);
      await documents.bookDocument(actor, id);
      return id;
    }
    const konto = () => bank.createAccount(actor, { name: "Geschäftskonto", iban: ACCOUNT_IBAN });

    it("unter Überweisungen auswählbar, SEPA-Datei und GiroCode mit der IBAN des Kontakts", async () => {
      const id = await gebucht();
      expect(await abgleich.kiIbanAbweichung(id)).not.toBeNull();
      // Der Abgleich der E-Rechnung kennt die gelesene IBAN nicht, es gibt nichts zu entscheiden
      expect(await bank.documentIbanCheck(id)).toEqual({ art: "keine" });
      const kandidat = (await bank.transferCandidates()).find((c) => c.documentId === id);
      expect(kandidat).toMatchObject({ iban: KONTAKT_IBAN, ibanSource: "kontakt", ibanDecisionNeeded: false, problem: null, warning: null });
      expect(await bank.belegGirocode(id, "2026-09-16")).toMatchObject({ iban: KONTAKT_IBAN, problem: null });

      const { id: bankAccountId } = await konto();
      const { id: transferId } = await bank.createSepaTransfer(
        actor,
        { bankAccountId, executionDate: "2026-09-17", items: [{ documentId: id, skonto: false }] },
        new Date("2026-09-16T08:00:00Z"),
      );
      const datei = await bank.sepaTransferFile(transferId);
      expect(datei?.xml).toContain(`<IBAN>${KONTAKT_IBAN}</IBAN>`);
      expect(datei?.xml).not.toContain(GELESENE_IBAN);
    });

    it("im Bankabgleich zählt eine Abbuchung an die gelesene IBAN nicht als „IBAN des Lieferanten“", async () => {
      const id = await gebucht();
      expect((await bank.openItems()).find((i) => i.type === "document" && i.id === id)?.partyIbans).toEqual([KONTAKT_IBAN]);
      const { id: bankAccountId } = await konto();
      await bank.importStatement(actor, { bytes: camt(GELESENE_IBAN), filename: "auszug.xml" }, bankAccountId);
      const [tx] = await sql`select id from bank_transactions`;
      const vorschlag = (await bank.transactionDetail(tx!.id))?.suggestions.find((s) => s.item.id === id);
      expect(vorschlag?.reasons).toContain("Betrag stimmt exakt");
      expect(vorschlag?.reasons).not.toContain("IBAN des Lieferanten");
    });

    it("Kontakt ohne IBAN: die gelesene füllt die Lücke nicht", async () => {
      const id = await gebucht("");
      expect((await bank.transferCandidates()).find((c) => c.documentId === id)).toMatchObject({
        iban: null,
        problem: "IBAN fehlt: im Kontakt des Lieferanten eintragen",
      });
      expect((await bank.openItems()).find((i) => i.type === "document" && i.id === id)?.partyIbans).toEqual([]);
    });
  });
});
