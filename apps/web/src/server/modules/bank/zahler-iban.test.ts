import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { dkbCsv } from "./test-auszuege.ts";

const HAUSBANK = "DE75512108001245126199";
const ZWEITE = "DE02120300000000202051";
const FREMD = "DE44500105175407324931";
const ZWEITKONTO = "DE02100100100006820101";

/*
 * Zahlungseingang von einer Bankverbindung, die der Kontakt des Kunden kennt oder nicht kennt (#915): „IBAN bekannt vom
 * Kontakt“ im Bankabgleich und „Im Kontakt speichern“ an der Zuordnung.
 */
describe.skipIf(!testDatabaseUrl)("Zahlung von einer weiteren Bankverbindung des Kunden (Postgres, #915)", () => {
  let bank: typeof import("./index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate write_offs, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company, vat_returns, annual_submissions, year_closings cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'soll', 'SKR03', 14)`;
  });

  const kunde = (angaben: Partial<Parameters<typeof contacts.createContact>[1]> = {}) =>
    contacts.createContact(actor, {
      kundennummer: "",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "buchhaltung@nordwerk.example",
      ustId: "",
      iban: HAUSBANK,
      leitwegId: "",
      defaultFormat: null,
      ...angaben,
    });

  /** Festgeschriebene Rechnung über 595,00 € */
  async function rechnung(contactId: string, factoring = false) {
    const draft = await invoices.createDraft(actor, {
      ...(await invoices.newDraftDefaults("2026-09-25")),
      contactId,
      skonto: [],
      ...(factoring ? { factoring: { name: "Musterfactor GmbH", iban: FREMD, notice: "Forderung abgetreten an die Musterfactor GmbH." } } : {}),
      lines: [{ description: "Abo Oktober", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }],
    });
    return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  /** Zahlungseingang über 595,00 € von dieser IBAN, noch offen */
  async function eingang(iban: string, betrag = "595,00") {
    await bank.importStatement(actor, dkbCsv([["06.10.26", "Nordwerk Software GmbH", `Zahlung ${iban.slice(-4)}`, betrag, iban]]), null);
    const [row] = await sql<{ id: string }[]>`select id from bank_transactions where counterparty_iban = ${iban} order by created_at desc limit 1`;
    return row!.id;
  }

  /** Eingang von dieser IBAN, der Rechnung zugeordnet */
  async function bezahlt(invoiceId: string, iban: string) {
    const transactionId = await eingang(iban);
    await bank.allocate(actor, { transactionId, kind: "invoice", invoiceId, amount: 595_00 });
    return transactionId;
  }

  const angebot = async (transactionId: string) => (await bank.transactionDetail(transactionId))!.zahlerIban;
  /** Der Kontakt, wie ihn die Person im Dialog sieht */
  const stand = async (id: string) => ({ id, version: (await contacts.getContact(id))!.contact.version });
  const kontakt = async (id: string) => (await sql`select iban, bankverbindungen from contacts where id = ${id}`)[0];

  it.each([
    ["die bevorzugte", HAUSBANK, true],
    ["eine weitere", ZWEITE, true],
    ["eine deaktivierte", ZWEITKONTO, false],
  ])("„IBAN bekannt vom Kontakt“: %s", async (_, iban, bekannt) => {
    const { id } = await kunde({
      iban: undefined,
      bankverbindungen: [{ iban: HAUSBANK, bevorzugt: true }, { iban: ZWEITE }, { iban: ZWEITKONTO, aktiv: false }],
    });
    await rechnung(id);
    const [vorschlag] = (await bank.transactionDetail(await eingang(iban)))!.suggestions;
    expect(vorschlag!.reasons.includes("IBAN bekannt vom Kontakt")).toBe(bekannt);
  });

  it("Zahlung von unbekannter IBAN: Sie kommt nicht still dazu, lässt sich aber als weitere speichern", async () => {
    const { id, name } = await kunde();
    const tx = await bezahlt((await rechnung(id)).id, ZWEITE);
    expect(await kontakt(id)).toMatchObject({ iban: HAUSBANK, bankverbindungen: [{ iban: HAUSBANK }] });
    expect(await angebot(tx)).toMatchObject({ iban: ZWEITE, kontoinhaber: "Nordwerk Software GmbH", contactId: id, contactName: name });

    await bank.saveZahlerIban(actor, tx, await stand(id), { iban: ZWEITE, bezeichnung: "Zweitkonto", kontoinhaber: "Nordwerk Software GmbH" });
    expect(await kontakt(id)).toMatchObject({
      iban: HAUSBANK,
      bankverbindungen: [
        { iban: HAUSBANK, bevorzugt: true },
        { iban: ZWEITE, bezeichnung: "Zweitkonto", kontoinhaber: "Nordwerk Software GmbH", bevorzugt: false, aktiv: true },
      ],
    });
    expect(await angebot(tx)).toBeNull();
  });

  it("als bevorzugte: Die IBAN steht danach in iban, die bisherige bleibt als weitere", async () => {
    const { id } = await kunde();
    const tx = await bezahlt((await rechnung(id)).id, ZWEITE);
    await bank.saveZahlerIban(actor, tx, await stand(id), { iban: ZWEITE, bevorzugt: true });
    expect(await kontakt(id)).toMatchObject({
      iban: ZWEITE,
      bankverbindungen: [
        { iban: HAUSBANK, bevorzugt: false },
        { iban: ZWEITE, bevorzugt: true },
      ],
    });
  });

  it("erste Zahlung bei einem Kontakt ohne Bankverbindung merkt Haben wie bisher selbst", async () => {
    const { id } = await kunde({ iban: "" });
    const tx = await bezahlt((await rechnung(id)).id, ZWEITE);
    expect(await kontakt(id)).toMatchObject({ iban: ZWEITE, bankverbindungen: [{ iban: ZWEITE, bevorzugt: true, aktiv: true }] });
    expect(await angebot(tx)).toBeNull();
  });

  it("hat der Kontakt nur eine deaktivierte, kommt auch beim Zahlungseingang keine still dazu", async () => {
    const { id } = await kunde({ iban: undefined, bankverbindungen: [{ iban: HAUSBANK, aktiv: false }] });
    const tx = await bezahlt((await rechnung(id)).id, HAUSBANK);
    expect(await kontakt(id)).toMatchObject({ iban: "", bankverbindungen: [{ iban: HAUSBANK, aktiv: false }] });
    expect(await angebot(tx)).toMatchObject({ iban: HAUSBANK, bankverbindungen: [{ iban: HAUSBANK, aktiv: false }] });
  });

  it("kein Angebot am offenen Umsatz und nach dem Aufheben der Zuordnung", async () => {
    const { id } = await kunde();
    const tx = await bezahlt((await rechnung(id)).id, ZWEITE);
    const [zuordnung] = await sql<{ id: string }[]>`select id from allocations`;
    await bank.reverseAllocation(actor, zuordnung!.id, "2026-10-07");
    expect(await angebot(tx)).toBeNull();
    await expect(bank.saveZahlerIban(actor, tx, await stand(id), { iban: ZWEITE })).rejects.toThrow("haben sich geändert");
  });

  it("kein Angebot bei einem Sammelkontakt, bei abgetretener Forderung und von einem eigenen Konto", async () => {
    const sammel = await kunde({ name: "Laufkundschaft", isSammelkontakt: true });
    expect(await angebot(await bezahlt((await rechnung(sammel.id)).id, ZWEITE))).toBeNull();
    const { id } = await kunde();
    expect(await angebot(await bezahlt((await rechnung(id, true)).id, FREMD))).toBeNull();
    await bank.createAccount(actor, { name: "Rücklage", iban: ZWEITKONTO });
    expect(await angebot(await bezahlt((await rechnung(id)).id, ZWEITKONTO))).toBeNull();
  });

  it("gespeichert wird nur in den Kontakt, den die Person gesehen hat", async () => {
    const { id } = await kunde();
    const anderer = await kunde({ name: "Ganz Andere GmbH" });
    const tx = await bezahlt((await rechnung(id)).id, ZWEITE);
    await expect(bank.saveZahlerIban(actor, tx, await stand(anderer.id), { iban: ZWEITE })).rejects.toThrow("haben sich geändert");
    for (const einer of [id, anderer.id]) expect(await kontakt(einer)).toMatchObject({ bankverbindungen: [{ iban: HAUSBANK }] });
  });

  it("gespeichert wird nur in den Stand, den die Person gesehen hat", async () => {
    const { id } = await kunde();
    const tx = await bezahlt((await rechnung(id)).id, ZWEITE);
    const { iban, contactId, contactVersion } = (await angebot(tx))!;
    await sql`update contacts set ort = 'Bremen', version = version + 1 where id = ${id}`;
    await expect(bank.saveZahlerIban(actor, tx, { id: contactId, version: contactVersion }, { iban })).rejects.toThrow("zwischenzeitlich geändert");
    expect(await kontakt(id)).toMatchObject({ bankverbindungen: [{ iban: HAUSBANK }] });
  });

  it("gespeichert wird nur die IBAN dieser Zahlung", async () => {
    const { id } = await kunde();
    const tx = await bezahlt((await rechnung(id)).id, ZWEITE);
    await expect(bank.saveZahlerIban(actor, tx, await stand(id), { iban: FREMD, bevorzugt: true })).rejects.toThrow("haben sich geändert");
    expect(await kontakt(id)).toMatchObject({ iban: HAUSBANK, bankverbindungen: [{ iban: HAUSBANK }] });
  });
});
