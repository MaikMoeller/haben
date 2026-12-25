import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, siegelDokument, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import type { DraftInput } from "./draft-schema.ts";

describe.skipIf(!testDatabaseUrl)("Rechnungsaustausch: Bezug und Festschreibung (Postgres)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("./index.ts");
  let contactId: string;
  const actor = "rechnungsaustausch-pruefung";

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate seals, audit_log, company, invoices, invoice_number_counters, contacts, journal_entries, cost_centers cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, bundesland, iban, kontenrahmen, versteuerung)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '0941 1',
        '198/113/10010', 'BY', 'DE89370400440532013000', 'SKR03', 'soll')`;
    const contacts = await import("../stammdaten/index.ts");
    contactId = (
      await contacts.createContact(actor, {
        kundennummer: "",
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
      })
    ).id;
  });

  function input(issueDate: string, replacements: Partial<DraftInput> = {}): DraftInput {
    return {
      contactId,
      issueDate,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
      ...replacements,
    };
  }

  async function original() {
    const draft = await invoices.createDraft(actor, input("2026-10-05"));
    return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  it("speichert getrennte Kostenstellen an den Rechnungspositionen (#2521)", async () => {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const projekt = await createCostCenter(actor, { dimension: "kost1", code: "PROJEKT", name: "Projekt" });
    const standort = await createCostCenter(actor, { dimension: "kost2", code: "NORD", name: "Standort Nord" });
    const eingabe = input("2026-10-05");
    const position = eingabe.lines[0]!;
    const lines = [
      { ...position, description: "Beratung", unitPrice: 6_000, kost1Id: projekt },
      { ...position, description: "Einrichtung", unitPrice: 4_000, kost2Id: standort },
    ];
    const draft = await invoices.createDraft(actor, { ...eingabe, lines });
    expect((await invoices.getInvoice(draft.id))?.lines).toMatchObject([
      { description: "Beratung", kost1Id: projekt, kost2Id: null },
      { description: "Einrichtung", kost1Id: null, kost2Id: standort },
    ]);
  });

  it.each(["ist", "soll"] as const)("bucht rabattierte Erlöspositionen nach Kostenstelle (%s, #2521)", async (versteuerung) => {
    await sql`update company set versteuerung = ${versteuerung} where id = 1`;
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const projekt = await createCostCenter(actor, { dimension: "kost1", code: "BERATUNG", name: "Beratung" });
    const standort = await createCostCenter(actor, { dimension: "kost2", code: "NORD", name: "Standort Nord" });
    const eingabe = input("2026-10-05");
    const position = eingabe.lines[0]!;
    const draft = await invoices.createDraft(actor, {
      ...eingabe,
      discount: { kind: "betrag", value: 100 },
      lines: [
        { ...position, unitPrice: 6_000, kost1Id: projekt },
        { ...position, unitPrice: 4_000, kost2Id: standort },
      ],
    });
    const rechnung = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    const zeilen = await sql`select l.account, l.debit, l.credit, l.kost1, l.kost2 from journal_lines l
      join journal_entries e on e.id = l.entry_id where e.source_id = ${rechnung.id} order by l.account, l.credit`;
    const steuerkonto = versteuerung === "ist" ? "1766" : "1776";
    expect(zeilen).toEqual([
      { account: "1400", debit: 11_781, credit: 0, kost1: null, kost2: null },
      // Die Steuer teilt sich im Verhältnis der Erlöse (5 940 und 3 960) auf die KOST1 und trägt nie KOST2 (#484)
      { account: steuerkonto, debit: 0, credit: 752, kost1: null, kost2: null },
      { account: steuerkonto, debit: 0, credit: 1_129, kost1: "BERATUNG", kost2: null },
      { account: "8400", debit: 0, credit: 3_960, kost1: null, kost2: "NORD" },
      { account: "8400", debit: 0, credit: 5_940, kost1: "BERATUNG", kost2: null },
    ]);
  });

  it("führt zwei getrennte Kostenstellen bei Teilgutschrift, Storno und im DATEV-Stapel fort (#2521)", async () => {
    const { createCostCenter, setCostCenterArchived } = await import("../kostenstellen/index.ts");
    const projekt = await createCostCenter(actor, { dimension: "kost1", code: "PROJEKT", name: "Projekt" });
    const standort = await createCostCenter(actor, { dimension: "kost2", code: "NORD", name: "Standort Nord" });
    const eingabe = input("2026-10-05");
    const position = eingabe.lines[0]!;
    const draft = await invoices.createDraft(actor, {
      ...eingabe,
      lines: [
        { ...position, unitPrice: 6_000, kost1Id: projekt },
        { ...position, unitPrice: 4_000, kost2Id: standort },
      ],
    });
    const final = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    await setCostCenterArchived(actor, projekt, true);
    const korrektur = await invoices.createCorrection(actor, final.id, "2026-10-08");
    expect((await invoices.getInvoice(korrektur.id))?.lines).toMatchObject([
      { kost1Id: projekt, kost2Id: null },
      { kost1Id: null, kost2Id: standort },
    ]);
    await invoices.updateDraft(actor, korrektur.id, {
      ...input("2026-10-08"),
      lines: [
        { ...position, unitPrice: -1_000, kost1Id: projekt },
        { ...position, unitPrice: -500, kost2Id: standort },
      ],
    });
    await invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    await invoices.cancelInvoice(actor, final.id, "2026-10-12");

    await sql`update company set datev_berater_nr = '29098', datev_mandant_nr = '55003' where id = 1`;
    const { datevExport } = await import("../auswertungen/datev-export.ts");
    const { parseDatevBuchungsstapel } = await import("@haben/import");
    const { bookings } = parseDatevBuchungsstapel((await datevExport(2026)).bytes);
    expect(
      bookings
        .filter((b) => b.costCenter1 || b.costCenter2)
        .map((b) => [b.date, b.account, b.amount, b.costCenter1, b.costCenter2])
        .sort(),
    ).toEqual(
      [
        ["2026-10-05", "1400", 6_000, "PROJEKT", ""],
        ["2026-10-05", "1400", 4_000, "", "NORD"],
        ["2026-10-08", "8400", 1_000, "PROJEKT", ""],
        ["2026-10-08", "8400", 500, "", "NORD"],
        ["2026-10-12", "1400", 1_000, "PROJEKT", ""],
        ["2026-10-12", "1400", 500, "", "NORD"],
        ["2026-10-12", "8400", 6_000, "PROJEKT", ""],
        ["2026-10-12", "8400", 4_000, "", "NORD"],
      ].sort(),
    );
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  });

  it("lässt eine in DATEV nicht paarbare Rechnung im Entwurf (#2521)", async () => {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const erst = await createCostCenter(actor, { dimension: "kost1", code: "LEISTUNG", name: "Leistung" });
    const zweit = await createCostCenter(actor, { dimension: "kost1", code: "ABZUG", name: "Abzug" });
    const eingabe = input("2026-10-05");
    const position = eingabe.lines[0]!;
    const draft = await invoices.createDraft(actor, {
      ...eingabe,
      lines: [
        { ...position, unitPrice: 10_000, kost1Id: erst },
        { ...position, unitPrice: -2_000, kost1Id: zweit },
      ],
    });
    await expect(invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).rejects.toThrow(/Verschiedene KOST1-Kennungen/);
    expect((await invoices.getInvoice(draft.id))?.invoice).toMatchObject({ status: "draft", number: null, lockedAt: null });
    expect(await sql`select id from journal_entries where source_id = ${draft.id}`).toEqual([]);
  });

  it("bewahrt beim Rechnungsaustausch die gebuchten Zuordnungen (#2521)", async () => {
    const { createCostCenter, setCostCenterArchived } = await import("../kostenstellen/index.ts");
    const projekt = await createCostCenter(actor, { dimension: "kost1", code: "ERSATZ", name: "Projekt" });
    const eingabe = input("2026-10-05");
    const position = eingabe.lines[0]!;
    const draft = await invoices.createDraft(actor, { ...eingabe, lines: [{ ...position, kost1Id: projekt }] });
    const original = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    await setCostCenterArchived(actor, projekt, true);
    await invoices.cancelInvoice(actor, original.id, "2026-10-12");
    const abweichend = await invoices.createDraft(actor, {
      ...input("2026-10-13"),
      lines: [{ ...position, kost1Id: null }],
      replacesInvoiceId: original.id,
    });
    await expect(invoices.finalizeInvoice(actor, abweichend.id, kleinunternehmerStand)).rejects.toThrow(/Erlöse je Kostenstelle/);
    const ersatz = await invoices.copyInvoice(actor, original.id, "2026-10-13", { replacement: true });
    expect((await invoices.getInvoice(ersatz.id))?.lines).toMatchObject([{ kost1Id: projekt }]);
    await invoices.finalizeInvoice(actor, ersatz.id, kleinunternehmerStand);
    expect(
      await sql`select l.credit, l.kost1 from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_id = ${ersatz.id} and l.account = '8400'`,
    ).toEqual([{ credit: 100_000, kost1: "ERSATZ" }]);
  });

  it("merkt die Vorbelegung des Dokuments und respektiert je Position explizite Abweichungen (#2521)", async () => {
    const { createCostCenter, setCostCenterArchived } = await import("../kostenstellen/index.ts");
    const projekt = await createCostCenter(actor, { dimension: "kost1", code: "VORGABE", name: "Projekt" });
    const bereich = await createCostCenter(actor, { dimension: "kost2", code: "VORGABE2", name: "Bereich" });
    const variante = await createCostCenter(actor, { dimension: "kost1", code: "SONDER", name: "Sonderposition" });
    const eingabe = input("2026-10-05");
    const position = eingabe.lines[0]!;
    const mitVorgabe = { ...eingabe, defaultKost1Id: projekt, defaultKost2Id: bereich };
    const lines = [
      { ...position, description: "Vorbelegt" },
      { ...position, description: "Abweichung", kost1Id: variante, kost2Id: null },
    ];
    const draft = await invoices.createDraft(actor, { ...mitVorgabe, lines });
    const stand = await invoices.getInvoice(draft.id);
    expect(stand?.invoice).toMatchObject({ defaultKost1Id: projekt, defaultKost2Id: bereich });
    expect(stand?.lines).toMatchObject([
      { description: "Vorbelegt", kost1Id: projekt, kost2Id: bereich },
      { description: "Abweichung", kost1Id: variante, kost2Id: null },
    ]);
    await invoices.updateDraft(actor, draft.id, { ...eingabe, lines: [...lines, { ...position, description: "Neu nach dem Öffnen" }] });
    expect((await invoices.getInvoice(draft.id))?.lines.at(-1)).toMatchObject({ kost1Id: projekt, kost2Id: bereich });
    const ohneZuordnung = await invoices.createDraft(actor, { ...mitVorgabe, lines: [{ ...position, kost1Id: null }] });
    await setCostCenterArchived(actor, projekt, true);
    await expect(invoices.updateDraft(actor, ohneZuordnung.id, { ...eingabe, lines: [{ ...position, kost1Id: projekt }] })).rejects.toThrow("ist archiviert");
    await invoices.updateDraft(actor, ohneZuordnung.id, eingabe);
    expect((await invoices.getInvoice(ohneZuordnung.id))?.lines).toMatchObject([{ kost1Id: null, kost2Id: bereich }]);
    await invoices.updateDraft(actor, draft.id, {
      ...eingabe,
      lines: [
        { ...lines[0]!, kost1Id: projekt },
        { ...position, description: "Neu nach Archivierung" },
      ],
    });
    expect((await invoices.getInvoice(draft.id))?.lines).toMatchObject([
      { description: "Vorbelegt", kost1Id: projekt, kost2Id: bereich },
      { description: "Neu nach Archivierung", kost1Id: null, kost2Id: bereich },
    ]);
  });

  it("übernimmt die aktive Vorgabe auch in einer Korrektur (#2521)", async () => {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const projekt = await createCostCenter(actor, { dimension: "kost1", code: "KORREKTUR", name: "Projekt" });
    const source = await original();
    const korrektur = await invoices.createCorrection(actor, source.id, "2026-10-08");
    const eingabe = input("2026-10-08");
    const position = { ...eingabe.lines[0]!, unitPrice: -1_000 };
    await invoices.updateDraft(actor, korrektur.id, {
      ...eingabe,
      defaultKost1Id: projekt,
      lines: [position, { ...position, kost1Id: null }],
    });
    expect((await invoices.getInvoice(korrektur.id))?.lines).toMatchObject([{ kost1Id: projekt }, { kost1Id: null }]);
  });

  it("prüft die Dimension und schützt archivierte Zuordnungen beim Ändern (#2521)", async () => {
    const { createCostCenter, setCostCenterArchived } = await import("../kostenstellen/index.ts");
    const projekt = await createCostCenter(actor, { dimension: "kost1", code: "ENTWURF", name: "Projekt" });
    const eingabe = input("2026-10-05");
    const mit = { ...eingabe, lines: [{ ...eingabe.lines[0]!, kost1Id: projekt }] };
    const falsch = { ...eingabe, lines: [{ ...eingabe.lines[0]!, kost2Id: projekt }] };
    await expect(invoices.createDraft(actor, falsch)).rejects.toThrow("gehört zu KOST1");

    const draft = await invoices.createDraft(actor, mit);
    await setCostCenterArchived(actor, projekt, true);
    await expect(invoices.createDraft(actor, mit)).rejects.toThrow("ist archiviert");
    await invoices.updateDraft(actor, draft.id, { ...mit, note: "Aktualisiert" });
    await invoices.updateDraft(actor, draft.id, { ...eingabe, note: "REST" }, undefined, "beibehalten");
    await expect(invoices.updateDraft(actor, draft.id, eingabe, undefined, "ersetzen")).rejects.toThrow("REST-API");
    expect((await invoices.getInvoice(draft.id))?.lines).toMatchObject([{ kost1Id: projekt, kost2Id: null }]);
  });

  it("behält den Bezug bei normalen Änderungen und entfernt ihn bei ausdrücklichem Abwählen", async () => {
    const source = await original();
    const draft = await invoices.createDraft(actor, input("2026-12-15", { replacesInvoiceId: source.id }));
    expect(draft.replacesInvoiceId).toBe(source.id);

    const saved = await invoices.updateDraft(actor, draft.id, input("2026-12-15", { note: "Aktualisierte Anschrift" }));
    expect(saved.replacesInvoiceId).toBe(source.id);

    const cleared = await invoices.updateDraft(actor, draft.id, input("2026-12-15", { replacesInvoiceId: null }));
    expect(cleared.replacesInvoiceId).toBeNull();
  });

  it("behält die unter Sperre gelesenen Kostenvorgaben bei einem REST-PATCH (#2521)", async () => {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const projekt = await createCostCenter(actor, { dimension: "kost1", code: "PATCH_KOST1", name: "Projekt" });
    const region = await createCostCenter(actor, { dimension: "kost2", code: "PATCH_KOST2", name: "Region" });
    const eingabe = input("2026-10-05");
    const alterStand = { ...eingabe, defaultKost1Id: null, defaultKost2Id: region };
    const draft = await invoices.createDraft(actor, alterStand);
    await invoices.updateDraft(actor, draft.id, { ...eingabe, defaultKost1Id: projekt, defaultKost2Id: null });

    await invoices.updateDraft(actor, draft.id, { ...alterStand, note: "Aktualisierte Notiz" }, undefined, "beibehalten");
    const saved = await invoices.getInvoice(draft.id);
    expect(saved?.invoice).toMatchObject({ note: "Aktualisierte Notiz", defaultKost1Id: projekt, defaultKost2Id: null });
  });

  it("lehnt den Ersatz ohne Storno, vor dem Stornodatum oder mit anderen Beträgen ab", async () => {
    const source = await original();
    const draft = await invoices.createDraft(actor, input("2026-12-05", { replacesInvoiceId: source.id }));
    await expect(invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).rejects.toThrow(/zuerst storniert/);

    await invoices.cancelInvoice(actor, source.id, "2026-12-10");
    await expect(invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).rejects.toThrow(/vor dem Storno/);

    const issueDate = "2026-12-15";
    const changed = input(issueDate);
    await invoices.updateDraft(actor, draft.id, { ...changed, lines: [{ ...changed.lines[0]!, unitPrice: 99_900 }] });
    await expect(invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).rejects.toThrow(/Beträge je Steuersatz/);
    expect((await invoices.getInvoice(draft.id))?.invoice).toMatchObject({ status: "draft", number: null, lockedAt: null });
  });

  it("versiegelt den Ersatzbezug und übernimmt den bisherigen Leistungstag", async () => {
    const source = await original();
    await invoices.cancelInvoice(actor, source.id, "2026-12-10");
    const draft = await invoices.createDraft(actor, input("2026-12-15", { replacesInvoiceId: source.id }));
    const duplicate = await invoices.createDraft(actor, input("2026-12-15", { replacesInvoiceId: source.id }));

    const saved = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    expect(saved).toMatchObject({ serviceDate: source.serviceDate, replacesInvoiceId: source.id, advanceAccounting: source.advanceAccounting });
    expect(await siegelDokument(sql, "invoices", saved.id)).toHaveProperty("replaces_invoice_id", source.id);
    await expect(invoices.finalizeInvoice(actor, duplicate.id, kleinunternehmerStand)).rejects.toThrow(/bereits ersetzt/);
    await expect(invoices.updateDraft(actor, saved.id, input("2026-12-15", { replacesInvoiceId: null }))).rejects.toThrow();
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  });

  it("Nachfolgerechnung mit rückdatierter Zahlung mindert den offenen Posten am Stichtag", async () => {
    const source = await original();
    expect(source.advanceAccounting).toBeNull();
    await invoices.cancelInvoice(actor, source.id, "2026-11-10");
    const draft = await invoices.createDraft(actor, input("2026-12-15", { replacesInvoiceId: source.id }));
    const replacement = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    const { openPositions } = await import("../auswertungen/index.ts");
    const { createCashInvoiceEntry } = await import("../bank/index.ts");
    const cutoff = "2026-11-30";
    expect((await openPositions(cutoff, { bis: cutoff })).receivablesTotal).toBe(119_000);

    await createCashInvoiceEntry(actor, { invoiceId: replacement.id, date: "2026-11-20", amount: 119_000 }, "2026-12-15");
    const [row] = await sql`select coalesce(sum(l.debit-l.credit),0)::int as saldo
      from journal_entries e join journal_lines l on l.entry_id=e.id where e.date <= ${cutoff} and l.account = '1400'`;
    expect(row?.saldo).toBe(0);
    expect((await openPositions(cutoff, { bis: cutoff })).receivablesTotal).toBe(0);
  });

  it("kehrt den gebuchten EÜR-Schlussrest auf derselben Kostenstelle um", async () => {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const kost1Id = await createCostCenter(actor, { dimension: "kost1", code: "PROJEKT", name: "Projekt" });
    const eingabe = input("2026-10-05");
    const abschlag = await invoices.createDraft(actor, {
      ...eingabe,
      variant: "abschlag",
      lines: [{ ...eingabe.lines[0]!, unitPrice: 30_000 }],
    });
    await invoices.finalizeInvoice(actor, abschlag.id, kleinunternehmerStand);
    const entwurf = await invoices.createDraft(actor, {
      ...eingabe,
      issueDate: "2026-11-05",
      variant: "schluss",
      deducts: [abschlag.id],
      lines: [{ ...eingabe.lines[0]!, kost1Id }],
    });
    const schluss = await invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    expect(schluss).toMatchObject({ net: 70_000, advanceAccounting: null });
    const storno = await invoices.cancelInvoice(actor, schluss.id, "2026-12-05");
    expect(storno.net).toBe(-70_000);
    expect(
      await sql`select l.kost1, l.kost2, sum(l.credit - l.debit)::int as saldo from journal_lines l
      join journal_entries e on e.id = l.entry_id where l.account = '8400' and e.source_id in (${schluss.id}, ${storno.id})
      group by l.kost1, l.kost2 having sum(l.credit - l.debit) <> 0 order by l.kost1, l.kost2`,
    ).toEqual([]);
  });

  it("verteilt den Fremdwährungs-Schlussrest vor der Umrechnung und kehrt ihn centgenau um", async () => {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const kost1Id = await createCostCenter(actor, { dimension: "kost1", code: "PROJEKT", name: "Projekt" });
    const kost2Id = await createCostCenter(actor, { dimension: "kost2", code: "NORD", name: "Standort" });
    const eingabe = input("2026-10-05", { currency: "CHF", exchangeRate: "1,20", serviceFrom: "2026-10-04" });
    const abschlag = await invoices.createDraft(actor, {
      ...eingabe,
      variant: "abschlag",
      advanceType: "teilleistung",
      lines: [{ ...eingabe.lines[0]!, unitPrice: 10_000 }],
    });
    await invoices.finalizeInvoice(actor, abschlag.id, kleinunternehmerStand);
    const entwurf = await invoices.createDraft(actor, {
      ...eingabe,
      issueDate: "2026-11-05",
      exchangeRate: "1,25",
      serviceFrom: "2026-11-04",
      variant: "schluss",
      deducts: [abschlag.id],
      lines: [
        { ...eingabe.lines[0]!, unitPrice: 10_090, kost1Id },
        { ...eingabe.lines[0]!, unitPrice: 20_090, kost2Id },
      ],
    });
    const schluss = await invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    expect(schluss).toMatchObject({ net: 16_144, currency: "CHF", advanceAccounting: null });
    const storno = await invoices.cancelInvoice(actor, schluss.id, "2026-12-05");
    expect(storno).toMatchObject({ net: -16_144, currency: "CHF", exchangeRate: schluss.exchangeRate });
    expect(
      await sql`select e.source_id = ${schluss.id} as schluss, l.kost1, l.kost2, l.credit - l.debit as saldo from journal_lines l
      join journal_entries e on e.id = l.entry_id where l.account = '8400' and e.source_id in (${schluss.id}, ${storno.id})
      order by schluss desc, l.kost1, l.kost2`,
    ).toEqual([
      { schluss: true, kost1: "PROJEKT", kost2: null, saldo: 5_398 },
      { schluss: true, kost1: null, kost2: "NORD", saldo: 10_746 },
      { schluss: false, kost1: "PROJEKT", kost2: null, saldo: -5_398 },
      { schluss: false, kost1: null, kost2: "NORD", saldo: -10_746 },
    ]);
  });
});
