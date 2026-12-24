import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** § 18b Satz 1 Nr. 2 und Satz 3 UStG: vollständiges Entgelt im Zeitraum der EU-Leistung erklären.
 * https://www.gesetze-im-internet.de/ustg_1980/__18b.html
 */
describe.skipIf(!testDatabaseUrl)("Review #813: Anzahlungsanteil einer EU-Leistung (Postgres)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let contactId: string;
  const actor = "pr813-review-special-vat";

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
    bank = await import("../bank/index.ts");
    vat = await import("../umsatzsteuer/index.ts");
  });
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate accounting_transitions, year_closings, vat_returns, seals, audit_log, company, invoices, invoice_number_counters, contacts, journal_entries, bank_accounts, cash_entries cascade`;
    await sql`insert into company (id,name,rechtsform,strasse,plz,ort,email,telefon,steuernummer,bundesland,iban,ust_id,
      kontenrahmen,versteuerung) values (1,'Test GmbH','gmbh','Musterstraße 1','93047','Regensburg',
      'rechnung@example.com','0941 1','198/113/10010','BY','DE89370400440532013000','DE123456789','SKR03','soll')`;
    const contacts = await import("../stammdaten/index.ts");
    contactId = (
      await contacts.createContact(actor, {
        kundennummer: "",
        name: "Alpenblick GmbH",
        strasse: "Musterstraße 1",
        plz: "1010",
        ort: "Wien",
        land: "AT",
        email: "rechnung@example.org",
        ustId: "ATU12345678",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;
  });

  async function anforderung(treatment: "reverse_charge" | "ig_lieferung" | "drittland", skonto: boolean, erwartetAm: string | null, bilanz: boolean) {
    if (treatment === "drittland") await sql`update contacts set land='US', ust_id='' where id=${contactId}`;
    const request = await invoices.finalizeInvoice(
      actor,
      (
        await invoices.createDraft(actor, {
          contactId,
          issueDate: "2026-12-01",
          serviceFrom: erwartetAm,
          serviceTo: null,
          paymentTermDays: 14,
          format: "zugferd",
          note: "",
          variant: "abschlag",
          advanceType: "anzahlung",
          taxTreatment: treatment,
          lines: [{ description: "Anzahlung EU-Beratung", quantity: 1000, unit: "Psch.", unitPrice: 30_000, taxRate: 0 }],
        })
      ).id,
      kleinunternehmerStand,
    );
    expect(request.advanceAccounting).toBe(bilanz ? "deferred" : null);
    await bank.createCashInvoiceEntry(
      actor,
      { invoiceId: request.id, date: "2026-12-12", amount: skonto ? 29_400 : 30_000, skonto, restBetrag: 600 },
      "2026-12-12",
    );
    return request;
  }

  async function chain(
    treatment: "reverse_charge" | "ig_lieferung" | "drittland",
    skonto = false,
    date = "2027-01-20",
    performed = "2027-01-20",
    total = 100_000,
    erwartetAm: string | null = null,
    bilanz = true,
  ) {
    const request = await anforderung(treatment, skonto, erwartetAm, bilanz);
    const final = await finalInvoice(request.id, treatment, date, performed, total, bilanz);
    return { request, final };
  }

  async function finalInvoice(
    requestId: string,
    treatment: "reverse_charge" | "ig_lieferung" | "drittland",
    date = "2027-01-20",
    performed = "2027-01-20",
    total = 100_000,
    bilanz = true,
  ) {
    const final = await invoices.finalizeInvoice(
      actor,
      (
        await invoices.createDraft(actor, {
          contactId,
          issueDate: date,
          serviceFrom: performed,
          serviceTo: null,
          paymentTermDays: 14,
          format: "zugferd",
          note: "",
          variant: "schluss",
          deducts: [requestId],
          taxTreatment: treatment,
          lines: [{ description: "EU-Beratung vollständig erbracht", quantity: 1000, unit: "Psch.", unitPrice: total, taxRate: 0 }],
        })
      ).id,
      kleinunternehmerStand,
    );
    expect(final).toMatchObject({ advanceAccounting: bilanz ? "deferred" : null, gross: total - 30_000 });
    return final;
  }

  it.each([
    ["SKR03", "soll", "reverse_charge", "kz21"],
    ["SKR04", "ist", "reverse_charge", "kz21"],
    ["SKR03", "soll", "ig_lieferung", "kz41"],
    ["SKR04", "ist", "drittland", "kz45"],
  ] as const)("%s/%s/%s: meldet im Leistungsmonat volle 1.000 Euro statt nur 700 Euro Schlussrest in %s", async (frame, mode, treatment, field) => {
    await sql`update company set kontenrahmen=${frame}, versteuerung=${mode}`;
    const { request, final } = await chain(treatment);
    const december = await vat.computeVatFigures({ year: 2026, month: 12 });
    const january = await vat.computeVatFigures({ year: 2027, month: 1 });
    expect({ december: december[field], january: january[field] }).toEqual({ december: 0, january: 100_000 });
    await bank.createCashInvoiceEntry(actor, { invoiceId: final.id, date: "2027-01-25", amount: 10_000 }, "2027-01-25");
    if (treatment !== "drittland") {
      expect((await vat.zmOverview({ year: 2027, month: 41 })).zeilen).toEqual([
        { ustId: "ATU12345678", art: treatment === "reverse_charge" ? "S" : "L", betrag: 100_000 },
      ]);
    }
    await invoices.cancelInvoice(actor, final.id, "2027-02-12");
    await finalInvoice(request.id, treatment, "2027-03-12");
    expect(await Promise.all([1, 2, 3].map(async (month) => (await vat.computeVatFigures({ year: 2027, month }))[field]))).toEqual([100_000, 0, 0]);
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  });

  it("SKR04/Ist: verschiebt auch das Skonto der EU-Anforderung erst zur Leistung", async () => {
    await sql`update company set kontenrahmen='SKR04', versteuerung='ist'`;
    await chain("reverse_charge", true);
    const december = await vat.computeVatFigures({ year: 2026, month: 12 });
    const january = await vat.computeVatFigures({ year: 2027, month: 1 });
    expect({ december: december.kz21, january: january.kz21 }).toEqual({ december: 0, january: 99_400 });
  });

  it("Korrektur der EU-Schlussleistung mindert im Änderungsmonat, eine spätere Zahlung meldet nichts doppelt", async () => {
    const { final } = await chain("reverse_charge");
    const correction = await invoices.createCorrection(actor, final.id, "2027-02-12");
    // Den Rest von 700 € ausdrücklich wählen. Der Entwurf enthält die ganze Leistung ohne Gegenzeile (#3222).
    expect(correction.gross).toBe(-100_000);
    await invoices.updateDraft(actor, correction.id, {
      contactId,
      issueDate: correction.issueDate,
      serviceFrom: final.serviceFrom,
      serviceTo: final.serviceTo,
      paymentTermDays: 0,
      format: correction.format,
      note: "",
      taxTreatment: "reverse_charge",
      lines: [{ description: "EU-Beratung", quantity: 1000, unit: "Psch.", unitPrice: -70_000, taxRate: 0 }],
    });
    await invoices.finalizeInvoice(actor, correction.id, kleinunternehmerStand);
    await bank.createCashInvoiceEntry(actor, { invoiceId: final.id, date: "2027-03-12", amount: 70_000 }, "2027-03-12");
    const periods = await Promise.all([1, 2, 3].map((month) => vat.computeVatFigures({ year: 2027, month })));
    expect(periods.map((period) => ({ journal: period.kz21 }))).toEqual([{ journal: 100_000 }, { journal: -70_000 }, { journal: 0 }]);
    expect((await vat.zmOverview({ year: 2027, month: 41 })).zeilen).toEqual([{ ustId: "ATU12345678", art: "S", betrag: 30_000 }]);
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  });

  it("SKR04/Ist: Forderungsausfall nach der EU-Leistung mindert die vollständige Meldebasis nur einmal", async () => {
    await sql`update company set kontenrahmen='SKR04', versteuerung='ist'`;
    const { final } = await chain("reverse_charge");
    await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: final.id, date: "2027-02-12", amount: 500 });
    const periods = await Promise.all([1, 2].map((month) => vat.computeVatFigures({ year: 2027, month })));
    expect(periods.map((period) => ({ journal: period.kz21 }))).toEqual([{ journal: 100_000 }, { journal: -500 }]);
    expect((await vat.zmOverview({ year: 2027, month: 41 })).zeilen).toEqual([{ ustId: "ATU12345678", art: "S", betrag: 99_500 }]);
  });

  it("IGL: Januarerlös und erst im Februar ausgestellte Schlussrechnung behalten unterschiedliche Meldezeitpunkte", async () => {
    await chain("ig_lieferung", false, "2027-02-10");
    const periods = await Promise.all([1, 2].map((month) => vat.computeVatFigures({ year: 2027, month })));
    expect(periods.map((period) => ({ journal: period.kz41 }))).toEqual([{ journal: 0 }, { journal: 100_000 }]);
    const [january] = await sql`select sum(l.credit-l.debit)::int as revenue from journal_entries e join journal_lines l on l.entry_id=e.id
      where e.date >= '2027-01-01' and e.date < '2027-02-01' and l.account='8125'`;
    expect(january!.revenue).toBe(100_000);
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  });

  it.each(["2027-01-10", "2028-02-10"])("IGL: Januarmeldung nach Dezemberlieferung enthält auch bei Schlussrechnung vom %s die Anzahlung", async (datum) => {
    await chain("ig_lieferung", false, datum, "2026-12-20");
    const periods = await Promise.all(
      [
        { year: 2026, month: 12 },
        { year: 2027, month: 1 },
      ].map((period) => vat.computeVatFigures(period)),
    );
    expect(periods.map((period) => ({ journal: period.kz41 }))).toEqual([{ journal: 0 }, { journal: 100_000 }]);
    expect((await vat.zmOverview({ year: 2027, month: 41 })).zeilen).toEqual([{ ustId: "ATU12345678", art: "L", betrag: 100_000 }]);
  });

  it.each([
    [100_000, false, "1.000,00"],
    [30_000, false, "300,00"],
    [100_000, true, "994,00"],
  ] as const)("Berichtigungshinweis zur verspäteten IGL über %i Cent mit Skonto %s nennt %s Euro", async (total, skonto, euro) => {
    const januar = await vat.saveDraft(actor, { year: 2027, month: 1 }, { mode: "berechnet" });
    await sql`update vat_returns set status = 'sent', sent_at = now() - interval '1 day' where id = ${januar.id}`;
    const { final } = await chain("ig_lieferung", skonto, "2027-03-10", "2026-12-20", total);
    const hinweis = await invoices.leistungsmonatHinweisFuer(final);
    expect(hinweis).toContain("Voranmeldung 01/2027");
    expect(hinweis).toContain(`netto ${euro}`);
  });

  it.each([
    ["SKR03", "soll", false, 100_000],
    ["SKR04", "ist", true, 99_400],
  ] as const)("Einzelunternehmen %s/%s: EU-Anzahlung mit Skonto %s erst im Meldemonat", async (rahmen, modus, skonto, betrag) => {
    await sql`update company set rechtsform='einzelunternehmen', kontenrahmen=${rahmen}, versteuerung=${modus}`;
    const { request } = await chain("ig_lieferung", skonto, "2027-03-10", "2026-12-20", 100_000, "2026-12-15", false);
    expect(request.igAdvanceOnDelivery).toBe(true);
    expect((await vat.computeVatFigures({ year: 2026, month: 12 })).kz41).toBe(0);
    expect((await vat.zmOverview({ year: 2026, month: 44 })).zeilen).toEqual([]);
    expect((await vat.computeVatFigures({ year: 2027, month: 1 })).kz41).toBe(betrag);
    expect((await vat.zmOverview({ year: 2027, month: 41 })).zeilen).toEqual([{ ustId: "ATU12345678", art: "L", betrag }]);
    expect((await vat.computeVatFigures({ year: 2027, month: 3 })).kz41).toBe(0);
  });

  it("EÜR: Berichtigungshinweis enthält neben dem Schlussrest auch die EU-Anzahlung abzüglich Skonto", async () => {
    await sql`update company set rechtsform='einzelunternehmen', versteuerung='ist'`;
    const januar = await vat.saveDraft(actor, { year: 2027, month: 1 }, { mode: "berechnet" });
    await sql`update vat_returns set status = 'sent', sent_at = now() - interval '1 day' where id = ${januar.id}`;
    const { final } = await chain("ig_lieferung", true, "2027-03-10", "2026-12-20", 100_000, null, false);
    const hinweis = await invoices.leistungsmonatHinweisFuer(final);
    expect(hinweis).toContain("Voranmeldung 01/2027");
    expect(hinweis).toContain("netto 994,00");
  });

  it("Storno einer bezahlten EÜR-Anforderung nach Bilanzbeginn bleibt ohne Kz 41", async () => {
    await sql`update company set rechtsform='einzelunternehmen'`;
    const request = await anforderung("ig_lieferung", false, null, false);
    await sql`insert into year_closings(year) values (2026)`;
    const wechsel = await import("../gewinnermittlung/index.ts");
    const entwurf = await wechsel.bilanzEntwurf({ year: 2027, kind: "wechsel" }, "2027-01-02");
    await wechsel.bilanzFestschreiben(
      actor,
      {
        year: entwurf.year,
        kind: entwurf.kind,
        stand: entwurf.stand,
        balances: entwurf.balances,
        bestaetigt: true,
        corrections: [{ bezeichnung: "Erhaltene Anzahlung", betrag: -30_000, begruendung: "EÜR-Vorjahresanzahlung" }],
      },
      "2027-01-02",
    );
    const storno = await invoices.cancelInvoice(actor, request.id, "2027-01-20");
    expect((await vat.computeVatFigures({ year: 2027, month: 1 })).kz41).toBe(0);
    expect((await vat.zmOverview({ year: 2027, month: 41 })).zeilen).toEqual([]);
    expect(storno.igAdvanceOnDelivery).toBe(true);
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  });

  it("ZM: Der gesamte Lieferbetrag zählt zur USt-IdNr. bei Ausführung", async () => {
    await sql`update company set rechtsform='einzelunternehmen'`;
    const request = await anforderung("ig_lieferung", false, null, false);
    await sql`update contacts set ust_id='ATU87654321' where id=${contactId}`;
    const final = await finalInvoice(request.id, "ig_lieferung", "2027-01-20", "2027-01-20", 100_000, false);
    expect(final.buyer?.ustId).toBe("ATU87654321");
    expect((await vat.zmOverview({ year: 2027, month: 41 })).zeilen).toEqual([{ ustId: "ATU87654321", art: "L", betrag: 100_000 }]);
  });

  it("Eine vor der Lieferung stornierte Schlussrechnung verschiebt keine spätere Abrechnung derselben Anzahlung", async () => {
    await sql`update company set rechtsform='einzelunternehmen'`;
    const { request, final } = await chain("ig_lieferung", false, "2027-01-11", "2027-05-01", 100_000, null, false);
    await invoices.cancelInvoice(actor, final.id, "2027-02-02");
    await finalInvoice(request.id, "ig_lieferung", "2027-03-03", "2027-03-03", 100_000, false);
    expect(await Promise.all([2, 3, 5].map(async (month) => (await vat.computeVatFigures({ year: 2027, month })).kz41))).toEqual([0, 100_000, 0]);
    expect((await vat.zmOverview({ year: 2027, month: 41 })).zeilen).toEqual([{ ustId: "ATU12345678", art: "L", betrag: 100_000 }]);
    expect((await vat.zmOverview({ year: 2027, month: 42 })).zeilen).toEqual([]);
  });

  it("eine bloße Anforderung für die erwartete IGL löst keinen Berichtigungshinweis aus", async () => {
    const januar = await vat.saveDraft(actor, { year: 2027, month: 1 }, { mode: "berechnet" });
    await sql`update vat_returns set status = 'sent', sent_at = now() - interval '1 day' where id = ${januar.id}`;
    const { request } = await chain("ig_lieferung", false, "2027-04-10", "2027-03-20", 100_000, "2027-01-20");
    expect(await invoices.leistungsmonatHinweisFuer(request)).toBeNull();
    expect((await vat.computeVatFigures({ year: 2027, month: 1 })).kz41).toBe(0);
  });

  it("R2: IGL mit Null-Schlussrest realisiert im Januar und meldet die ganze Anzahlung erst im Rechnungsmonat", async () => {
    await sql`update company set kontenrahmen='SKR04', versteuerung='ist'`;
    await chain("ig_lieferung", false, "2027-02-10", "2027-01-20", 30_000);
    const periods = await Promise.all([1, 2].map((month) => vat.computeVatFigures({ year: 2027, month })));
    expect(periods.map((period) => ({ journal: period.kz41 }))).toEqual([{ journal: 0 }, { journal: 30_000 }]);
    const [january] = await sql`select sum(l.credit-l.debit)::int as revenue from journal_entries e join journal_lines l on l.entry_id=e.id
      where e.date >= '2027-01-01' and e.date < '2027-02-01' and l.account='4125'`;
    expect(january!.revenue).toBe(30_000);
    expect((await vat.zmOverview({ year: 2027, month: 41 })).zeilen).toEqual([{ ustId: "ATU12345678", art: "L", betrag: 30_000 }]);
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  });

  it("R2: aufgehobene EU-Anzahlung mit Skonto erhöht nur die im Änderungsmonat zurückgenommene Entgeltminderung", async () => {
    const { request } = await chain("reverse_charge", true);
    const [cash] = await sql`select id from cash_entries where invoice_id=${request.id} and reverses_id is null`;
    await bank.reverseCashEntry(actor, cash!.id, "2027-02-12");
    await bank.createCashInvoiceEntry(actor, { invoiceId: request.id, date: "2027-03-12", amount: 30_000 }, "2027-03-12");
    const periods = await Promise.all([1, 2, 3].map((month) => vat.computeVatFigures({ year: 2027, month })));
    expect(periods.map((period) => ({ journal: period.kz21 }))).toEqual([{ journal: 99_400 }, { journal: 600 }, { journal: 0 }]);
    expect((await vat.zmOverview({ year: 2027, month: 41 })).zeilen).toEqual([{ ustId: "ATU12345678", art: "S", betrag: 100_000 }]);
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  });
});
