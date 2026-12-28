import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import { dkbCsv } from "./test-auszuege.ts";

const HAUSBANK = "DE75512108001245126199";
const FACTORING = "DE44500105175407324931";
const SCHWEIZ = "CH9300762011623852957";

/* Wo im Bankmodul außer SEPA-Datei und Entscheidung am Beleg eine weitere Bankverbindung des Kontakts zählt */
describe.skipIf(!testDatabaseUrl)("Weitere Bankverbindungen des Kontakts im Bankabgleich und GiroCode (Postgres, #915)", () => {
  let bank: typeof import("./index.ts");
  let belege: typeof import("../belege/index.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  let konto: string;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    belege = await import("../belege/index.ts");
    rechnungen = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate document_iban_decisions, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      document_amounts, documents, recurring_documents, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'ist', 'SKR03', 14)`;
    const [row] = await sql<{ id: string }[]>`insert into bank_accounts (name, iban, purpose)
      values ('Girokonto', 'DE02120300000000202051', 'geschaeft') returning id`;
    konto = row!.id;
  });

  const kontakt = async (bevorzugt = HAUSBANK) =>
    (
      await stammdaten.createContact(actor, {
        kundennummer: "",
        name: "Fachbuch Musterstadt",
        strasse: "Lesegasse 2",
        plz: "93047",
        ort: "Regensburg",
        land: "DE",
        email: "",
        ustId: "",
        leitwegId: "",
        defaultFormat: null,
        isCustomer: true,
        isSupplier: true,
        bankverbindungen: [
          { iban: bevorzugt, bevorzugt: true },
          { iban: FACTORING, kontoinhaber: "Factoring Beispiel AG" },
        ],
      })
    ).id;

  /** Abbuchung über 85,60 € an diese IBAN, ohne Namen oder Zweck, die zum Beleg führen */
  async function abbuchung(iban: string) {
    const kennung = crypto.randomUUID();
    const [quelle] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto}, 'umsaetze.csv', ${kennung.replaceAll("-", "").repeat(2)}, 'swan', 1, 0) returning id`;
    const [row] = await sql<{ id: string }[]>`insert into bank_transactions
        (bank_account_id, import_id, booking_date, amount, counterparty_name, counterparty_iban, purpose, dedup_hash)
      values (${konto}, ${quelle!.id}, '2026-12-05', -8560, 'Irgendwer', ${iban}, 'Zahlung', ${kennung}) returning id`;
    return row!.id;
  }

  async function beleg(supplierContactId: string, buchen = false) {
    const { id } = await belege.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7]), filename: "F-2001.jpg" });
    const angaben = { supplierName: "Fachbuch Musterstadt", supplierUstId: "", supplierContactId, invoiceNumber: "F-2001", documentDate: "2026-12-03" };
    const amounts = [{ taxRate: 700, net: 8000, tax: 560 }];
    await belege.updateDocument(actor, id, mitKontierung({ ...angaben, dueDate: null, category: "literatur", payment: "bank", note: "", amounts }));
    if (buchen) await belege.bookDocument(actor, id);
    return id;
  }

  it("Dauerbeleg: Eine Abbuchung an die weitere IBAN gilt als IBAN des Lieferanten", async () => {
    const id = await beleg(await kontakt());
    const [vorlage] = await sql`insert into recurring_documents (name, status, supplier_name, amounts, recurrence, anchor_day, next_date)
      values ('Abo', 'pausiert', 'Fachbuch Musterstadt', '[]', 'P1M', 3, '2027-01-03') returning id`;
    await sql`update documents set recurring_document_id = ${vorlage!.id}, recurring_period = '2026-12-03' where id = ${id}`;
    const { dauerbelege } = (await bank.transactionDetail(await abbuchung(FACTORING)))!;
    expect(dauerbelege.map((d) => d.reasons)).toEqual([expect.arrayContaining(["IBAN des Lieferanten"])]);
  });

  it("Umsätze am ungebuchten Beleg: Die weitere IBAN des gewählten Lieferanten zählt", async () => {
    const supplierContactId = await kontakt();
    const id = await beleg(supplierContactId);
    await abbuchung(FACTORING);
    const angaben = { supplierName: "Fachbuch Musterstadt", supplierContactId, invoiceNumber: "F-2001", documentDate: "2026-12-03" };
    const { treffer } = await bank.umsaetzeZumBeleg({ id, ...angaben, dueDate: null, gross: 8560, payment: "bank" });
    expect(treffer.map((t) => t.gruende)).toEqual([expect.arrayContaining(["IBAN des Lieferanten"])]);
  });

  it("Erstattung nach einem Storno: Der offene Posten kennt auch die weitere IBAN des Kunden", async () => {
    const entwurf = await rechnungen.createDraft(actor, {
      ...(await rechnungen.newDraftDefaults("2026-09-25")),
      contactId: await kontakt(),
      skonto: [],
      lines: [{ description: "Abo", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }],
    });
    const rechnung = await rechnungen.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    await bank.importStatement(actor, dkbCsv([["06.10.26", "Fachbuch Musterstadt", rechnung.number!, "595,00", HAUSBANK]]), null);
    const [eingang] = await sql<{ id: string }[]>`select id from bank_transactions`;
    await bank.allocate(actor, { transactionId: eingang!.id, kind: "invoice", invoiceId: rechnung.id, amount: 595_00 });
    const storno = await rechnungen.cancelInvoice(actor, rechnung.id, "2026-10-08");
    expect((await bank.openItems()).find((p) => p.id === storno.id)?.partyIbans).toEqual([HAUSBANK, FACTORING]);
  });

  it("GiroCode: Empfänger ist der Kontoinhaber der gewählten Bankverbindung", async () => {
    const id = await beleg(await kontakt(), true);
    await bank.decideDocumentIban(actor, id, { wahl: "bankverbindung", kontaktIban: FACTORING, rechnungsIban: null });
    expect(await bank.belegGirocode(id, "2026-12-04")).toMatchObject({ iban: FACTORING, name: "Factoring Beispiel AG" });
  });

  it("GiroCode: Liegt die bevorzugte außerhalb des EWR, ist am Beleg eine andere wählbar", async () => {
    const id = await beleg(await kontakt(SCHWEIZ), true);
    expect(await bank.belegGirocode(id, "2026-12-04")).toMatchObject({ iban: SCHWEIZ, varianten: [], problemAmKonto: true });
  });
});
