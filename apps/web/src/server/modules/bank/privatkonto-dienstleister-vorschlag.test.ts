import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import { dkbCsv } from "./test-kontoauszug.ts";

/*
 * Was Haben zu einem Privatkonto beim Zahlungsdienstleister (#2864) vorschlägt und ohne Detailansicht bestätigen lässt: In der
 * Datei stehen dieselben Aufladungen und Erstattungen wie im betrieblichen Konto, also gelten dieselben Vorbehalte. Namen,
 * Kennungen und Beträge sind erfunden.
 */

const KOPF = "Date,Name,Type,Status,Currency,Gross,Fee,Net,Transaction ID";
const GIRO = "DE12 1203 0000 1234 5678 90";
const PAYPAL = "PayPal Europe S.a.r.l. et Cie S.C.A";
const BEIDE = ["zahlungsdienstleister", "privat"] as const;

describe.skipIf(!testDatabaseUrl)("Vorschläge zum Privatkonto beim Zahlungsdienstleister (Postgres, #2864)", () => {
  let bank: typeof import("./index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let documents: typeof import("../belege/documents.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    documents = await import("../belege/documents.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma() {
    await leeren(sql)`truncate audit_log, audit_chain, bank_private_marks, bank_opening_balances, import_sources, allocations, journal_lines, journal_entries,
      bank_transactions, bank_imports, bank_accounts, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, document_amounts,
      documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, kontenrahmen, versteuerung)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'DE02120300000000202051', 'SKR03', 'ist')`;
  }

  async function paypal(purpose: (typeof BEIDE)[number], ...zeilen: string[]) {
    const { id } = await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" });
    if (purpose === "privat") await bank.updateAccount(actor, { id, name: "PayPal", purpose });
    if (zeilen.length > 0) await bank.importStatement(actor, { bytes: new TextEncoder().encode([KOPF, ...zeilen].join("\n")), filename: "paypal.csv" }, id);
    return id;
  }

  async function umsatz(bankAccountId: string, amount: number) {
    const rows = await sql<{ id: string }[]>`select id from bank_transactions where bank_account_id = ${bankAccountId} and amount = ${amount}`;
    expect(rows).toHaveLength(1);
    return rows[0]!.id;
  }

  /** Was die Umsatzliste an diesem Umsatz zum Bestätigen anbietet */
  async function bestaetigung(id: string) {
    const liste = await bank.umsatzauswahl(await bank.listAccounts(), "offen", { text: "" }, { feld: "datum", richtung: "ab" });
    return liste.find((u) => u.id === id)!.bestaetigung;
  }

  /** Offene Rechnung über 119,00 € */
  async function rechnung() {
    const adresse = { strasse: "Beispielweg 3", plz: "20457", ort: "Hamburg", land: "DE", email: "buchhaltung@example.com" };
    const leer = { kundennummer: "", ustId: "", iban: "", leitwegId: "", defaultFormat: null };
    const kunde = await contacts.createContact(actor, { ...leer, ...adresse, name: "Kundin Beispiel" });
    const lines = [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_00, taxRate: 1900 as const }];
    const defaults = await invoices.newDraftDefaults("2026-10-02");
    const draft = await invoices.createDraft(actor, { ...defaults, contactId: kunde.id, format: "zugferd", lines });
    await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  /** Gebuchter Beleg über 23,80 € */
  async function beleg() {
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 28, 64]), filename: "beleg.jpg" });
    const angaben = { supplierName: "Softwarehaus Beispiel", supplierUstId: "", invoiceNumber: "S-1", documentDate: "2026-10-06", dueDate: null, note: "" };
    const amounts = [{ taxRate: 1900, net: 20_00, tax: 3_80 }];
    await documents.updateDocument(actor, id, mitKontierung({ ...angaben, category: "software", payment: "bank", amounts }));
    await documents.bookDocument(actor, id);
    return id;
  }

  it.each(BEIDE)("%s: Eine eigene Aufladung ist nicht allein wegen des Betrags als Rechnung bestätigbar", async (purpose) => {
    await firma();
    const konto = await paypal(purpose, "2026-10-05,,Bank Deposit to PP Account,Completed,EUR,119.00,0.00,119.00,AUFLADUNG-1");
    await rechnung();
    expect(await bestaetigung(await umsatz(konto, 119_00))).toBeNull();
  });

  it.each([
    ["zahlungsdienstleister", "geldtransit"],
    ["privat", "privat"],
  ] as const)("%s: Die Bank bietet den Ausgleich eines Einkaufs nicht noch einmal als Aufwand an", async (purpose, vorschlag) => {
    await firma();
    const auszug = dkbCsv(
      [
        ["08.08.26", PAYPAL, "Ihr Einkauf August", "-11,90"],
        ["08.09.26", PAYPAL, "Ihr Einkauf September", "-11,91"],
        ["08.10.26", PAYPAL, "Ihr Einkauf Oktober", "-23,80"],
      ],
      GIRO,
    );
    const { accountId: giro } = await bank.importStatement(actor, auszug, null);
    // Zweimal direkt als Software gebucht: Ohne die Regel zum Kontozweck schlüge Haben das Gelernte vor
    for (const amount of [-11_90, -11_91])
      await bank.allocate(actor, { kind: "kategorie", transactionId: await umsatz(giro, amount), amount, kategorie: { kategorie: "software", steuersatz: 0 } });
    const abbuchung = await umsatz(giro, -23_80);
    expect((await bestaetigung(abbuchung))?.text).toMatch(/Software/);

    const konto = await paypal(
      purpose,
      "2026-10-06,Softwarehaus Beispiel,Express Checkout Payment,Completed,EUR,-23.80,0.00,-23.80,SOFTWARE-1",
      "2026-10-07,,Bank Deposit to PP Account,Completed,EUR,23.80,0.00,23.80,GUTSCHRIFT-1",
    );
    await bank.allocate(actor, { kind: "document", transactionId: await umsatz(konto, -23_80), documentId: await beleg(), amount: -23_80 });

    expect((await bank.transactionDetail(abbuchung))!.direct).toMatchObject({ kind: vorschlag });
    expect(await bestaetigung(abbuchung)).toBeNull();
  });

  it("nennt eine fremde Zahlung auf dem privaten PayPal-Konto nicht als Gegenbuchung zur Auszahlung von Stripe", async () => {
    await firma();
    await paypal("privat", "2026-10-07,Freund Beispiel,Mobile Payment,Completed,EUR,100.00,0.00,100.00,FREUND-1");
    const { id: stripe } = await bank.createProviderAccount(actor, { name: "Stripe", provider: "stripe" });
    const zahlung = { bookingDate: "2026-10-06", amount: -100_00, counterpartyName: "Stripe", purpose: "Auszahlung" };
    const { transactionId } = await bank.umsatzEintragen(actor, { id: crypto.randomUUID(), bankAccountId: stripe, ...zahlung });
    const direct = (await bank.transactionDetail(transactionId))!.direct as { kind: string; counterpart?: unknown };
    expect(direct).toMatchObject({ kind: "geldtransit" });
    expect(direct.counterpart ?? null).toBeNull();
  });

  it.each([
    ["zahlungsdienstleister", 1],
    ["privat", 0],
  ] as const)("%s: Zur Abbuchung auf dem Geschäftskonto stehen %i Gegenbuchungen zur freien Wahl", async (purpose, anzahl) => {
    await firma();
    const { accountId: giro } = await bank.importStatement(actor, dkbCsv([["08.10.26", PAYPAL, "Guthaben", "-50,00"]], GIRO), null);
    const konto = await paypal(purpose, "2026-10-07,,Bank Deposit to PP Account,Completed,EUR,50.00,0.00,50.00,AUFLADUNG-2");
    // Zwischen Geschäfts- und Privatkonto gibt es keinen Geldtransit, dort bucht die Abbuchung als „Privat“
    expect(await bank.freieGegenbuchungen(await umsatz(giro, -50_00))).toHaveLength(anzahl);
    expect(await bank.freieGegenbuchungen(await umsatz(konto, 50_00))).toHaveLength(anzahl);
  });

  it.each([
    ["zahlungsdienstleister", "geldtransit"],
    ["privat", "privat"],
  ] as const)("%s: Nennt die Bank PayPal nur über die Referenz, schlägt Haben „%s“ vor", async (purpose, kind) => {
    await firma();
    const auszug = dkbCsv([["08.10.26", "Softwarehaus Beispiel", "Einkauf EREF: 1000000000011", "-23,80"]], GIRO);
    const { accountId: giro } = await bank.importStatement(actor, auszug, null);
    const vorschlag = async () => (await bank.transactionDetail(await umsatz(giro, -23_80)))!.direct;
    const konto = await paypal(purpose);
    expect(await vorschlag()).toBeNull();
    // Die Referenz der Lastschrift liefert nur der Abruf über die API, keine Datei
    const [abruf] = await sql<{ id: string }[]>`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto}, 'abruf', 'abruf-1', 'paypal', 1, 0) returning id`;
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, end_to_end_id, dedup_hash)
      values (${konto}, ${abruf!.id}, '2026-10-07', 2380, '', 'Bank Deposit to PP Account', '1000000000011', 'aufladung-3')`;
    expect(await vorschlag()).toMatchObject({ kind });
  });

  it.each(["googleplay", "appstore"] as const)("%s: kein Privatkonto, denn dort gibt es nur Erlöse des Betriebs und keinen Import", async (provider) => {
    await firma();
    const { id } = await bank.createProviderAccount(actor, { name: "Store", provider });
    await expect(bank.updateAccount(actor, { id, name: "Store", purpose: "privat" })).rejects.toThrow(/bleibt betrieblich/);
    await bank.updateAccount(actor, { id, name: "Store neu" });
    expect((await bank.listAccounts()).find((a) => a.id === id)).toMatchObject({ name: "Store neu", purpose: "zahlungsdienstleister" });
  });

  it.each(BEIDE)("%s: Eine externe Quelle für das Konto gilt als Dienstleister, nicht als Bank", async (purpose) => {
    await firma();
    const konto = await paypal(purpose);
    await bank.addExternalSource(actor, { accountId: konto, provider: "beispiel", externalAccountId: "konto-1", cutoverDate: "2026-10-01" });
    expect(await sql`select account_kind from import_sources`).toEqual([{ account_kind: "psp" }]);
  });
});
