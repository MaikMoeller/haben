import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

describe.skipIf(!testDatabaseUrl)("Kostenstellen wiederkehrender Rechnungen (Postgres, #2521)", () => {
  let recurring: typeof import("./recurring.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  let contactId: string;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    recurring = await import("./recurring.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 90_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate journal_lines, journal_entries, invoice_lines, invoices, recurring_invoices, invoice_number_counters,
      contact_versions, contacts, cost_centers, company cascade`;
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

  it.each([
    ["SKR03", "8400", "entwurf", "ist"],
    ["SKR04", "4400", "festschreiben", "soll"],
  ] as const)("übernimmt KOST1 und KOST2 in Serienrechnung, Erlösbuchung und DATEV (%s)", async (kontenrahmen, konto, mode, versteuerung) => {
    await sql`update company set kontenrahmen = ${kontenrahmen}, versteuerung = ${versteuerung}, datev_berater_nr = '29098', datev_mandant_nr = '55003'`;
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const kost1Id = await createCostCenter(actor, { dimension: "kost1", code: "WARTUNG", name: "Wartung" });
    const kost2Id = await createCostCenter(actor, { dimension: "kost2", code: "NORD", name: "Standort Nord" });
    const line = template().lines[0]!;
    const input = template({
      lines: [{ ...line, kost1Id, kost2Id }],
      mode,
      nextDate: "2026-09-30",
      endDate: "2026-09-30",
    });
    // Anderes Zahlungsziel: sonst kämen beide auf eine Rechnung (#2462)
    const alteVorlage = await recurring.createRecurring(actor, { ...input, lines: [line], paymentTermDays: 30 });
    const vorlage = await recurring.createRecurring(actor, input);
    expect((await recurring.getRecurring(vorlage.id))?.recurring.lines[0]).toMatchObject({ kost1Id, kost2Id });

    expect(await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand)).toMatchObject({
      created: 2,
      finalized: mode === "festschreiben" ? 2 : 0,
      errors: [],
    });
    const [entwurf] = (await recurring.getRecurring(vorlage.id))!.invoices;
    const [alterEntwurf] = (await recurring.getRecurring(alteVorlage.id))!.invoices;
    expect(await sql`select kost1_id, kost2_id from invoice_lines where invoice_id = ${entwurf!.id}`).toEqual([{ kost1_id: kost1Id, kost2_id: kost2Id }]);
    expect(await sql`select kost1_id, kost2_id from invoice_lines where invoice_id = ${alterEntwurf!.id}`).toEqual([{ kost1_id: null, kost2_id: null }]);
    if (mode === "entwurf") {
      const { finalizeInvoice } = await import("./invoice-finalize.ts");
      await finalizeInvoice(actor, entwurf!.id, kleinunternehmerStand);
      await finalizeInvoice(actor, alterEntwurf!.id, kleinunternehmerStand);
    }
    expect(
      await sql`select l.kost1, l.kost2, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.source_id = ${entwurf!.id} and l.account = ${konto}`,
    ).toEqual([{ kost1: "WARTUNG", kost2: "NORD", credit: line.unitPrice }]);
    expect(
      await sql`select l.kost1, l.kost2, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.source_id = ${alterEntwurf!.id} and l.account = ${konto}`,
    ).toEqual([{ kost1: null, kost2: null, credit: line.unitPrice }]);
    const { datevExport } = await import("../auswertungen/datev-export.ts");
    const { parseDatevBuchungsstapel } = await import("@haben/import");
    const stapel = parseDatevBuchungsstapel((await datevExport(2026)).bytes);
    expect(stapel.bookings.filter(({ costCenter1, costCenter2 }) => costCenter1 || costCenter2)).toMatchObject([
      { date: "2026-09-30", costCenter1: "WARTUNG", costCenter2: "NORD" },
    ]);
  });

  it("hält den Termin einer Vorlage mit archivierter Kostenstelle zur Korrektur offen", async () => {
    const { createCostCenter, setCostCenterArchived } = await import("../kostenstellen/index.ts");
    const kost2Id = await createCostCenter(actor, { dimension: "kost2", code: "NORD", name: "Standort Nord" });
    const line = template().lines[0]!;
    const input = template({ lines: [{ ...line, kost2Id }], nextDate: "2026-09-30", endDate: "2026-09-30" });
    await expect(recurring.createRecurring(actor, { ...input, lines: [{ ...line, kost1Id: kost2Id }] })).rejects.toThrow("gehört zu KOST2");
    await expect(recurring.createRecurring(actor, { ...input, lines: [{ ...line, kost2Id: "f4cb2c65-22ec-4c7b-abe4-313251bd9727" }] })).rejects.toThrow(
      "Kostenstelle nicht gefunden",
    );
    const vorlage = await recurring.createRecurring(actor, input);
    await setCostCenterArchived(actor, kost2Id, true);
    await recurring.updateRecurring(actor, vorlage.id, { ...input, name: "Wartung ergänzt" });
    await expect(recurring.createRecurring(actor, input)).rejects.toThrow("archiviert");
    expect(await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand)).toMatchObject({
      created: 0,
      errors: [expect.stringContaining("archiviert")],
    });
    expect((await recurring.getRecurring(vorlage.id))?.recurring).toMatchObject({
      nextDate: "2026-09-30",
      lastError: expect.stringContaining("archiviert"),
    });
    await recurring.updateRecurring(actor, vorlage.id, { ...input, lines: [{ ...line, kost2Id: null }] });
    expect(await recurring.runDueRecurring("2026-10-02", kleinunternehmerStand)).toMatchObject({ created: 1, errors: [] });
  });

  it("prüft beim Ändern einer Vorlage neue Kostenstellen wie beim Anlegen", async () => {
    const { createCostCenter, setCostCenterArchived } = await import("../kostenstellen/index.ts");
    const kost1Id = await createCostCenter(actor, { dimension: "kost1", code: "WARTUNG", name: "Wartung" });
    const archiviert = await createCostCenter(actor, { dimension: "kost2", code: "SUED", name: "Standort Süd" });
    await setCostCenterArchived(actor, archiviert, true);
    const line = template().lines[0]!;
    const input = template();
    const vorlage = await recurring.createRecurring(actor, input);

    await expect(recurring.updateRecurring(actor, vorlage.id, { ...input, lines: [{ ...line, kost2Id: kost1Id }] })).rejects.toThrow("gehört zu KOST1");
    await expect(recurring.updateRecurring(actor, vorlage.id, { ...input, lines: [{ ...line, kost2Id: archiviert }] })).rejects.toThrow("archiviert");
    expect((await recurring.getRecurring(vorlage.id))?.recurring.lines[0]).not.toHaveProperty("kost2Id");
  });
});
