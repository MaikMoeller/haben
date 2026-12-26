import { randomUUID } from "node:crypto";
import { PayPalClient } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { alsPayPal } from "../zahlungsdienstleister/test-verbindung.ts";

/*
 * PayPal-Gebühren ohne Klick buchen (#3607): an Konten mit eingeschalteter Automatik, nur die Gebührenkomponente aus dem
 * Abruf, wie „Gebühren“ im Abgleich. Die PayPal-API ist nachgebaut; Kennungen, Namen und Beträge sind erfunden.
 */

const HEUTE = new Date("2026-11-07T10:00:00Z");
const ZUORDNUNG = "system:bank-zuordnung";

/** Gebührenkonto je Kontenrahmen: Nebenkosten des Geldverkehrs */
const GEBUEHRENKONTO = { SKR03: "4970", SKR04: "6855" } as const;

type Zeile = { id: string; code: string; betrag: string; gebuehr?: string; referenz?: string };

const ZAHLUNG: Zeile = { id: "ZAHLUNG0000000001", code: "T0006", betrag: "100.00", gebuehr: "-3.00" };
const ERSTATTUNG: Zeile = { id: "ERSTATTUNG0000001", code: "T1107", betrag: "-20.00", gebuehr: "0.60", referenz: ZAHLUNG.id };

let rows: Zeile[] = [ZAHLUNG];
/** Rechnungsnummer, die PayPal zu jeder Zahlung nennt */
let zweck: string | undefined;

const fetchAttrappe = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  if (url.pathname === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
  if (url.pathname === "/v1/reporting/balances") return Response.json({ account_id: "BEISPIELHAENDLER1" });
  const transaction_details = rows.map((r) => ({
    transaction_info: {
      transaction_id: r.id,
      transaction_event_code: r.code,
      transaction_initiation_date: "2026-10-06T10:00:00+0000",
      transaction_amount: { currency_code: "EUR", value: r.betrag },
      ...(r.gebuehr ? { fee_amount: { currency_code: "EUR", value: r.gebuehr } } : {}),
      transaction_status: "S",
      ...(zweck ? { invoice_id: zweck } : {}),
      ...(r.referenz ? { paypal_reference_id: r.referenz, paypal_reference_id_type: "TXN" } : {}),
    },
    payer_info: { payer_name: { full_name: "Erika Beispiel" } },
  }));
  return Response.json({ transaction_details, page: 1, total_pages: 1 });
}) as typeof fetch;

/** Derselbe Umsatz wie ZAHLUNG als Aktivitätenexport */
const CSV = new TextEncoder().encode(
  [
    '"Date","Time","TimeZone","Name","Type","Status","Currency","Gross","Fee","Net","Transaction ID","Invoice Number","Subject"',
    `"2026-10-06","12:00:00","CEST","Erika Beispiel","Express Checkout payment","Completed","EUR","100.00","-3.00","97.00","${ZAHLUNG.id}","",""`,
  ].join("\n"),
);

describe.skipIf(!testDatabaseUrl)("PayPal-Gebühren automatisch buchen (Postgres)", () => {
  let paypal: ReturnType<typeof alsPayPal>;
  let bank: typeof import("./index.ts");
  let auto: typeof import("./auto-zuordnung.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    paypal = alsPayPal(await import("../zahlungsdienstleister/index.ts"));
    bank = await import("./index.ts");
    auto = await import("./auto-zuordnung.ts");
    paypal.setPayPalClientFactory((options) => new PayPalClient({ ...options, fetch: fetchAttrappe, now: () => HEUTE.getTime(), sleep: async () => {} }));
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04" = "SKR03", versteuerung: "ist" | "soll" = "soll") {
    await leeren(sql)`truncate psp_connections, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      company, vat_returns, annual_submissions, year_closings cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, 14)`;
  }

  /** Verbindung samt Konto des Dienstleisters; `automatik` schaltet die Einstellung am Konto ein */
  async function verbinden(automatik = true) {
    await paypal.savePayPalConnection(actor, { clientId: "client-AB12", clientSecret: "geheim", fetchFrom: "2026-10-01" });
    const [konto] = await sql`select id, name from bank_accounts where provider = 'paypal'`;
    if (automatik) await bank.updateAccount(actor, { id: konto!.id, name: konto!.name, autoFeeBookingEnabled: true });
    return konto!.id as string;
  }

  async function abrufen(zeilen: Zeile[] = [ZAHLUNG]) {
    rows = zeilen;
    const result = await paypal.syncPayPal(actor, HEUTE);
    expect(result.error).toBeNull();
    return result;
  }

  async function einrichten(kontenrahmen: "SKR03" | "SKR04" = "SKR03", versteuerung: "ist" | "soll" = "soll") {
    await firma(kontenrahmen, versteuerung);
    return verbinden();
  }

  const zuordnungen = async () =>
    (
      await sql`select a.kind, a.amount::int as amount, t.bank_reference as ref from allocations a
        join bank_transactions t on t.id = a.transaction_id order by t.bank_reference, a.created_at`
    ).map((z) => ({ ref: z.ref as string, kind: z.kind as string, amount: z.amount as number }));

  const gebuehrenZeilen = async (kontenrahmen: "SKR03" | "SKR04") =>
    (await sql`select debit::int as debit, credit::int as credit from journal_lines where account = ${GEBUEHRENKONTO[kontenrahmen]} order by debit desc`).map(
      (l) => [l.debit, l.credit],
    );

  for (const [kontenrahmen, versteuerung] of [
    ["SKR03", "ist"],
    ["SKR03", "soll"],
    ["SKR04", "ist"],
    ["SKR04", "soll"],
  ] as const) {
    it(`bucht Gebühr und erstattete Gebühr nach dem Abruf auf die Nebenkosten des Geldverkehrs (${kontenrahmen}, ${versteuerung})`, async () => {
      await einrichten(kontenrahmen, versteuerung);
      await abrufen([ZAHLUNG, ERSTATTUNG]);
      expect(await zuordnungen()).toEqual([
        { ref: `${ERSTATTUNG.id}-gebuehr`, kind: "gebuehren", amount: 60 },
        { ref: `${ZAHLUNG.id}-gebuehr`, kind: "gebuehren", amount: -300 },
      ]);
      // Die erstattete Gebühr mindert den Aufwand
      expect(await gebuehrenZeilen(kontenrahmen)).toEqual([
        [300, 0],
        [0, 60],
      ]);
    });
  }

  it("bucht ohne die Einstellung nichts; sie ist aus, solange niemand sie einschaltet", async () => {
    await firma();
    await verbinden(false);
    expect((await sql`select auto_fee_booking_enabled as an from bank_accounts`)[0]!.an).toBe(false);
    await abrufen();
    await auto.automatischZuordnen();
    expect(await zuordnungen()).toEqual([]);
  });

  it("holt beim Einschalten offene Gebühren mit dem nächsten Lauf nach", async () => {
    await firma();
    const konto = await verbinden(false);
    await abrufen();
    await bank.updateAccount(actor, { id: konto, name: "PayPal", autoFeeBookingEnabled: true });
    expect(await auto.automatischZuordnen()).toEqual({ gebucht: 1, fehler: [] });
    expect(await zuordnungen()).toEqual([{ ref: `${ZAHLUNG.id}-gebuehr`, kind: "gebuehren", amount: -300 }]);
  });

  it("nennt den Akteur im Änderungsprotokoll, kennzeichnet die Liste und bucht nach dem Aufheben nicht erneut", async () => {
    const konto = await einrichten();
    await abrufen();
    const [zuordnung] = await sql`select id from allocations`;
    const [protokoll] = await sql`select actor from audit_log where table_name = 'allocations' and row_id = ${zuordnung!.id}::text and action = 'INSERT'`;
    expect(protokoll!.actor).toBe(ZUORDNUNG);
    const liste = await bank.listTransactions(konto, "alle", "");
    expect(liste.find((u) => u.amount === -300)?.automatisch).toBe(true);
    await bank.reverseAllocation(actor, zuordnung!.id);
    expect(await auto.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    expect((await sql`select coalesce(sum(amount), 0)::int as summe from allocations`)[0]!.summe).toBe(0);
  });

  it("bucht eine Gebühr aus dem Aktivitätenexport nicht, und die aus dem Abruf erst, wenn die Dublettenfrage geklärt ist", async () => {
    await firma();
    const konto = await verbinden();
    await bank.importStatement(actor, { bytes: CSV, filename: "paypal.csv" }, konto);
    await auto.automatischZuordnen();
    expect(await zuordnungen()).toEqual([]);
    await abrufen();
    await auto.automatischZuordnen();
    expect(await zuordnungen()).toEqual([]);
    const [verdacht] = await sql`select r.id from bank_duplicate_reviews r join bank_transactions t on t.id = r.transaction_id
      where t.bank_reference = ${`${ZAHLUNG.id}-gebuehr`}`;
    await bank.decideDuplicate(actor, { id: verdacht!.id, decision: "distinct", requestId: randomUUID() });
    expect(await auto.automatischZuordnen()).toEqual({ gebucht: 1, fehler: [] });
    const [gebucht] = await sql`select i.format from allocations a join bank_transactions t on t.id = a.transaction_id
      join bank_imports i on i.id = t.import_id`;
    expect(gebucht!.format).toBe("paypal-api");
  });

  it("lässt eine eigenständige Gebührenzeile offen: Gebucht wird nur das Gebührenfeld einer Transaktion", async () => {
    await einrichten();
    await abrufen([{ id: "MONATSGEBUEHR0001", code: "T0101", betrag: "-30.00" }]);
    await auto.automatischZuordnen();
    expect(await zuordnungen()).toEqual([]);
  });

  it("lässt eine Gebühr in einem gemeldeten Zeitraum offen und meldet sie im stündlichen Lauf einmal", async () => {
    await einrichten();
    await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (2026, 10, 'sent', 0, 0, 0, 0, now())`;
    await abrufen();
    const lauf = await auto.automatischZuordnen({ einmalMelden: true });
    expect(lauf).toEqual({ gebucht: 0, fehler: [expect.stringMatching(/Gebühr.*PayPal vom 06\.10\.2026.*schon gemeldet/)] });
    expect(await auto.automatischZuordnen({ einmalMelden: true })).toEqual({ gebucht: 0, fehler: [] });
    expect(await zuordnungen()).toEqual([]);
  });

  it.each([
    ["stillgelegten", { closed_on: "2026-10-31" }],
    ["ausgeschlossenen (#2864)", { excluded_at: "2026-10-31" }],
  ] as const)("bucht auf einem %s Konto nichts mehr", async (_, stand) => {
    await firma();
    const konto = await verbinden(false);
    await abrufen();
    await sql`update bank_accounts set ${sql({ auto_fee_booking_enabled: true, ...stand })} where id = ${konto}`;
    // Ohne Meldung: Die Automatik versucht es gar nicht erst. Am ausgeschlossenen Konto lehnte sonst erst die Datenbank ab
    expect(await auto.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    expect(await zuordnungen()).toEqual([]);
  });

  it.each([
    ["privat wird (#2864)", { purpose: "privat", ledger_index: null, auto_fee_booking_enabled: false }],
    ["stillgelegt wird", { closed_on: "2026-10-31" }],
    ["ausgeschlossen wird", { excluded_at: "2026-10-31" }],
    ["seine Automatik verliert", { auto_fee_booking_enabled: false }],
  ] as const)("bucht nicht, wenn das Konto zwischen Auswahl und Buchung %s", async (_, stand) => {
    await firma();
    const konto = await verbinden(false);
    await abrufen();
    await bank.updateAccount(actor, { id: konto, name: "PayPal", autoFeeBookingEnabled: true });
    const { lauf } = await sql.begin(async (tx) => {
      // Hält die Buchung an, nachdem die Automatik die Gebühr ausgewählt hat
      const [sperre] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid from bank_accounts where id = ${konto} for update`;
      await tx`select id from bank_transactions where bank_account_id = ${konto} for update`;
      const lauf = auto.automatischZuordnen();
      const wartende = () => sql`select pid from pg_stat_activity where ${sperre!.pid} = any(pg_blocking_pids(pid))`;
      await expect.poll(wartende, { timeout: 5000 }).toHaveLength(1);
      await tx`update bank_accounts set ${tx(stand)} where id = ${konto}`;
      return { lauf };
    });
    expect(await lauf).toEqual({ gebucht: 0, fehler: [] });
    expect(await zuordnungen()).toEqual([]);
  });

  it("lässt eine Gebühr offen, zu der der Abruf später etwas anderes liefert, bis der Konflikt geklärt ist", async () => {
    await firma();
    const konto = await verbinden(false);
    await abrufen();
    // „Abruf ab“ neu speichern liest den Zeitraum noch einmal
    await paypal.savePayPalConnection(actor, { clientId: "client-AB12", clientSecret: "geheim", fetchFrom: "2026-10-02" });
    rows = [{ ...ZAHLUNG, gebuehr: "-3.50" }];
    expect((await paypal.syncPayPal(actor, HEUTE)).error).toContain("Konflikt");
    await bank.updateAccount(actor, { id: konto, name: "PayPal", autoFeeBookingEnabled: true });
    expect(await auto.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    expect(await zuordnungen()).toEqual([]);
  });

  it("bucht bei gleichzeitigen Läufen einmal und meldet keinen Fehler", async () => {
    await firma();
    const konto = await verbinden(false);
    await abrufen();
    await bank.updateAccount(actor, { id: konto, name: "PayPal", autoFeeBookingEnabled: true });
    const laeufe = await Promise.all([auto.automatischZuordnen(), auto.automatischZuordnen(), auto.automatischZuordnen()]);
    expect(laeufe.flatMap((l) => l.fehler)).toEqual([]);
    expect(laeufe.reduce((s, l) => s + l.gebucht, 0)).toBe(1);
    expect(await zuordnungen()).toHaveLength(1);
  });

  it("bucht die Zahlung zur Gebühr nur mit dem Haken für Zahlungseingänge, dann brutto auf ihre Rechnung (#3714)", async () => {
    await firma();
    await leeren(sql)`truncate invoice_lines, invoices, invoice_number_counters, contact_versions, contacts cascade`;
    const contacts = await import("../stammdaten/contacts.ts");
    const invoices = await import("../rechnungen/index.ts");
    const { kleinunternehmerStand } = await import("../auswertungen/test-umsatz-stand.ts");
    const { id: contactId } = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Erika Beispiel",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "erika@example.com",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const defaults = await invoices.newDraftDefaults("2026-09-25");
    const draft = await invoices.createDraft(actor, {
      ...defaults,
      contactId,
      skonto: [],
      lines: [{ description: "Abo", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }],
    });
    const r = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    const konto = await verbinden();
    rows = [{ id: "ZAHLUNG0000000002", code: "T0006", betrag: "595.00", gebuehr: "-3.00" }];
    zweck = `Rechnung ${r.number}`;
    await abrufen(rows);
    await auto.automatischZuordnen();
    zweck = undefined;
    const gebuehr = { ref: "ZAHLUNG0000000002-gebuehr", kind: "gebuehren", amount: -300 };
    expect(await zuordnungen()).toEqual([gebuehr]);
    await bank.updateAccount(actor, { id: konto, name: "PayPal", autoAllocationEnabled: true });
    expect(await auto.automatischZuordnen()).toEqual({ gebucht: 1, fehler: [] });
    expect(await zuordnungen()).toEqual([{ ref: "ZAHLUNG0000000002", kind: "invoice", amount: 59_500 }, gebuehr]);
  });

  it("übergeht eine als Dublette bestätigte Gebühr ohne Meldung", async () => {
    await firma();
    const konto = await verbinden(false);
    await bank.importStatement(actor, { bytes: CSV, filename: "paypal.csv" }, konto);
    await abrufen();
    const [verdacht] = await sql`select r.id from bank_duplicate_reviews r join bank_transactions t on t.id = r.transaction_id
      where t.bank_reference = ${`${ZAHLUNG.id}-gebuehr`}`;
    await bank.decideDuplicate(actor, { id: verdacht!.id, decision: "duplicate", requestId: randomUUID() });
    await bank.updateAccount(actor, { id: konto, name: "PayPal", autoFeeBookingEnabled: true });
    expect(await auto.automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
  });

  it("erlaubt die Einstellung nur an PayPal, auch in der Datenbank", async () => {
    await firma();
    const stripe = await bank.createProviderAccount(actor, { name: "Stripe", provider: "stripe" });
    await expect(bank.updateAccount(actor, { id: stripe.id, name: "Stripe", autoFeeBookingEnabled: true })).rejects.toThrow("PayPal");
    const paypalKonto = await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" });
    await bank.updateAccount(actor, { id: paypalKonto.id, name: "PayPal", autoFeeBookingEnabled: true });
    const regel = "bank_accounts_auto_fee_booking";
    await expect(sql`update bank_accounts set auto_fee_booking_enabled = true where id = ${stripe.id}`).rejects.toThrow(regel);
    await expect(sql`insert into bank_accounts (name, auto_fee_booking_enabled) values ('Bank', true)`).rejects.toThrow(regel);
    // Ohne Anbieter wäre `provider = 'paypal'` unbekannt, und ein Check ließe das durch
    await expect(
      sql`insert into bank_accounts (name, purpose, auto_fee_booking_enabled) values ('Ohne Anbieter', 'zahlungsdienstleister', true)`,
    ).rejects.toThrow("bank_accounts_");
  });

  it("trennt die Einstellung von der Zuordnung der Zahlungseingänge (#3714)", async () => {
    await firma();
    const konto = await verbinden();
    const einstellungen = async () =>
      (await sql`select auto_allocation_enabled as zuordnung, auto_fee_booking_enabled as gebuehren from bank_accounts where id = ${konto}`)[0];
    expect(await einstellungen()).toEqual({ zuordnung: false, gebuehren: true });
    // Ein Speichern ohne die Einstellung lässt sie stehen
    await bank.updateAccount(actor, { id: konto, name: "PayPal neu", autoAllocationEnabled: true });
    expect(await einstellungen()).toEqual({ zuordnung: true, gebuehren: true });
    await bank.updateAccount(actor, { id: konto, name: "PayPal neu", autoFeeBookingEnabled: false });
    expect(await einstellungen()).toEqual({ zuordnung: true, gebuehren: false });
  });
});
