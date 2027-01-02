import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import { dkbCsv } from "./test-kontoauszug.ts";

/*
 * Privatkonto bei einem Zahlungsdienstleister (#2864): Läuft über ein PayPal-Konto auch Privates, führt Haben kein
 * Verrechnungskonto dafür. Geschäftsvorfälle buchen wie auf jedem Privatkonto gegen Entnahme (SKR03 1800, SKR04 2100) oder
 * Einlage (1890, 2180), der Rest bekommt „Privat, kein Betriebsvorgang“. Namen, Kennungen und Beträge sind erfunden.
 */

/** Eine Kundenzahlung über 119,00 € mit 2,61 € Gebühr, ein betrieblicher und ein privater Einkauf, den die Bank ausgleicht */
const DATEI = new TextEncoder().encode(
  [
    "Date,Name,Type,Status,Currency,Gross,Fee,Net,Transaction ID",
    "2026-10-05,Kundin Beispiel,Website Payment,Completed,EUR,119.00,-2.61,116.39,EINGANG-1",
    "2026-10-06,Softwarehaus Beispiel,Express Checkout Payment,Completed,EUR,-23.80,0.00,-23.80,SOFTWARE-1",
    "2026-10-07,Blumen Beispiel,Express Checkout Payment,Completed,EUR,-34.90,0.00,-34.90,BLUMEN-1",
    "2026-10-07,,Bank Deposit to PP Account,Completed,EUR,34.90,0.00,34.90,GUTSCHRIFT-1",
  ].join("\n"),
);

const VARIANTEN = [
  ["SKR03", "ist", { forderung: "1400", verbindlichkeit: "1600", gebuehr: "4970", entnahme: "1800", einlage: "1890", bank: "1200" }],
  ["SKR04", "soll", { forderung: "1200", verbindlichkeit: "3300", gebuehr: "6855", entnahme: "2100", einlage: "2180", bank: "1800" }],
] as const;

describe.skipIf(!testDatabaseUrl)("Privatkonto bei einem Zahlungsdienstleister (Postgres, #2864)", () => {
  let bank: typeof import("./index.ts");
  let privat: typeof import("./privat.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let documents: typeof import("../belege/documents.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    privat = await import("./privat.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    documents = await import("../belege/documents.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  /** Firma und ein PayPal-Konto mit den vier Bewegungen, wie es heute entsteht: als Zahlungsdienstleister */
  async function stand(kontenrahmen: "SKR03" | "SKR04" = "SKR03", versteuerung: "ist" | "soll" = "ist") {
    await leeren(
      sql,
    )`truncate audit_log, audit_chain, bank_private_marks, bank_opening_balances, allocations, journal_lines, journal_entries, bank_transactions,
      bank_imports, bank_accounts, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, document_amounts, documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, kontenrahmen, versteuerung)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'DE02120300000000202051', ${kontenrahmen}, ${versteuerung})`;
    const { id } = await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" });
    await bank.importStatement(actor, { bytes: DATEI, filename: "paypal.csv" }, id);
    return id;
  }

  const zweck = (id: string, purpose: "privat" | "zahlungsdienstleister" | "geschaeft") => bank.updateAccount(actor, { id, name: "PayPal", purpose });
  const konto = async (id: string) => (await bank.listAccounts()).find((a) => a.id === id)!;

  async function umsatz(bankAccountId: string, amount: number) {
    const rows = await sql<{ id: string }[]>`select id from bank_transactions where bank_account_id = ${bankAccountId} and amount = ${amount}`;
    expect(rows).toHaveLength(1);
    return rows[0]!.id;
  }

  /** Buchungszeilen zu einer Zuordnung: Konto und Saldo (Soll positiv) */
  async function zeilen(transactionId: string) {
    const rows = await sql<{ account: string; saldo: number }[]>`
      select l.account, sum(l.debit - l.credit)::int as saldo from journal_lines l
      join journal_entries e on e.id = l.entry_id join allocations a on a.id = e.source_id
      where e.source_type = 'allocation' and a.transaction_id = ${transactionId} group by l.account`;
    return Object.fromEntries(rows.map((r) => [r.account, r.saldo]));
  }

  async function rechnung() {
    const kunde = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Kundin Beispiel",
      strasse: "Beispielweg 3",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "buchhaltung@example.com",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const defaults = await invoices.newDraftDefaults("2026-10-02");
    const lines = [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_00, taxRate: 1900 as const }];
    const draft = await invoices.createDraft(actor, { ...defaults, contactId: kunde.id, format: "zugferd", lines });
    return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  async function beleg() {
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 28, 64]), filename: "beleg.jpg" });
    const angaben = { supplierName: "Softwarehaus Beispiel", supplierUstId: "", invoiceNumber: "S-1", documentDate: "2026-10-06", dueDate: null, note: "" };
    const amounts = [{ taxRate: 1900, net: 20_00, tax: 3_80 }];
    await documents.updateDocument(actor, id, mitKontierung({ ...angaben, category: "software", payment: "bank", amounts }));
    await documents.bookDocument(actor, id);
    return id;
  }

  it.each(VARIANTEN)("%s, %s: Rechnung und Gebühr buchen gegen Entnahme und Einlage, ein Beleg gegen die Einlage", async (kr, art, k) => {
    const paypal = await stand(kr, art);
    await zweck(paypal, "privat");
    const [eingang, gebuehr, software] = [await umsatz(paypal, 119_00), await umsatz(paypal, -2_61), await umsatz(paypal, -23_80)];
    const [{ id: invoiceId }, documentId] = [await rechnung(), await beleg()];

    await bank.allocate(actor, { kind: "invoice", transactionId: eingang, invoiceId, amount: 119_00 });
    await bank.allocate(actor, { kind: "gebuehren", transactionId: gebuehr, amount: -2_61 });
    await bank.allocate(actor, { kind: "document", transactionId: software, documentId, amount: -23_80 });

    expect(await zeilen(eingang)).toMatchObject({ [k.entnahme]: 119_00, [k.forderung]: -119_00 });
    expect(await zeilen(gebuehr)).toEqual({ [k.gebuehr]: 2_61, [k.einlage]: -2_61 });
    expect(await zeilen(software)).toMatchObject({ [k.verbindlichkeit]: 23_80, [k.einlage]: -23_80 });
    // Weder die Bank noch ein Verrechnungskonto des Dienstleisters trägt eine Zeile
    expect(await sql`select account from journal_lines where account in (${k.bank}, '1361', '1461')`).toHaveLength(0);
  });

  it("in der GmbH bucht die Gebühr gegen das Gesellschafter-Verrechnungskonto", async () => {
    const paypal = await stand("SKR03", "soll");
    await sql`update company set rechtsform = 'gmbh'`;
    await zweck(paypal, "privat");
    const gebuehr = await umsatz(paypal, -2_61);

    await bank.allocate(actor, { kind: "gebuehren", transactionId: gebuehr, amount: -2_61 });

    expect(await zeilen(gebuehr)).toEqual({ "4970": 2_61, "0730": -2_61 });
  });

  it("zeigt kein Guthaben, meldet nichts als überfällig und nimmt Privates ohne Buchung aus den offenen Umsätzen", async () => {
    const paypal = await stand();
    expect(await konto(paypal)).toMatchObject({ ledgerIndex: 1, providerBalance: 92_59, staleOpenCount: 5, openCount: 4 });

    await zweck(paypal, "privat");
    expect(await konto(paypal)).toMatchObject({
      purpose: "privat",
      provider: "paypal",
      ledgerIndex: null,
      providerBalance: null,
      anfangsbestandMoeglich: false,
      staleOpenCount: 0,
      openCount: 5,
    });

    for (const amount of [-34_90, 34_90]) await privat.markierePrivat(actor, await umsatz(paypal, amount));
    expect(await konto(paypal)).toMatchObject({ openCount: 3, privateCount: 2 });
    expect(await sql`select id from journal_entries`).toHaveLength(0);
  });

  it("nennt beim Ausschließen den teilweise zugeordneten PayPal-Umsatz, auch wenn „Zugeordnet“ leer ist (#4468)", async () => {
    const paypal = await stand();
    const id = await umsatz(paypal, -23_80);
    await bank.allocate(actor, { kind: "gebuehren", transactionId: id, amount: -5_00 });
    expect(await bank.listTransactions(paypal, "zugeordnet", "")).toEqual([]);
    expect(await bank.listTransactions(paypal, "offen", "")).toContainEqual(expect.objectContaining({ id, open: -18_80 }));

    const grund = await bank.excludeBlocker(paypal);
    expect(grund).toContain("06.10.2026");
    expect(grund).toContain("Softwarehaus Beispiel");
    expect(grund).toMatch(/-23,80\s€/);
    await expect(bank.excludeAccount(actor, paypal)).rejects.toThrow(grund!);

    const [zeile] = await sql<{ id: string }[]>`select id from allocations where transaction_id = ${id}`;
    await bank.reverseAllocation(actor, zeile!.id);
    expect(await bank.excludeBlocker(paypal)).toBeNull();
    await bank.excludeAccount(actor, paypal);
  });

  it("legt PayPal vor dem ersten Import privat an, ohne ein Sachkonto zu belegen (#4468)", async () => {
    await stand();
    const privatkonto = await bank.createProviderAccount(actor, { name: "Mein PayPal", provider: "paypal", purpose: "privat" });
    expect(privatkonto).toMatchObject({ provider: "paypal", purpose: "privat", ledgerIndex: null, bankLedgerIndex: null });
    await bank.importStatement(actor, { bytes: DATEI, filename: "paypal.csv" }, privatkonto.id);
    expect(await konto(privatkonto.id)).toMatchObject({ purpose: "privat", openCount: 5 });
    const stripe = await bank.createProviderAccount(actor, { name: "Stripe", provider: "stripe" });
    expect(stripe).toMatchObject({ purpose: "zahlungsdienstleister", ledgerIndex: 2 });
  });

  it("lehnt private Store-Konten und ein Bank-Sachkonto am privaten PayPal-Konto schon beim Anlegen ab (#4468)", async () => {
    await stand();
    for (const provider of ["appstore", "googleplay"] as const) {
      await expect(bank.createProviderAccount(actor, { name: provider, provider, purpose: "privat" })).rejects.toThrow(/betrieblich/);
    }
    await expect(bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal", purpose: "privat", bankLedgerIndex: 2 })).rejects.toThrow(/Sachkonto/);
  });

  it("wechselt frei hin und zurück, solange nichts zugeordnet war, und vergibt wieder ein Verrechnungskonto", async () => {
    const paypal = await stand();
    await zweck(paypal, "privat");
    const { ledgerIndex } = await bank.createProviderAccount(actor, { name: "Stripe", provider: "stripe" });
    expect(ledgerIndex).toBe(1);
    await zweck(paypal, "zahlungsdienstleister");
    expect(await konto(paypal)).toMatchObject({ purpose: "zahlungsdienstleister", ledgerIndex: 2 });
  });

  it("lehnt den Wechsel ab, sobald ein Umsatz zugeordnet war oder es einen Anfangsbestand gibt", async () => {
    const paypal = await stand();
    const gebuehr = await umsatz(paypal, -2_61);
    await bank.allocate(actor, { kind: "gebuehren", transactionId: gebuehr, amount: -2_61 });
    await expect(zweck(paypal, "privat")).rejects.toThrow(/neues Konto beim selben Anbieter/);
    const [zeile] = await sql<{ id: string }[]>`select id from allocations where transaction_id = ${gebuehr}`;
    await bank.reverseAllocation(actor, zeile!.id);
    // Auch aufgehoben stehen Buchung und Gegenzeile auf dem Verrechnungskonto
    await expect(zweck(paypal, "privat")).rejects.toThrow(/neues Konto beim selben Anbieter/);

    const zweites = await stand();
    await bank.updateAccount(actor, { id: zweites, name: "PayPal", anfangsbestand: { stichtag: "2026-09-30", betrag: 10_00 } });
    await expect(zweck(zweites, "privat")).rejects.toThrow(/Anfangsbestand/);
  });

  it("hält den Zweck eines gebuchten Privatkontos auch in der Datenbank fest", async () => {
    const paypal = await stand();
    await zweck(paypal, "privat");
    await bank.allocate(actor, { kind: "gebuehren", transactionId: await umsatz(paypal, -2_61), amount: -2_61 });
    await expect(zweck(paypal, "zahlungsdienstleister")).rejects.toThrow(/neues Konto beim selben Anbieter/);
    // Ohne Nummer im Verrechnungskonto änderte sich keine der Spalten, an denen das Sachkonto sonst hängt
    for (const nummer of [null, 1])
      await expect(sql`update bank_accounts set purpose = 'zahlungsdienstleister', ledger_index = ${nummer} where id = ${paypal}`).rejects.toThrow(
        /Sachkonto ist fest/,
      );
    await bank.updateAccount(actor, { id: paypal, name: "PayPal gemischt", purpose: "privat" });
    expect(await konto(paypal)).toMatchObject({ name: "PayPal gemischt", purpose: "privat" });
  });

  it("der Weg mit schon gebuchten Umsätzen: aufheben, ausschließen, neues Privatkonto, dieselbe Datei noch einmal", async () => {
    const alt = await stand();
    const gebuehr = await umsatz(alt, -2_61);
    await bank.allocate(actor, { kind: "gebuehren", transactionId: gebuehr, amount: -2_61 });
    const [zeile] = await sql<{ id: string }[]>`select id from allocations where transaction_id = ${gebuehr}`;
    await bank.reverseAllocation(actor, zeile!.id);
    await bank.excludeAccount(actor, alt);

    const { id: neu } = await bank.createProviderAccount(actor, { name: "PayPal privat", provider: "paypal" });
    await zweck(neu, "privat");
    expect(await bank.importStatement(actor, { bytes: DATEI, filename: "paypal.csv" }, neu)).toMatchObject({ added: 5, skipped: 0 });
    expect((await bank.listAccounts()).map((a) => a.id)).toEqual([neu]);
  });

  it("kennt am Anbieterkonto nur die beiden Zwecke, am Bankkonto nie „Zahlungsdienstleister“, auch in der Datenbank", async () => {
    const paypal = await stand();
    await expect(zweck(paypal, "geschaeft")).rejects.toThrow(/entweder Zahlungsdienstleister oder Privatkonto/);
    const { accountId } = await bank.importStatement(actor, dkbCsv([["01.10.26", "Kunde A", "Rechnung", "10,00"]], "DE12 1203 0000 1234 5678 90"), null);
    await expect(zweck(accountId, "zahlungsdienstleister")).rejects.toThrow(/leg dafür ein eigenes Konto an/);
    await expect(sql`update bank_accounts set purpose = 'geschaeft', ledger_index = null where id = ${paypal}`).rejects.toThrow(/bank_accounts_provider/);
    // Ein Privatkonto ohne Verrechnungskonto, aber mit Nummer: Die Zeilen stünden sonst auf einem Konto, das keins ist
    await expect(sql`update bank_accounts set purpose = 'privat' where id = ${paypal}`).rejects.toThrow(/bank_accounts_provider/);
  });

  it("hat keine Automatik und keinen Zinsertrag; Geldtransit und Privat gibt es dort nicht", async () => {
    const paypal = await stand();
    await bank.updateAccount(actor, { id: paypal, name: "PayPal", autoAllocationEnabled: true, autoFeeBookingEnabled: true });
    await zweck(paypal, "privat");
    expect(await konto(paypal)).toMatchObject({ autoAllocationEnabled: false, autoFeeBookingEnabled: false });
    await expect(bank.updateAccount(actor, { id: paypal, name: "PayPal", autoFeeBookingEnabled: true })).rejects.toThrow(/PayPal-Konto/);
    const gutschrift = await umsatz(paypal, 34_90);
    for (const kind of ["zinsertrag", "geldtransit", "privat"] as const)
      await expect(bank.allocate(actor, { kind, transactionId: gutschrift, amount: 34_90 }), kind).rejects.toThrow(/privaten Konto/);
  });

  it("schlägt auf dem Geschäftskonto „Privat“ statt Geldtransit vor und bucht die Abbuchung als Entnahme", async () => {
    const paypal = await stand();
    const auszug = dkbCsv(
      [
        ["08.10.26", "PayPal Europe S.a.r.l. et Cie S.C.A", "Ihr Einkauf bei Blumen Beispiel", "-34,90"],
        ["09.10.26", "PayPal Europe S.a.r.l. et Cie S.C.A", "Ihr Einkauf ohne Umsatz in Haben", "-7,77"],
      ],
      "DE12 1203 0000 1234 5678 90",
    );
    const { accountId: giro } = await bank.importStatement(actor, auszug, null);
    const [blumen, unbekannt] = [await umsatz(giro, -34_90), await umsatz(giro, -7_77)];
    expect((await bank.transactionDetail(blumen))!.direct).toMatchObject({ kind: "geldtransit" });

    await zweck(paypal, "privat");
    const vorschlag = { kind: "privat", reasons: ["Gegenbuchung auf deinem Privatkonto PayPal"] };
    expect((await bank.transactionDetail(blumen))!.direct).toMatchObject(vorschlag);
    // Die Reihenfolge ist egal: Der Vorschlag bleibt, wenn die Gegenbuchung schon als privat gekennzeichnet ist
    await privat.markierePrivat(actor, await umsatz(paypal, 34_90));
    expect((await bank.transactionDetail(blumen))!.direct).toMatchObject(vorschlag);
    // Ohne Gegenbuchung auf dem Privatkonto rät Haben nicht: Es könnte ein anderes PayPal-Konto sein
    expect((await bank.transactionDetail(unbekannt))!.direct).toBeNull();

    await bank.allocate(actor, { kind: "privat", transactionId: blumen, amount: -34_90 });
    expect(await zeilen(blumen)).toEqual({ "1800": 34_90, "1200": -34_90 });
  });

  it("lehnt einen Geldtransit zwischen Geschäftskonto und privatem PayPal-Konto ab", async () => {
    const paypal = await stand();
    await zweck(paypal, "privat");
    const auszug = dkbCsv([["08.10.26", "PayPal Europe S.a.r.l. et Cie S.C.A", "Ihr Einkauf", "-34,90"]], "DE12 1203 0000 1234 5678 90");
    const { accountId: giro } = await bank.importStatement(actor, auszug, null);
    const paar = { transactionId: await umsatz(giro, -34_90), counterpartId: await umsatz(paypal, 34_90) };
    await expect(bank.allocateTransfer(actor, paar)).rejects.toThrow(/privaten Konto/);
    expect(await sql`select id from journal_entries`).toHaveLength(0);
  });
});
