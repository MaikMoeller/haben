import { setTimeout as pause } from "node:timers/promises";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Rechnungen aus dem Fremdsystem im eigenen Nummernkreis (#2569): Passt die fremde Nummer zum eigenen Format, springt
 * der eigene Zähler dahinter, nur nach oben und unter der Sperre des Kreises. Jährlich, durchlaufend und je Kunde.
 * Das Storno aus dem Fremdsystem prüft fremdstorno.test.ts. Die Buchung ändert sich nicht, daher ohne SKR und Ist/Soll.
 */
describe.skipIf(!testDatabaseUrl)("Fremdrechnung im eigenen Nummernkreis (Postgres, #2569)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("./index.ts");
  let foreign: typeof import("./fremdrechnung.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let formats: typeof import("./number-formats.ts");
  const actor = "test-user";
  const pdf = new TextEncoder().encode("%PDF-1.7\n% Original aus dem Fremdsystem\n");
  let contactA: string;
  let contactB: string;

  const kontakt = async (kundennummer: string, name: string) =>
    (
      await contacts.createContact(actor, {
        kundennummer,
        name,
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;

  const eigene = async (issueDate = "2026-11-02", contactId = contactA) => {
    const draft = await invoices.createDraft(actor, {
      contactId,
      issueDate,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 10_000, taxRate: 1900 }],
    });
    return (await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).number;
  };

  const fremde = (number: string, issueDate = "2026-10-15", contactId = contactA) =>
    foreign.adoptForeignInvoice(
      actor,
      { number, issueDate, dueDate: issueDate, contactId, taxes: [{ rate: 1900, net: 50_000, tax: 9_500 }] },
      pdf,
      kleinunternehmerStand,
    );

  const zaehler = async () =>
    Object.fromEntries(
      (await sql`select year, contact_id, last from invoice_number_counters order by year, contact_id`).map((r) => [
        r.contact_id ? `${r.year}:${r.contact_id}` : String(r.year),
        r.last,
      ]),
    );

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
    foreign = await import("./fremdrechnung.ts");
    contacts = await import("../stammdaten/contacts.ts");
    formats = await import("./number-formats.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 'soll', 'SKR03')`;
    contactA = await kontakt("10001", "Nordwerk Software GmbH");
    contactB = await kontakt("10002", "Südhang Design GbR");
  });

  it("springt hinter eine Fremdrechnung im eigenen Format; der Sprung steht im Audit-Protokoll", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: "AN-{JJJJ}-{NNN}" });
    await invoices.setNextNumber(actor, "2026-01-01", 42);
    const { id } = await fremde("RE-2026-050");
    expect(await eigene()).toBe("RE-2026-051");

    // Ein Eintrag für den Zähler, in derselben Transaktion (now()) wie die Fremdrechnung, die ihn ausgelöst hat
    const [rechnung] = await sql`select at from audit_log where table_name = 'invoices' and row_id = ${id} and action = 'INSERT'`;
    const sprung = await sql`select actor, old_value->>'last' as alt, new_value->>'last' as neu from audit_log
      where table_name = 'invoice_number_counters' and at = ${rechnung!.at}`;
    expect(sprung).toEqual([{ actor, alt: "41", neu: "50" }]);
    // Nichts Festgeschriebenes wurde geändert
    expect(await sql`select 1 from audit_log where table_name = 'invoices' and row_id = ${id} and action <> 'INSERT' and at > ${rechnung!.at}`).toEqual([]);
  });

  it("übernimmt eine Fremdrechnung beim Wechsel zu jährlich", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJ}{MM}-{NNNN}", quote: "AN-{JJJJ}-{NNN}", invoiceMonthly: true });
    await fremde("RE-2611-0050", "2026-11-15");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: "AN-{JJJJ}-{NNN}", invoiceMonthly: false });
    expect(await invoices.numbering("2026-12-01")).toMatchObject({ monthly: false, last: 50, next: "RE-2026-0051" });
  });

  it("übernimmt manuell gesetzte nächste Monatsnummern beim Wechsel zu jährlich", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJ}{MM}-{NNNN}", quote: "AN-{JJJJ}-{NNN}", invoiceMonthly: true });
    await invoices.setNextNumber(actor, "2026-12-01", 75);
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: "AN-{JJJJ}-{NNN}", invoiceMonthly: false });
    expect(await invoices.numbering("2026-12-01")).toMatchObject({ monthly: false, last: 74, next: "RE-2026-0075" });
  });

  it("lässt den Zähler bei niedrigerer Nummer und fremdem Format; ein anderes Jahr ändert nur seinen Kreis", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: "AN-{JJJJ}-{NNN}" });
    await invoices.setNextNumber(actor, "2026-01-01", 42);
    await fremde("RE-2026-030");
    await fremde("RE-2026-0060");
    await fremde("FS-2026-500");
    // Im Januar ausgestellt, die Nummer aber aus 2025: Sie liegt im Kreis 2025, nicht im Kreis des Datums
    await fremde("RE-2025-099", "2026-01-05");
    expect(await zaehler()).toEqual({ "2025": 99, "2026": 41 });
    expect(await eigene()).toBe("RE-2026-042");
    expect(await eigene("2025-12-30")).toBe("RE-2025-100");
  });

  it("gilt für den durchlaufenden Zähler", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{NNNNN}", quote: "AN-{JJJJ}-{NNN}", invoiceRunning: true });
    await fremde("RE-00100", "2025-12-30");
    expect(await eigene("2026-01-02")).toBe("RE-00101");
  });

  it("gilt beim Zähler je Kunde für den Kreis der Kundennummer in der Nummer", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{KUNDENNR}-{JJJJ}-{NNN}", quote: "AN-{JJJJ}-{NNN}", invoicePerCustomer: true });
    await fremde("RE-10001-2026-007");
    // Eine Kundennummer, die kein Kontakt trägt, vergibt Haben nie: kein Kreis
    await fremde("RE-99999-2026-030");
    expect(await eigene("2026-11-02", contactA)).toBe("RE-10001-2026-008");
    expect(await eigene("2026-11-02", contactB)).toBe("RE-10002-2026-001");
  });

  it("rückt beim Einschalten des Zählers je Kunde die Kundenkreise hinter schon übernommene Fremdrechnungen", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{KUNDENNR}-{JJJJ}-{NNN}", quote: "AN-{JJJJ}-{NNN}" });
    await fremde("RE-10001-2026-007");
    expect(await zaehler()).toEqual({ "2026": 7 });
    await formats.saveNumberFormats(actor, { invoice: "RE-{KUNDENNR}-{JJJJ}-{NNN}", quote: "AN-{JJJJ}-{NNN}", invoicePerCustomer: true });
    expect(await eigene("2026-11-02", contactA)).toBe("RE-10001-2026-008");
  });

  it("lehnt eine Nummer ab, die es schon gibt, ob eigen oder fremd", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: "AN-{JJJJ}-{NNN}" });
    const own = await eigene();
    await expect(fremde(own!)).rejects.toThrow(/gibt es in Haben schon/);
    await fremde("RE-2026-050");
    await expect(fremde("RE-2026-050")).rejects.toThrow(/gibt es in Haben schon/);
    expect(await zaehler()).toEqual({ "2026": 50 });
  });

  it("vergibt bei gleichzeitigem Festschreiben und Übernehmen keine Nummer doppelt", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: "AN-{JJJJ}-{NNN}" });
    await invoices.setNextNumber(actor, "2026-01-01", 42);
    const [own] = await Promise.all([eigene(), fremde("RE-2026-050")]);
    // Wer zuerst die Sperre des Kreises hat, entscheidet: 042 vor dem Sprung oder 051 danach
    expect(["RE-2026-042", "RE-2026-051"]).toContain(own);
    expect(await zaehler()).toEqual({ "2026": own === "RE-2026-042" ? 50 : 51 });
    const numbers = (await sql`select number from invoices where status = 'final'`).map((r) => r.number);
    expect(new Set(numbers).size).toBe(numbers.length);
  }, 60_000);

  it("überspringt übergroße Fremdnummern beim Einschalten des Monatszählers", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJ}{MM}-{NNNN}", quote: "AN-{JJJJ}-{NNN}" });
    await fremde("RE-2611-3000000000", "2026-11-15");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJ}{MM}-{NNNN}", quote: "AN-{JJJJ}-{NNN}", invoiceMonthly: true });
    expect(await invoices.numbering("2026-11-15")).toMatchObject({ monthly: true, last: 0, next: "RE-2611-0001" });
  });

  it("übernimmt eine Nummer im eigenen Format, deren laufende Nummer der eigene Zähler nie erreicht, ohne den Kreis zu berühren", async () => {
    // Die Spalte last ist integer: 3.000.000.000 und 2.147.483.647 (danach käme keine eigene Nummer mehr) erreicht der
    // eigene Zähler nie; solche Nummern liegen in keinem eigenen Kreis
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: "AN-{JJJJ}-{NNN}" });
    await fremde("RE-2026-3000000000");
    await fremde("RE-2026-2147483647");
    expect(await zaehler()).toEqual({});
    expect(await eigene()).toBe("RE-2026-001");
  });

  it("rollt das Übernehmen zurück, wenn gleichzeitig der Zähler je Kunde eingeschaltet wird", async () => {
    const format = { invoice: "RE-{KUNDENNR}-{JJJJ}-{NNN}", quote: "AN-{JJJJ}-{NNN}" };
    await formats.saveNumberFormats(actor, format);
    const settled = <T>(promise: Promise<T>) => Promise.allSettled([promise]).then(([result]) => result!);
    let uebernahme: Promise<PromiseSettledResult<{ id: string }>> | undefined;
    await sql.begin(async (blocker) => {
      // Die Übernahme liest die alten Einstellungen und wartet dann auf den gemeinsamen Kreis 2026
      await blocker`select pg_advisory_xact_lock(hashtext('haben.nummernkreis.rechnung.2026'))`;
      uebernahme = settled(fremde("RE-10001-2026-007"));
      const deadline = Date.now() + 5_000;
      for (;;) {
        const [row] = await blocker`select count(*)::int as count from pg_locks where locktype = 'advisory' and not granted`;
        if (row!.count >= 1) break;
        if (Date.now() > deadline) throw new Error("Die Übernahme wartet nicht");
        await pause(20);
      }
      await formats.saveNumberFormats(actor, { ...format, invoicePerCustomer: true });
    });
    const ergebnis = await uebernahme;
    expect(ergebnis?.status === "rejected" ? String(ergebnis.reason) : "übernommen").toContain("wurden gerade in den Einstellungen geändert");
    // Noch einmal übernommen, landet sie im Kreis des Kunden 10001
    await fremde("RE-10001-2026-007");
    expect(await eigene("2026-11-02", contactA)).toBe("RE-10001-2026-008");
  }, 30_000);
});
