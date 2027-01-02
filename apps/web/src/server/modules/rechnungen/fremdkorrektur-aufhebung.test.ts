import { ACCOUNTS } from "@haben/core";
import { buildEInvoice } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Korrektur aus dem Fremdsystem, die den Rest einer unbezahlten Rechnung aufhebt (#4612), Beispiel aus dem Issue (erfunden):
 * SHOP-1042 über 119,00 €, dazu SHOP-G-0077 und SHOP-G-0078 über je −59,50 €. Haben verrechnet die Rechnung mit beiden
 * Korrekturen (#877); sie gilt als aufgehoben. SKR03 und SKR04, Ist und Soll.
 */
describe.skipIf(!testDatabaseUrl)("Korrektur, die den Rest aufhebt (Postgres, #4612)", () => {
  let foreign: typeof import("./fremdrechnung.ts");
  let korrektur: typeof import("./fremdkorrektur-uebernommen.ts");
  let invoices: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test:aufhebung";
  const bezug = { number: "SHOP-1042", issueDate: "2026-10-02" };
  const artikel = (description: string, unitPrice: number, taxRate: 1900 | 700 = 1900) => ({
    description,
    quantity: 1000,
    unit: "Psch." as const,
    unitPrice,
    taxRate,
  });
  const standard = [artikel("Artikel A", 5_000), artikel("Artikel B", 5_000)];
  const datei = (bytes: Uint8Array) => ({ bytes, filename: "beleg.pdf", mimeType: "application/pdf" });

  const gutschrift = async (number: string, issueDate: string, lines: ReturnType<typeof artikel>[]) =>
    (await buildEInvoice({ ...sampleDocument({ kind: "korrektur", number, lines }), issueDate, dueDate: issueDate, corrects: bezug })).pdf;

  beforeAll(async () => {
    sql = await setupTestDb();
    foreign = await import("./fremdrechnung.ts");
    korrektur = await import("./fremdkorrektur-uebernommen.ts");
    invoices = await import("./index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    vat = await import("../umsatzsteuer/index.ts");
    bank = await import("../bank/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  /** Neue Firma mit der übernommenen Rechnung SHOP-1042 */
  async function rechnung(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll", lines = standard) {
    await leeren(sql)`truncate write_offs, allocations, cash_entries, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      invoice_settlements, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto)
      values (1, 'Erika Mustermann', 'Lindenstraße 12', '10969', 'Berlin', 'rechnung@mustermann.example', '+49 30 1234567', '13/345/67890',
              'DE123456789', 'BE', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, 14, '[]'::jsonb)`;
    const { id: contactId } = await contacts.createContact(actor, {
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
    });
    const pdf = (await buildEInvoice(sampleDocument({ number: "SHOP-1042", lines }))).pdf;
    const proposal = await foreign.foreignInvoiceProposal(datei(pdf));
    return (await foreign.adoptForeignInvoiceFile(actor, { ...proposal, contactId }, datei(pdf), kleinunternehmerStand)).id;
  }

  async function uebernehmen(pdf: Uint8Array) {
    const proposal = await foreign.foreignInvoiceProposal(datei(pdf));
    const { korrigiert, number, issueDate } = proposal;
    return korrektur.adoptForeignCorrectionFile(actor, { invoiceId: korrigiert!.invoiceId, number, issueDate }, datei(pdf));
  }

  const stand = async () => (await invoices.listInvoices("2026-12-01")).map((i) => [i.number, i.open, i.listStatus]).sort();
  const salden = async () => (await sql`select account, sum(debit - credit)::int as saldo from journal_lines group by account`).filter((z) => z.saldo !== 0);
  const verrechnungen = async () => (await sql`select 1 from invoice_settlements`).length;
  /** Saldo je Konto und Gegenkonto im DATEV-Buchungsstapel des Jahres, nur was nicht aufgeht */
  async function datevSalden() {
    await sql`update company set datev_berater_nr = '1001', datev_mandant_nr = '1'`;
    const { datevExport } = await import("../auswertungen/datev-export.ts");
    const { bytes, warnings } = await datevExport(2026, new Date("2026-12-01T10:00:00Z"));
    expect(warnings).toEqual([]);
    const salden = new Map<string, number>();
    for (const zeile of new TextDecoder("windows-1252").decode(bytes).trim().split("\r\n").slice(2)) {
      const felder = zeile.split(";").map((f) => f.replaceAll('"', ""));
      const betrag = Math.round(Number(felder[0]!.replace(",", ".")) * 100) * (felder[1] === "S" ? 1 : -1);
      salden.set(felder[6]!, (salden.get(felder[6]!) ?? 0) + betrag);
      salden.set(felder[7]!, (salden.get(felder[7]!) ?? 0) - betrag);
    }
    return [...salden].filter(([, saldo]) => saldo !== 0);
  }

  const aufgehoben = [
    ["SHOP-1042", 0, "aufgehoben"],
    ["SHOP-G-0077", 0, "korrektur"],
    ["SHOP-G-0078", 0, "korrektur"],
  ];

  const erste = () => gutschrift("SHOP-G-0077", "2026-10-09", [artikel("Artikel B", 5_000)]);
  const zweite = () => gutschrift("SHOP-G-0078", "2026-10-12", [artikel("Artikel A", 5_000)]);

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "soll"],
    ["SKR03", "ist"],
    ["SKR04", "ist"],
  ] as const)(
    "%s, %s: die Rechnung gilt als aufgehoben, alle Salden und Kennzahlen heben sich auf",
    async (kontenrahmen, versteuerung) => {
      const id = await rechnung(kontenrahmen, versteuerung);
      await uebernehmen(await erste());
      const rest = await zweite();
      expect((await foreign.foreignInvoiceProposal(datei(rest))).korrigiert).toMatchObject({ vorher: 5_950, danach: 0, hebtAuf: true, problem: null });
      const { korrigiert, number, issueDate } = await foreign.foreignInvoiceProposal(datei(rest));
      const { uebernahmeVorschau } = await import("./fremdrechnung-vorschau.ts");
      const vorschau = await uebernahmeVorschau("korrektur", { invoiceId: korrigiert!.invoiceId, number, issueDate }, datei(rest), {
        umsatzStand: kleinunternehmerStand,
        startInHaben: async () => "2026-01-01",
      });
      expect("buchungen" in vorschau && vorschau.buchungen.filter((b) => b.titel.startsWith("Verrechnung")).map((b) => b.datum)).toEqual(
        Array(4).fill("2026-10-12"),
      );
      await uebernehmen(rest);

      expect(await stand()).toEqual(aufgehoben);
      expect(await salden()).toEqual([]);
      // Verrechnet zum Datum der jüngsten Korrektur, je Korrektur ein Zeilenpaar
      expect(await sql`select date::text, amount from invoice_settlements where invoice_id = ${id} order by amount`).toEqual([
        { date: "2026-10-12", amount: 5950 },
        { date: "2026-10-12", amount: 5950 },
      ]);
      expect(await sql`select count(*)::int as n from journal_entries where source_type = 'verrechnung'`).toEqual([{ n: 4 }]);
      expect(await sql`select 1 from journal_lines where account = ${ACCOUNTS[kontenrahmen].verrechnung}`).toHaveLength(4);

      const september = await vat.computeVatFigures({ year: 2026, month: 9 });
      const oktober = await vat.computeVatFigures({ year: 2026, month: 10 });
      expect([september.kz81 + oktober.kz81, september.tax81 + oktober.tax81]).toEqual([0, 0]);
      expect((await bank.openItems()).filter((p) => p.type === "invoice")).toEqual([]);
      expect(await invoices.overdueInvoices("2026-12-01")).toEqual([]);
      const euer = await (await import("../auswertungen/euer-journal.ts")).euerAusJournal(2026);
      expect(Object.values(euer.summe.zeilen).filter((betrag) => betrag !== 0)).toEqual([]);
      expect(await datevSalden()).toEqual([]);
    },
    60_000,
  );

  it("die erste Korrektur schon von Hand verrechnet: nur der Rest wird verrechnet", async () => {
    const id = await rechnung("SKR03", "ist");
    const erster = await uebernehmen(await erste());
    await invoices.settleInvoices(actor, { invoiceId: id, counterInvoiceId: erster.id, amount: 5_950, date: "2026-10-10", note: "Teilretoure" });
    await uebernehmen(await zweite());
    expect(await stand()).toEqual(aufgehoben);
    expect(await verrechnungen()).toBe(4);
  }, 60_000);

  it("nach einer aufgehobenen Verrechnung: nicht vor deren Aufhebung datiert", async () => {
    const id = await rechnung("SKR03", "soll");
    const erster = await uebernehmen(await erste());
    await invoices.settleInvoices(actor, { invoiceId: id, counterInvoiceId: erster.id, amount: 5_950, date: "2026-10-10", note: "Teilretoure" });
    const [zeile] = await sql`select id from invoice_settlements where invoice_id = ${id}`;
    await invoices.reverseInvoiceSettlement(actor, zeile!.id, "2026-10-20");
    await uebernehmen(await zweite());
    expect(await stand()).toEqual(aufgehoben);
    // Sonst wäre die Rechnung an den Tagen davor doppelt ausgeglichen
    expect(await sql`select distinct date::text from invoice_settlements where date > '2026-10-10'`).toEqual([{ date: "2026-10-20" }]);
    expect(await sql`select 1 from invoice_settlements where date = '2026-10-12'`).toHaveLength(0);
  }, 60_000);

  it("gemischte Steuersätze gehen centgenau auf", async () => {
    await rechnung("SKR04", "soll", [artikel("Buch", 3_333, 700), artikel("Stift", 1_111)]);
    await uebernehmen(await gutschrift("SHOP-G-0077", "2026-10-09", [artikel("Buch", 3_333, 700)]));
    await uebernehmen(await gutschrift("SHOP-G-0078", "2026-10-12", [artikel("Stift", 1_111)]));
    expect(await stand()).toEqual(aufgehoben);
    expect(await salden()).toEqual([]);
  }, 60_000);

  it("eine früher datierte Korrektur nachgereicht: verrechnet zum Datum der jüngsten", async () => {
    await rechnung("SKR03", "soll");
    await uebernehmen(await zweite());
    await uebernehmen(await erste());
    expect(await stand()).toEqual(aufgehoben);
    expect(await sql`select distinct date::text from invoice_settlements`).toEqual([{ date: "2026-10-12" }]);
  }, 60_000);

  it("auf die Zukunft datiert: lehnt ab und schreibt nichts", async () => {
    await rechnung("SKR03", "soll");
    await uebernehmen(await erste());
    const spaeter = await gutschrift("SHOP-G-0078", "2099-01-02", [artikel("Artikel A", 5_000)]);
    expect((await foreign.foreignInvoiceProposal(datei(spaeter))).korrigiert?.problem).toMatch(/erst ab diesem Tag/);
    await expect(uebernehmen(spaeter)).rejects.toThrow(/erst ab diesem Tag/);
    expect(await sql`select 1 from invoices where number = 'SHOP-G-0078'`).toHaveLength(0);
    expect(await verrechnungen()).toBe(0);
  }, 60_000);

  it("Verrechnung aufgehoben: die Rechnung ist wieder offen und gilt nicht mehr als aufgehoben", async () => {
    const id = await rechnung("SKR03", "soll");
    await uebernehmen(await erste());
    await uebernehmen(await zweite());
    const [zeile] = await sql`select id from invoice_settlements where invoice_id = ${id} limit 1`;
    await invoices.reverseInvoiceSettlement(actor, zeile!.id, "2026-10-13");
    expect((await invoices.listInvoices("2026-12-01", id))[0]).toMatchObject({ open: 5_950, listStatus: "ueberfaellig", aufgehobenDurch: null });
  }, 60_000);

  it("aufgehoben: weder Storno noch weitere Korrektur", async () => {
    const id = await rechnung("SKR03", "soll");
    await uebernehmen(await erste());
    await uebernehmen(await zweite());
    await expect(invoices.cancelInvoice(actor, id, "2026-10-13")).rejects.toThrow(/verrechnet/);
    await expect(uebernehmen(await gutschrift("SHOP-G-0079", "2026-10-13", [artikel("Artikel A", 100)]))).rejects.toThrow(/unter 0/);
  }, 60_000);

  it("Übernahme zurückgenommen (#3969): die Korrekturen heben die neu übernommene Rechnung auf, und die lässt sich nicht mehr zurücknehmen", async () => {
    const { withdrawForeignInvoice } = await import("./fremdrechnung-ruecknahme.ts");
    const falsch = await rechnung("SKR03", "soll");
    await withdrawForeignInvoice(actor, falsch);
    const pdf = (await buildEInvoice(sampleDocument({ number: "SHOP-1042", lines: standard }))).pdf;
    const [kunde] = await sql`select id from contacts`;
    const proposal = await foreign.foreignInvoiceProposal(datei(pdf));
    const { id } = await foreign.adoptForeignInvoiceFile(actor, { ...proposal, contactId: kunde!.id }, datei(pdf), kleinunternehmerStand);
    const pdfErste = await erste();
    const { number, issueDate } = await foreign.foreignInvoiceProposal(datei(pdfErste));
    await expect(korrektur.adoptForeignCorrectionFile(actor, { invoiceId: falsch, number, issueDate }, datei(pdfErste))).rejects.toThrow(/storniert/);
    await uebernehmen(pdfErste);
    await uebernehmen(await zweite());

    expect((await invoices.listInvoices("2026-12-01", falsch))[0]).toMatchObject({ open: 0, listStatus: "storniert", withdrawn: true, aufgehobenDurch: null });
    expect((await invoices.listInvoices("2026-12-01", id))[0]).toMatchObject({ open: 0, listStatus: "aufgehoben", aufgehobenDurch: "SHOP-G-0078" });
    expect(await salden()).toEqual([]);
    await expect(withdrawForeignInvoice(actor, id)).rejects.toThrow(/Storno, eine Korrektur/);
  }, 60_000);

  /** Zahlungseingang am Bankkonto, der Rechnung zugeordnet; negativ eine Erstattung auf eine Korrektur */
  async function zahlen(invoiceId: string, betrag: number) {
    const [konto] = await sql`insert into bank_accounts (name, iban, purpose) values ('Geschäftskonto', 'DE89370400440532013000', 'geschaeft') returning id`;
    const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'zahlung.csv', ${"a".repeat(64)}, 'swan', 1, 0) returning id`;
    const [zeile] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, dedup_hash)
      values (${konto!.id}, ${imp!.id}, '2026-10-05', ${betrag}, 'Musterkunde GmbH', 'zahlung') returning id`;
    await bank.allocate(actor, { kind: "invoice", transactionId: zeile!.id, invoiceId, amount: betrag });
  }

  it("Zahlung zurückgenommen: die Verrechnung ist nicht davor datiert", async () => {
    const id = await rechnung("SKR03", "ist");
    await zahlen(id, 11_900);
    const [zuordnung] = await sql`select id from allocations where invoice_id = ${id}`;
    const { reverseAllocation } = await import("../bank/allocation-reversal.ts");
    await reverseAllocation(actor, zuordnung!.id, "2026-10-20");
    await uebernehmen(await erste());
    await uebernehmen(await zweite());
    expect(await stand()).toEqual(aufgehoben);
    expect(await sql`select distinct date::text from invoice_settlements`).toEqual([{ date: "2026-10-20" }]);
  }, 60_000);

  it("Erstattung auf eine frühere Korrektur zurückgenommen: die Verrechnung ist nicht davor datiert", async () => {
    await rechnung("SKR03", "ist");
    const erster = await uebernehmen(await erste());
    await zahlen(erster.id, -5_950);
    const [zuordnung] = await sql`select id from allocations where invoice_id = ${erster.id}`;
    const { reverseAllocation } = await import("../bank/allocation-reversal.ts");
    await reverseAllocation(actor, zuordnung!.id, "2026-10-20");
    await uebernehmen(await zweite());
    expect(await stand()).toEqual(aufgehoben);
    expect(await sql`select distinct date::text from invoice_settlements`).toEqual([{ date: "2026-10-20" }]);
  }, 60_000);

  it("Stand zum Stichtag: damals bezahlt ist nicht aufgehoben", async () => {
    const id = await rechnung("SKR03", "ist");
    await zahlen(id, 11_900);
    const [zuordnung] = await sql`select id from allocations where invoice_id = ${id}`;
    const { reverseAllocation } = await import("../bank/allocation-reversal.ts");
    await reverseAllocation(actor, zuordnung!.id, "2026-10-20");
    await uebernehmen(await erste());
    await uebernehmen(await zweite());
    const zum = async (bis: string) => (await invoices.listInvoices("2026-12-01", id, undefined, bis))[0]!.listStatus;
    expect(await zum("2026-10-15")).toBe("bezahlt");
    expect(await zum("2026-10-20")).toBe("aufgehoben");
  }, 60_000);

  it("gleichzeitige Verrechnung von Hand: kein Deadlock", async () => {
    // Über Kreuz sperren konnten beide nur, wenn die Korrektur-ID vor der Rechnungs-ID liegt
    let id = "";
    let korrekturId = "";
    for (let versuch = 0; versuch < 30; versuch++) {
      id = await rechnung("SKR03", "soll");
      korrekturId = (await uebernehmen(await erste())).id;
      if (korrekturId < id) break;
    }
    expect(korrekturId < id).toBe(true);
    const rest = await zweite();
    const warte = async (anzahl: number) => {
      for (let i = 0; i < 200; i++) {
        const [zeile] = await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
        if (zeile!.n >= anzahl) return;
        await new Promise((weiter) => setTimeout(weiter, 50));
      }
      throw new Error("niemand wartet");
    };
    const ergebnis = (lauf: Promise<unknown>) =>
      lauf.then(
        () => "ok",
        (error) => String(error.cause?.message ?? error.message),
      );
    const laeufe: Promise<string>[] = [];
    await sql.begin(async (halter) => {
      await halter`select id from invoices where id = ${korrekturId} for update`;
      const eingabe = { invoiceId: id, counterInvoiceId: korrekturId, amount: 5_950, date: "2026-10-10", note: "Teilretoure" };
      laeufe.push(ergebnis(invoices.settleInvoices(actor, eingabe)));
      await warte(1);
      laeufe.push(ergebnis(uebernehmen(rest)));
      await warte(2);
    });
    expect(await Promise.all(laeufe)).toEqual(["ok", "ok"]);
  }, 60_000);

  it.each([
    ["ganz", 11_900],
    ["teilweise", 1_000],
  ])(
    "%s bezahlt: nichts wird verrechnet",
    async (_, betrag) => {
      const id = await rechnung("SKR03", "ist");
      await zahlen(id, betrag);
      await uebernehmen(await erste());
      await uebernehmen(await zweite());
      expect(await verrechnungen()).toBe(0);
      expect((await invoices.listInvoices("2026-12-01", id))[0]!.listStatus).not.toBe("aufgehoben");
    },
    60_000,
  );
});
