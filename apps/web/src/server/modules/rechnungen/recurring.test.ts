import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

describe.skipIf(!testDatabaseUrl)("Wiederkehrende Rechnungen (Postgres)", () => {
  let recurring: typeof import("./recurring.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  let contactId: string;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    recurring = await import("./recurring.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate journal_lines, journal_entries, invoice_lines, invoices, recurring_invoices, invoice_number_counters,
      contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456',
              '198/113/10010', 'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    const contact = await contacts.createContact(actor, {
      kundennummer: "10001",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "rechnung@nordwerk.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    contactId = contact.id;
  });

  const template = (overrides: Partial<import("./recurring.ts").RecurringInput> = {}) => ({
    name: "Wartung Nordwerk",
    active: true,
    contactId,
    format: "zugferd" as const,
    paymentTermDays: 14,
    note: "Abrechnung {zeitraum}",
    taxTreatment: "regulaer" as const,
    exemptionReason: "",
    lines: [{ description: "Wartung {monat} {jahr}", quantity: 1000, unit: "Psch." as const, unitPrice: 50_000, taxRate: 1900 as const }],
    recurrence: "P1M",
    nextDate: "2026-08-31",
    endDate: null,
    servicePeriod: "laufend" as const,
    mode: "entwurf" as const,
    ...overrides,
  });

  it("übernimmt die Einleitung mit Platzhaltern in die Rechnung", async () => {
    await recurring.createRecurring(actor, template({ intro: "Leistungen {zeitraum} gemäß Wartungsvertrag", nextDate: "2026-09-30", endDate: "2026-09-30" }));
    await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand);
    const rows = await sql`select intro, note from invoices`;
    expect(rows.map((r) => ({ ...r }))).toEqual([{ intro: "Leistungen September 2026 gemäß Wartungsvertrag", note: "Abrechnung September 2026" }]);
  });

  it("übernimmt den gewählten Aufbewahrungshinweis aus der Vorlage in jeden Lauf und lässt ihn wieder ausschalten", async () => {
    const input = template({ ...{ propertyRetention: true }, nextDate: "2026-09-30", endDate: "2026-10-30" });
    const created = await recurring.createRecurring(actor, input);
    expect(created).toMatchObject({ propertyRetention: true });
    expect((await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand)).created).toBe(1);
    const disabled = { ...input, propertyRetention: false, nextDate: "2026-10-30" };
    await recurring.updateRecurring(actor, created.id, disabled);
    expect((await recurring.runDueRecurring("2026-10-30", kleinunternehmerStand)).created).toBe(1);
    const rows = await sql`select property_retention from invoices order by issue_date`;
    expect(rows.map((row) => row.property_retention)).toEqual([true, false]);
  });

  it("übernimmt gegliederte Positionsnummern aus der Vorlage in die Rechnung (#2259)", async () => {
    const created = await recurring.createRecurring(actor, template({ groupedNumbering: true, nextDate: "2026-09-30", endDate: "2026-09-30" }));
    expect(created).toMatchObject({ groupedNumbering: true });
    expect((await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand)).created).toBe(1);
    expect((await sql`select grouped_numbering from invoices`).map((row) => row.grouped_numbering)).toEqual([true]);
  });

  it("übernimmt den Text zur Position mit Platzhaltern in die Rechnung", async () => {
    const lines = [{ ...template().lines[0]!, detail: "Leistungszeitraum {zeitraum}\nlaut Wartungsvertrag" }];
    await recurring.createRecurring(actor, template({ lines, nextDate: "2026-09-30", endDate: "2026-09-30" }));
    await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand);
    const rows = await sql`select description, detail from invoice_lines`;
    expect(rows.map((r) => ({ ...r }))).toEqual([{ description: "Wartung September 2026", detail: "Leistungszeitraum September 2026\nlaut Wartungsvertrag" }]);
  });

  it("Vorlagen von vor dem Text zur Position erzeugen Positionen ohne Text", async () => {
    const created = await recurring.createRecurring(actor, template({ nextDate: "2026-09-30", endDate: "2026-09-30" }));
    await sql`update recurring_invoices set lines = jsonb_build_array((lines -> 0) - 'detail') where id = ${created.id}`;
    await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand);
    const [line] = await sql`select detail from invoice_lines`;
    expect(line?.detail).toBe("");
  });

  it("speichert vier Monate und holt Termine am Monatsende mit dem laufenden Leistungszeitraum nach", async () => {
    const { id } = await recurring.createRecurring(actor, template({ recurrence: "P4M", nextDate: "2027-01-31", endDate: "2028-01-31" }));
    expect(await recurring.runDueRecurring("2027-09-30", kleinunternehmerStand)).toMatchObject({ created: 3, errors: [] });
    const rows = await sql`select issue_date::text, service_from::text, service_to::text
      from invoices where recurring_id = ${id} order by issue_date`;
    expect(rows).toEqual([
      { issue_date: "2027-01-31", service_from: "2027-01-01", service_to: "2027-04-30" },
      { issue_date: "2027-05-31", service_from: "2027-05-01", service_to: "2027-08-31" },
      { issue_date: "2027-09-30", service_from: "2027-09-01", service_to: "2027-12-31" },
    ]);
    expect((await recurring.getRecurring(id))?.recurring).toMatchObject({ recurrence: "P4M", nextDate: "2028-01-31", anchorDay: 31, active: true });
    expect(await recurring.runDueRecurring("2027-09-30", kleinunternehmerStand)).toMatchObject({ created: 0, errors: [] });
    expect(await recurring.runDueRecurring("2028-01-31", kleinunternehmerStand)).toMatchObject({ created: 1, errors: [] });
    expect((await recurring.getRecurring(id))?.recurring).toMatchObject({ nextDate: "2028-05-31", active: false });
  });

  it("erzeugt für eine GmbH nach drei Jahren wieder einen Entwurf ohne Leistungszeitraum", async () => {
    await sql`update company set rechtsform = 'gmbh', kontenrahmen = 'SKR04', versteuerung = 'soll'`;
    const { id } = await recurring.createRecurring(actor, template({ recurrence: "P3Y", nextDate: "2028-02-29", servicePeriod: "keiner" }));
    expect(await recurring.runDueRecurring("2028-02-29", kleinunternehmerStand)).toMatchObject({ created: 1, errors: [] });
    expect((await recurring.getRecurring(id))?.recurring).toMatchObject({ nextDate: "2031-02-28", anchorDay: 29 });
    expect(await recurring.runDueRecurring("2031-02-28", kleinunternehmerStand)).toMatchObject({ created: 1, errors: [] });
    expect(await sql`select issue_date::text, service_from, service_to from invoices where recurring_id = ${id} order by issue_date`).toEqual([
      { issue_date: "2028-02-29", service_from: null, service_to: null },
      { issue_date: "2031-02-28", service_from: null, service_to: null },
    ]);
  });

  it("legt gültige Nachholtermine an und pausiert vor einem nicht darstellbaren Leistungszeitraum", async () => {
    const { id } = await recurring.createRecurring(actor, template({ recurrence: "P4M", nextDate: "9999-04-30", paymentTermDays: 0 }));
    const result = await recurring.runDueRecurring("9999-12-31", kleinunternehmerStand);
    expect(result.created).toBe(2);
    expect(result.errors).toEqual([expect.stringContaining("außerhalb des darstellbaren Kalenders")]);
    expect((await recurring.getRecurring(id))?.recurring).toMatchObject({ nextDate: "9999-12-30", active: false });
    expect(await recurring.runDueRecurring("9999-12-31", kleinunternehmerStand)).toMatchObject({ created: 0, errors: [] });
  });

  it("berücksichtigt die Fälligkeit eines gültigen Termins im ersten Kalenderjahr", async () => {
    const { id } = await recurring.createRecurring(
      actor,
      template({
        recurrence: "P9998Y",
        nextDate: "0001-01-31",
        paymentTermDays: 30,
        servicePeriod: "keiner",
      }),
    );
    expect(await recurring.runDueRecurring("0001-01-31", kleinunternehmerStand)).toMatchObject({ created: 1, errors: [] });
    expect(await sql`select due_date::text from invoices where recurring_id = ${id}`).toEqual([{ due_date: "0001-03-02" }]);
    expect((await recurring.getRecurring(id))?.recurring.nextDate).toBe("9999-01-31");
  });

  it("pausiert vor einer Fälligkeit außerhalb des Kalenders und erhält die vorherige Rechnung", async () => {
    const { id } = await recurring.createRecurring(
      actor,
      template({
        recurrence: "P4M",
        nextDate: "9999-08-31",
        paymentTermDays: 30,
        servicePeriod: "keiner",
      }),
    );
    expect(await recurring.runDueRecurring("9999-12-31", kleinunternehmerStand)).toMatchObject({
      created: 1,
      errors: [expect.stringContaining("Fälligkeit außerhalb des darstellbaren Kalenders")],
    });
    expect(await sql`select due_date::text from invoices where recurring_id = ${id}`).toEqual([{ due_date: "9999-09-30" }]);
    expect((await recurring.getRecurring(id))?.recurring).toMatchObject({ nextDate: "9999-12-31", active: false });
  });

  it("holt verpasste Termine als Entwürfe nach, mit Platzhaltern und Leistungszeitraum", async () => {
    const created = await recurring.createRecurring(actor, template());
    expect(await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand)).toEqual({ created: 2, finalized: 0, mailed: 0, errors: [] });
    const rows = await sql`select i.issue_date::text, i.service_from::text, i.service_to::text, i.status, i.note, l.description
      from invoices i join invoice_lines l on l.invoice_id = i.id order by i.issue_date`;
    expect(rows.map((r) => ({ ...r }))).toEqual([
      {
        issue_date: "2026-08-31",
        service_from: "2026-08-01",
        service_to: "2026-08-31",
        status: "draft",
        note: "Abrechnung August 2026",
        description: "Wartung August 2026",
      },
      {
        issue_date: "2026-09-30",
        service_from: "2026-09-01",
        service_to: "2026-09-30",
        status: "draft",
        note: "Abrechnung September 2026",
        description: "Wartung September 2026",
      },
    ]);
    const [after] = await sql`select next_date::text, active from recurring_invoices where id = ${created.id}`;
    expect(after).toEqual({ next_date: "2026-10-31", active: true });
    // Ein zweiter Lauf am selben Tag legt nichts doppelt an
    expect((await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand)).created).toBe(0);
  });

  it("wöchentlich: Termine über den Jahreswechsel, Leistungszeitraum je Woche (#1691)", async () => {
    const created = await recurring.createRecurring(actor, template({ recurrence: "P1W", nextDate: "2026-12-21" }));
    expect(created).toMatchObject({ recurrence: "P1W" });
    expect((await recurring.runDueRecurring("2027-01-05", kleinunternehmerStand)).created).toBe(3);
    const rows = await sql`select issue_date, service_from, service_to, note from invoices order by issue_date`;
    expect(rows.map((r) => [r.issue_date, r.service_from, r.service_to, r.note])).toEqual([
      ["2026-12-21", "2026-12-21", "2026-12-27", "Abrechnung 21.12.2026 – 27.12.2026"],
      ["2026-12-28", "2026-12-28", "2027-01-03", "Abrechnung 28.12.2026 – 03.01.2027"],
      ["2027-01-04", "2027-01-04", "2027-01-10", "Abrechnung 04.01.2027 – 10.01.2027"],
    ]);
    const [next] = await sql`select next_date from recurring_invoices where id = ${created.id}`;
    expect(next!.next_date).toBe("2027-01-11");
  });

  it("alle 2 Wochen, vergangener Zeitraum; Wechsel auf Monate; unbekannte Intervalle abgelehnt", async () => {
    const input = template({ recurrence: "P2W", nextDate: "2026-11-23", servicePeriod: "vorher" });
    const created = await recurring.createRecurring(actor, input);
    expect((await recurring.runDueRecurring("2026-12-07", kleinunternehmerStand)).created).toBe(2);
    const rows = await sql`select issue_date, service_from, service_to from invoices order by issue_date`;
    expect(rows.map((r) => [r.issue_date, r.service_from, r.service_to])).toEqual([
      ["2026-11-23", "2026-11-09", "2026-11-22"],
      ["2026-12-07", "2026-11-23", "2026-12-06"],
    ]);
    const monthly = await recurring.updateRecurring(actor, created.id, { ...input, recurrence: "P1M", nextDate: "2026-12-21" });
    expect(monthly).toMatchObject({ recurrence: "P1M" });
    await expect(recurring.updateRecurring(actor, created.id, { ...input, recurrence: "P3W" })).rejects.toThrow("Intervall nicht unterstützt.");
    await expect(recurring.createRecurring(actor, template({ recurrence: "P1Y1M" }))).rejects.toThrow("Intervall nicht unterstützt.");
  });

  it("vierteljährlich am Quartalsende rechnet das abgelaufene Quartal ab (#2516)", async () => {
    const input = template({ recurrence: "P3M", nextDate: "2026-12-31", servicePeriod: "bis", note: "Wartung {quartal}: {zeitraum}" });
    const created = await recurring.createRecurring(actor, input);
    expect(created).toMatchObject({ servicePeriod: "bis", anchorDay: 31 });
    expect((await recurring.runDueRecurring("2027-03-31", kleinunternehmerStand)).created).toBe(2);
    const rows = await sql`select issue_date, service_from, service_to, note from invoices order by issue_date`;
    expect(rows.map((r) => [r.issue_date, r.service_from, r.service_to, r.note])).toEqual([
      ["2026-12-31", "2026-10-01", "2026-12-31", "Wartung Q4: Oktober – Dezember 2026"],
      ["2027-03-31", "2027-01-01", "2027-03-31", "Wartung Q1: Januar – März 2027"],
    ]);
  });

  it("Vorauszahlung mit Vorlauf: die Rechnung vom 17.12. trägt den Januar, jährlich das ganze Folgejahr", async () => {
    const monat = template({ nextDate: "2026-12-17", servicePeriod: "folgend", note: "Abo {monat} {jahr}: {zeitraum}" });
    const created = await recurring.createRecurring(actor, monat);
    expect(created).toMatchObject({ servicePeriod: "folgend", anchorDay: 17 });
    await recurring.createRecurring(actor, template({ recurrence: "P1Y", nextDate: "2026-12-17", servicePeriod: "folgend", note: "Abo {zeitraum}" }));
    expect((await recurring.runDueRecurring("2027-01-17", kleinunternehmerStand)).created).toBe(3);
    const rows = await sql`select issue_date, service_from, service_to, note from invoices order by issue_date, note`;
    expect(rows.map((r) => [r.issue_date, r.service_from, r.service_to, r.note])).toEqual([
      ["2026-12-17", "2027-01-01", "2027-01-31", "Abo Januar 2027: Januar 2027"],
      ["2026-12-17", "2027-01-01", "2027-12-31", "Abo Januar – Dezember 2027"],
      ["2027-01-17", "2027-02-01", "2027-02-28", "Abo Februar 2027: Februar 2027"],
    ]);
  });

  it("alle 2 Wochen mit Vorlauf: der Zeitraum beginnt am nächsten Termin", async () => {
    await recurring.createRecurring(actor, template({ recurrence: "P2W", nextDate: "2026-11-23", servicePeriod: "folgend" }));
    expect((await recurring.runDueRecurring("2026-12-07", kleinunternehmerStand)).created).toBe(2);
    const rows = await sql`select issue_date, service_from, service_to from invoices order by issue_date`;
    expect(rows.map((r) => [r.issue_date, r.service_from, r.service_to])).toEqual([
      ["2026-11-23", "2026-12-07", "2026-12-20"],
      ["2026-12-07", "2026-12-21", "2027-01-03"],
    ]);
  });

  it("ab Rechnungsdatum: am 31. schließen die Zeiträume auch über den Februar lückenlos an (#4581)", async () => {
    await recurring.createRecurring(actor, template({ nextDate: "2027-01-31", servicePeriod: "ab", note: "Wartung {zeitraum}" }));
    await recurring.createRecurring(actor, template({ recurrence: "P1Y", nextDate: "2026-11-22", servicePeriod: "ab", note: "Wartung {zeitraum}" }));
    expect((await recurring.runDueRecurring("2027-03-31", kleinunternehmerStand)).created).toBe(4);
    const rows = await sql`select issue_date, service_from, service_to, note from invoices order by issue_date`;
    expect(rows.map((r) => [r.issue_date, r.service_from, r.service_to, r.note])).toEqual([
      ["2026-11-22", "2026-11-22", "2027-11-21", "Wartung 22.11.2026 – 21.11.2027"],
      ["2027-01-31", "2027-01-31", "2027-02-27", "Wartung 31.01.2027 – 27.02.2027"],
      ["2027-02-28", "2027-02-28", "2027-03-30", "Wartung 28.02.2027 – 30.03.2027"],
      ["2027-03-31", "2027-03-31", "2027-04-29", "Wartung 31.03.2027 – 29.04.2027"],
    ]);
  });

  it("bis zum Vortag: rechnet rückwirkend und schließt über den Februar lückenlos an (#4633)", async () => {
    await recurring.createRecurring(actor, template({ nextDate: "2027-01-31", servicePeriod: "vortag", note: "Wartung {zeitraum}" }));
    await recurring.createRecurring(actor, template({ recurrence: "P1Y", nextDate: "2026-11-15", servicePeriod: "vortag", note: "Wartung {zeitraum}" }));
    expect((await recurring.runDueRecurring("2027-03-31", kleinunternehmerStand)).created).toBe(4);
    const rows = await sql`select issue_date, service_from, service_to, note from invoices order by issue_date`;
    expect(rows.map((r) => [r.issue_date, r.service_from, r.service_to, r.note])).toEqual([
      ["2026-11-15", "2025-11-15", "2026-11-14", "Wartung 15.11.2025 – 14.11.2026"],
      ["2027-01-31", "2026-12-31", "2027-01-30", "Wartung 31.12.2026 – 30.01.2027"],
      ["2027-02-28", "2027-01-31", "2027-02-27", "Wartung 31.01.2027 – 27.02.2027"],
      ["2027-03-31", "2027-02-28", "2027-03-30", "Wartung 28.02.2027 – 30.03.2027"],
    ]);
  });

  it("Wechsel von Wochen auf Monate nimmt den Ankertag vom nächsten Termin, auch wenn er unverändert bleibt", async () => {
    const input = template({ recurrence: "P2W", nextDate: "2026-11-23" });
    const created = await recurring.createRecurring(actor, input);
    await recurring.runDueRecurring("2026-11-23", kleinunternehmerStand);
    const [after] = await sql`select next_date from recurring_invoices where id = ${created.id}`;
    expect(after!.next_date).toBe("2026-12-07");
    const monthly = await recurring.updateRecurring(actor, created.id, { ...input, recurrence: "P1M", nextDate: "2026-12-07" });
    expect(monthly.anchorDay).toBe(7);
  });

  it("schreibt fest und endet nach dem Enddatum", async () => {
    const created = await recurring.createRecurring(actor, template({ mode: "festschreiben", nextDate: "2026-09-01", endDate: "2026-10-15" }));
    expect(await recurring.runDueRecurring("2026-12-01", kleinunternehmerStand)).toEqual({ created: 2, finalized: 2, mailed: 0, errors: [] });
    const numbers = await sql`select number from invoices where status = 'final' order by number`;
    expect(numbers.map((r) => r.number)).toEqual(["2026-001", "2026-002"]);
    const [after] = await sql`select active from recurring_invoices where id = ${created.id}`;
    expect(after?.active).toBe(false);
  });

  it("vergibt die Nummern fälliger Vorlagen nach Termin und Namen, nicht in der Reihenfolge der Tabelle (#3428)", async () => {
    // Weder in der erwarteten Reihenfolge angelegt noch in deren Umkehrung; in Tabellenreihenfolge bekäme Hosting die erste Nummer
    // Verschiedene Zahlungsziele: sonst kämen Vorlagen desselben Kunden auf eine Rechnung (#2462)
    for (const [name, nextDate, paymentTermDays] of [
      ["Hosting", "2026-10-01", 14],
      ["Wartung", "2026-09-30", 14],
      ["Abrechnung", "2026-10-01", 30],
    ] as const) {
      await recurring.createRecurring(actor, template({ name, nextDate, paymentTermDays, mode: "festschreiben" }));
    }
    expect(await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand)).toMatchObject({ finalized: 3, errors: [] });
    const rows = await sql`select r.name, i.number from invoices i join recurring_invoices r on r.id = i.recurring_id order by i.number`;
    expect(rows.map((r) => [r.number, r.name])).toEqual([
      ["2026-001", "Wartung"],
      ["2026-002", "Abrechnung"],
      ["2026-003", "Hosting"],
    ]);
  });

  it("vergibt die Nummern bei gleichem Termin nach dem Namen, auch wenn die id umgekehrt sortiert (#3428)", async () => {
    const vorlage = (name: string, paymentTermDays = 14) => template({ name, nextDate: "2026-10-01", mode: "festschreiben", paymentTermDays });
    for (const _ of [1, 2]) await recurring.createRecurring(actor, vorlage("noch ohne Namen"));
    // Die größere id bekommt den Namen, der vorne steht: Nach Termin und id allein bekäme Hosting die erste Nummer
    const [kleinere, groessere] = await sql`select id from recurring_invoices order by id`;
    await recurring.updateRecurring(actor, kleinere!.id, vorlage("Hosting"));
    await recurring.updateRecurring(actor, groessere!.id, vorlage("Abrechnung", 30));
    expect(await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand)).toMatchObject({ finalized: 2, errors: [] });
    const rows = await sql`select r.name, i.number from invoices i join recurring_invoices r on r.id = i.recurring_id order by i.number`;
    expect(rows.map((r) => [r.number, r.name])).toEqual([
      ["2026-001", "Abrechnung"],
      ["2026-002", "Hosting"],
    ]);
  });

  it("vergibt die Nummern bei gleichem Termin und Namen nach der id der Vorlage (#3428)", async () => {
    // Angelegt in zufälliger Reihenfolge der ids; nur eine von 24 träfe die erwartete
    for (const paymentTermDays of [14, 21, 28, 30]) {
      await recurring.createRecurring(actor, template({ nextDate: "2026-10-01", mode: "festschreiben", paymentTermDays }));
    }
    expect(await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand)).toMatchObject({ finalized: 4, errors: [] });
    const nachNummer = await sql`select recurring_id from invoices order by number`;
    const nachId = await sql`select id from recurring_invoices order by id`;
    expect(nachNummer.map((r) => r.recurring_id)).toEqual(nachId.map((r) => r.id));
  });

  it("schreibt die Rechnung aus einer Vorlage mit einer Position zu 0,00 € fest, die Position bleibt (#2430)", async () => {
    const lines = [...template().lines, { description: "Anfahrt", quantity: 1000, unit: "Psch." as const, unitPrice: 0, taxRate: 1900 as const }];
    await recurring.createRecurring(actor, template({ mode: "festschreiben", nextDate: "2026-10-01", lines }));
    expect(await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand)).toEqual({ created: 1, finalized: 1, mailed: 0, errors: [] });
    const [row] = await sql`select status, net from invoices`;
    expect(row).toMatchObject({ status: "final", net: 50_000 });
    const zeilen = await sql`select description, quantity, unit_price from invoice_lines order by position`;
    expect(zeilen.at(-1)).toMatchObject({ description: "Anfahrt", quantity: 1000, unit_price: 0 });
  });

  it("wartet bei einer Position zu 0 % als Entwurf auf die Bestätigung, ohne Mail (#3550)", async () => {
    const lines = [...template().lines, { description: "Gerichtskosten", quantity: 1000, unit: "Psch." as const, unitPrice: 12_000, taxRate: 0 as const }];
    const created = await recurring.createRecurring(actor, template({ mode: "festschreiben", sendByMail: true, nextDate: "2026-10-01", lines }));
    const result = await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand);
    expect(result).toMatchObject({ created: 1, finalized: 0, mailed: 0 });
    expect(result.errors[0]).toContain("0 %");
    expect(await sql`select status, number from invoices`).toEqual([{ status: "draft", number: null }]);
    const [after] = await sql`select last_error from recurring_invoices where id = ${created.id}`;
    expect(after?.last_error).toContain("als Entwurf angelegt");
  });

  it("lässt den Entwurf stehen, wenn das Festschreiben scheitert", async () => {
    await sql`update company set iban = ''`;
    const created = await recurring.createRecurring(actor, template({ mode: "festschreiben", nextDate: "2026-10-01" }));
    const result = await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand);
    expect(result).toMatchObject({ created: 1, finalized: 0 });
    expect(result.errors[0]).toContain("IBAN fehlt");
    const [row] = await sql`select status from invoices`;
    expect(row?.status).toBe("draft");
    const [after] = await sql`select last_error, next_date::text from recurring_invoices where id = ${created.id}`;
    expect(after).toMatchObject({ next_date: "2026-11-01" });
    expect(after?.last_error).toContain("als Entwurf angelegt");
  });

  it("ein unerwarteter Fehler einer Vorlage hält die übrigen nicht auf", async () => {
    const broken = await recurring.createRecurring(actor, template({ name: "Kaputt", nextDate: "2026-10-01" }));
    // Betrag jenseits von bigint (2^63): das Anlegen scheitert in Postgres
    await sql`update recurring_invoices set lines = jsonb_set(lines, '{0,unitPrice}', '100000000000000000000') where id = ${broken.id}`;
    await recurring.createRecurring(actor, template({ name: "Heil", nextDate: "2026-10-01" }));
    const result = await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand);
    expect(result.created).toBe(1);
    // „Interner Fehler“ mit der Fehler-ID der Zeile im Log, damit der Betreiber sie findet (#1860)
    const intern = /^Interner Fehler \(Fehler-ID [0-9a-f]{8}\)\. Details stehen im Server-Log\.$/;
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.replace(/^Kaputt: /, "")).toMatch(intern);
    const [after] = await sql`select last_error, next_date::text from recurring_invoices where id = ${broken.id}`;
    expect(after).toMatchObject({ next_date: "2026-10-01" });
    expect(after?.last_error).toBe(result.errors[0]!.replace(/^Kaputt: /, ""));
  });

  it("pausiert jemand die Vorlage während des Laufs, bleibt sie pausiert", async () => {
    const created = await recurring.createRecurring(actor, template({ nextDate: "2026-09-30" }));
    // Pausieren in der Oberfläche, während der Lauf den Entwurf anlegt: zwischen dem Lesen der Vorlage und dem Zurückschreiben
    await sql.unsafe(`create function pause_waehrend_lauf() returns trigger language plpgsql as $$
      begin update recurring_invoices set active = false where id = new.recurring_id; return new; end $$`);
    await sql.unsafe("create trigger pause_waehrend_lauf after insert on invoices for each row execute function pause_waehrend_lauf()");
    try {
      expect((await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand)).created).toBe(1);
    } finally {
      await sql.unsafe("drop trigger pause_waehrend_lauf on invoices; drop function pause_waehrend_lauf()");
    }
    const [row] = await sql`select active, next_date::text as "nextDate" from recurring_invoices where id = ${created.id}`;
    expect({ ...row }).toEqual({ active: false, nextDate: "2026-10-30" });
  });

  it("zwei gleichzeitige Läufe legen jeden Termin nur einmal an", async () => {
    await recurring.createRecurring(actor, template());
    const [a, b] = await Promise.all([
      recurring.runDueRecurring("2026-10-02", kleinunternehmerStand),
      recurring.runDueRecurring("2026-10-02", kleinunternehmerStand),
    ]);
    expect(a.errors.concat(b.errors)).toEqual([]);
    const [count] = await sql`select count(*)::int as n from invoices`;
    expect(count?.n).toBe(2);
  });

  it("listet Vorlagen mit demselben nächsten Termin nach Namen, nicht in der Reihenfolge der Tabelle", async () => {
    // Ohne festgelegte Reihenfolge kämen sie, wie Postgres sie liest: Liste, Seiten der API und Posten der
    // Liquiditätsvorschau wechselten von Lauf zu Lauf (liquiditaet/vorlagen.test.ts wackelte in der vollen Suite)
    for (const name of ["Support", "Wartung", "Abrechnung"]) await recurring.createRecurring(actor, template({ name, nextDate: "2026-10-01" }));
    await recurring.createRecurring(actor, template({ name: "Zuerst fällig", nextDate: "2026-09-30" }));
    expect((await recurring.listRecurring()).map((r) => r.recurring.name)).toEqual(["Zuerst fällig", "Abrechnung", "Support", "Wartung"]);
  });

  it("Vorlage mit Rechnungen lässt sich nicht löschen", async () => {
    const created = await recurring.createRecurring(actor, template({ nextDate: "2026-10-01" }));
    await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand);
    await expect(recurring.deleteRecurring(actor, created.id)).rejects.toThrow("Deaktiviere");
    const unused = await recurring.createRecurring(actor, template({ nextDate: "2027-01-01" }));
    await recurring.deleteRecurring(actor, unused.id);
  });
});
