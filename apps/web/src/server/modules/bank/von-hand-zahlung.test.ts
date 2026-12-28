import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * „Zahlung von Hand eintragen“ an Rechnung und Beleg (#1867, Schritt 2): vorbelegt aus dem offenen Posten, eingetragen und
 * in derselben Transaktion zugeordnet. Scheitert die Zuordnung, bleibt auch der Umsatz nicht stehen. Ein zweiter Klick
 * (dieselbe Kennung) ordnet nicht doppelt zu. Buchung und Steuer wie bei jeder Zuordnung: SKR03 und SKR04, Ist und Soll.
 */

const FAELLE = [
  { kontenrahmen: "SKR03", versteuerung: "ist", konten: { bank: "1200", ust: "1776", vorsteuer: "1576", erloes: "8400", buero: "4930" } },
  { kontenrahmen: "SKR03", versteuerung: "soll", konten: { bank: "1200", ust: "1776", vorsteuer: "1576", erloes: "8400", buero: "4930" } },
  { kontenrahmen: "SKR04", versteuerung: "ist", konten: { bank: "1800", ust: "3806", vorsteuer: "1406", erloes: "4400", buero: "6815" } },
  { kontenrahmen: "SKR04", versteuerung: "soll", konten: { bank: "1800", ust: "3806", vorsteuer: "1406", erloes: "4400", buero: "6815" } },
] as const;

describe.skipIf(!testDatabaseUrl)("Zahlung von Hand an Rechnung und Beleg (Postgres, #1867)", () => {
  let bank: typeof import("./index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let documents: typeof import("../belege/documents.ts");
  let vat: typeof import("../umsatzsteuer/vat-figures.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    documents = await import("../belege/documents.ts");
    vat = await import("../umsatzsteuer/vat-figures.ts");
    reports = await import("../auswertungen/reports.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate bank_manual_entry_references, bank_manual_entries, bank_neutralizations, write_offs, allocations, bank_transactions,
      bank_imports, bank_accounts, journal_lines, journal_entries, document_amounts, documents, invoice_lines, invoices, invoice_number_counters,
      contact_versions, contacts, company cascade`;
  });

  async function firma(kontenrahmen = "SKR03", versteuerung = "ist") {
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen})`;
    return bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE45 1203 0000 1234 5678 90" });
  }

  async function rechnung(netto = 20_000, iban = "DE02100100100006820101") {
    const kunde = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "buchhaltung@nordwerk.example",
      ustId: "",
      iban,
      leitwegId: "",
      defaultFormat: null,
    });
    const entwurf = await invoices.createDraft(actor, {
      contactId: kunde.id,
      issueDate: "2026-09-05",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Leistungen August", quantity: 1000, unit: "Psch.", unitPrice: netto, taxRate: 1900 }],
    });
    return invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
  }

  let datei = 0;
  async function beleg(payment: "bank" | "privat" = "bank", buchen = true) {
    // Je Beleg eigene Bytes: Dieselbe Datei ergäbe denselben Beleg
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ++datei]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `software-${datei}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Werkzeugkiste GmbH",
        supplierUstId: "",
        invoiceNumber: "WK-17",
        documentDate: "2026-09-27",
        dueDate: null,
        category: "buero",
        payment,
        note: "",
        amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
      }),
    );
    if (buchen) await documents.bookDocument(actor, id);
    return id;
  }

  const offen = async (invoiceId: string) => (await invoices.listInvoices("2026-12-07", invoiceId))[0]!.open;
  const anzahl = async () =>
    (
      await sql`select (select count(*) from bank_transactions)::int as umsaetze, (select count(*) from bank_manual_entries)::int as eintraege,
      (select count(*) from allocations)::int as zuordnungen`
    )[0];

  it("belegt aus Rechnung und Beleg vor: Betrag mit Vorzeichen wie auf dem Konto, Gegenpartei, IBAN, Verwendungszweck", async () => {
    await firma();
    const invoice = await rechnung();
    const documentId = await beleg();
    expect(await bank.vonHandVorlage({ kind: "invoice", invoiceId: invoice.id })).toEqual({
      ziel: { kind: "invoice", invoiceId: invoice.id },
      titel: `Rechnung ${invoice.number}`,
      amount: 23_800,
      counterpartyName: "Nordwerk Software GmbH",
      counterpartyIban: "DE02100100100006820101",
      purpose: invoice.number,
    });
    expect(await bank.vonHandVorlage({ kind: "document", documentId })).toEqual({
      ziel: { kind: "document", documentId },
      titel: "Beleg WK-17",
      amount: -11_900,
      counterpartyName: "Werkzeugkiste GmbH",
      counterpartyIban: "",
      purpose: "WK-17",
    });
  });

  it("keine Vorlage für Bezahltes, Entwürfe, privat Bezahltes und Ungebuchtes", async () => {
    const konto = await firma();
    const invoice = await rechnung();
    expect(await bank.vonHandVorlage({ kind: "document", documentId: await beleg("privat") })).toBeNull();
    expect(await bank.vonHandVorlage({ kind: "document", documentId: await beleg("bank", false) })).toBeNull();
    expect(await bank.vonHandVorlage({ kind: "invoice", invoiceId: crypto.randomUUID() })).toBeNull();
    // Stornierte Rechnung und die Stornorechnung selbst: Erstattungen gehören in den Bankabgleich
    const storniert = await rechnung(5_000);
    const storno = await invoices.cancelInvoice(actor, storniert.id, "2026-09-06");
    expect(await bank.vonHandVorlage({ kind: "invoice", invoiceId: storniert.id })).toBeNull();
    expect(await bank.vonHandVorlage({ kind: "invoice", invoiceId: storno.id })).toBeNull();
    await bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto.id,
      bookingDate: "2026-10-07",
      amount: 23_800,
      counterpartyName: "Nordwerk Software GmbH",
      ziel: { kind: "invoice", invoiceId: invoice.id },
    });
    expect(await bank.vonHandVorlage({ kind: "invoice", invoiceId: invoice.id })).toBeNull();
  });

  it("eine IBAN mit falscher Prüfziffer im Kontakt wird nicht vorbelegt, damit sich die Vorlage eintragen lässt", async () => {
    // Altbestand aus der Zeit vor der IBAN-Prüfung beim Speichern (#2678): darf die Vorlage nicht blockieren
    const konto = await firma();
    const invoice = await rechnung(20_000);
    await sql`update contacts set iban = 'DE02100100100006820102', bankverbindungen = '[]' where id = ${invoice.contactId}`;
    const ziel = { kind: "invoice" as const, invoiceId: invoice.id };
    const vorlage = (await bank.vonHandVorlage(ziel))!;
    expect(vorlage.counterpartyIban).toBe("");
    await bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto.id,
      bookingDate: "2026-10-07",
      amount: vorlage.amount,
      counterpartyName: vorlage.counterpartyName,
      purpose: vorlage.purpose,
      counterpartyIban: vorlage.counterpartyIban,
      ziel,
    });
    expect(await offen(invoice.id)).toBe(0);
  });

  it("keine Vorlage und kein Knopf für Rechnung und Beleg in fremder Währung", async () => {
    // Fremdwährung mit deutscher Umsatzsteuer geht nur bei Soll
    await firma("SKR03", "soll");
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xaa]), filename: "usd.jpg" });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Cloud Inc.",
        supplierUstId: "",
        invoiceNumber: "INV-9",
        documentDate: "2026-09-27",
        dueDate: null,
        category: "buero",
        payment: "bank",
        note: "",
        currency: "USD",
        exchangeRate: "1,0812",
        amounts: [{ taxRate: 1900, net: 0, tax: 0, originalNet: 10_000, originalTax: 1_900 }],
      }),
    );
    await documents.bookDocument(actor, id);
    const kunde = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Harbor Labs Inc.",
      strasse: "1 Main St",
      plz: "10001",
      ort: "New York",
      land: "US",
      email: "ap@harbor.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const entwurf = await invoices.createDraft(actor, {
      contactId: kunde.id,
      issueDate: "2026-09-01",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      currency: "USD",
      exchangeRate: "1,20",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 10_000, taxRate: 1900 }],
    });
    const invoice = await invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    for (const ziel of [
      { kind: "document" as const, documentId: id },
      { kind: "invoice" as const, invoiceId: invoice.id },
    ]) {
      expect(await bank.vonHandVorlage(ziel)).toBeNull();
      expect(await bank.zahlungVonHandMoeglich("inhaber", ziel)).toBe(false);
    }
  });

  it("der Knopf an Rechnung und Beleg: nur für den Inhaber, mit einem Konto für Umsätze von Hand und offenem Posten", async () => {
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'ist', 'SKR03')`;
    const ziel = { kind: "invoice" as const, invoiceId: (await rechnung()).id };
    // Ohne Bankkonto nicht; welche Konten Umsätze von Hand bekommen, prüft von-hand.test.ts
    expect(await bank.zahlungVonHandMoeglich("inhaber", ziel)).toBe(false);
    await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE45 1203 0000 1234 5678 90" });
    expect(await bank.zahlungVonHandMoeglich("inhaber", ziel)).toBe(true);
    expect(await bank.zahlungVonHandMoeglich("steuerberatung", ziel)).toBe(false);
    expect(await bank.zahlungVonHandMoeglich("inhaber", { kind: "document", documentId: await beleg("privat") })).toBe(false);
  });

  it("Teilzahlung lässt den Rest offen; derselbe Eintrag zweimal ordnet nicht doppelt zu", async () => {
    const konto = await firma();
    const invoice = await rechnung();
    const eintrag = {
      id: crypto.randomUUID(),
      bankAccountId: konto.id,
      bookingDate: "2026-10-07",
      amount: 10_000,
      counterpartyName: "Nordwerk Software GmbH",
      purpose: invoice.number ?? "",
      ziel: { kind: "invoice" as const, invoiceId: invoice.id },
    };
    const erst = await bank.umsatzEintragen(actor, eintrag);
    const nochmal = await bank.umsatzEintragen(actor, eintrag);
    expect(nochmal).toEqual(erst);
    expect(await offen(invoice.id)).toBe(13_800);
    // Ist: Umsatzsteuer nur auf den gezahlten Teil, im Monat der Zahlung (100,00 € × 19/119 = 15,97 €)
    expect((await vat.computeVatFigures({ year: 2026, month: 10 })).tax81).toBe(1_597);
    expect(await anzahl()).toEqual({ umsaetze: 1, eintraege: 1, zuordnungen: 1 });
    expect((await bank.vonHandVorlage({ kind: "invoice", invoiceId: invoice.id }))?.amount).toBe(13_800);
  });

  it("scheitert die Zuordnung, bleibt nichts stehen: Betrag über dem offenen Rest, falsche Richtung, nicht offenes Ziel", async () => {
    const konto = await firma();
    const invoice = await rechnung();
    const privat = await beleg("privat");
    const versuch = (amount: number, ziel: { kind: "invoice"; invoiceId: string } | { kind: "document"; documentId: string }) =>
      bank.umsatzEintragen(actor, { id: crypto.randomUUID(), bankAccountId: konto.id, bookingDate: "2026-10-07", amount, counterpartyName: "Test", ziel });
    await expect(versuch(30_000, { kind: "invoice", invoiceId: invoice.id })).rejects.toThrow(/nur noch über 238,00\s€ offen/);
    await expect(versuch(-23_800, { kind: "invoice", invoiceId: invoice.id })).rejects.toThrow(/Eingang/);
    await expect(versuch(-11_900, { kind: "document", documentId: privat })).rejects.toThrow(/nicht über das Geschäftskonto offen/);
    expect(await anzahl()).toEqual({ umsaetze: 0, eintraege: 0, zuordnungen: 0 });
    expect(await offen(invoice.id)).toBe(23_800);
  });

  it.each(FAELLE)("bezahlt Rechnung und Beleg beim Eintragen ($kontenrahmen, $versteuerung)", async ({ kontenrahmen, versteuerung, konten }) => {
    const konto = await firma(kontenrahmen, versteuerung);
    const invoice = await rechnung();
    const documentId = await beleg();
    for (const ziel of [
      { kind: "invoice", invoiceId: invoice.id },
      { kind: "document", documentId },
    ] as const) {
      const vorlage = (await bank.vonHandVorlage(ziel))!;
      await bank.umsatzEintragen(actor, {
        id: crypto.randomUUID(),
        bankAccountId: konto.id,
        bookingDate: ziel.kind === "invoice" ? "2026-10-07" : "2026-10-02",
        amount: vorlage.amount,
        counterpartyName: vorlage.counterpartyName,
        purpose: vorlage.purpose,
        counterpartyIban: vorlage.counterpartyIban,
        ziel,
      });
      expect(await bank.vonHandVorlage(ziel)).toBeNull();
    }

    const salden = Object.fromEntries(
      (await sql`select account, sum(debit - credit)::int as saldo from journal_lines group by account having sum(debit - credit) <> 0 order by 1`).map((r) => [
        r.account,
        r.saldo,
      ]),
    );
    expect(salden).toEqual({
      [konten.bank]: 11_900,
      [konten.ust]: -3_800,
      [konten.vorsteuer]: 1_900,
      [konten.erloes]: -20_000,
      [konten.buero]: 10_000,
    });
    // Ist-Versteuerung: Umsatzsteuer im Monat des eingetragenen Tags (§ 13 Abs. 1 Nr. 1 Buchst. b UStG), Soll im Monat der Leistung
    const september = await vat.computeVatFigures({ year: 2026, month: 9 });
    const oktober = await vat.computeVatFigures({ year: 2026, month: 10 });
    expect([september.tax81, oktober.tax81]).toEqual(versteuerung === "ist" ? [0, 3_800] : [3_800, 0]);
    // Vorsteuer im Monat des Belegs, auch bei Ist (§ 15 Abs. 1 Satz 1 Nr. 1 UStG), nicht am Tag der Zahlung
    expect([september.kz66, oktober.kz66]).toEqual([1_900, 0]);
    // EÜR nach Zu- und Abfluss (§ 11 EStG): am eingetragenen Tag
    const { monthly } = await reports.euerForYear(2026);
    expect([monthly.einnahmen[8], monthly.einnahmen[9], monthly.ausgaben[8], monthly.ausgaben[9]]).toEqual([0, 20_000, 0, 10_000]);
    expect(await offen(invoice.id)).toBe(0);
    expect((await bank.listAccounts()).find((k) => k.id === konto.id)).toMatchObject({ openCount: 0 });
  });
});
