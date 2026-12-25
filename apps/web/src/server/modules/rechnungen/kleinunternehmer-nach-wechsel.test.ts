import { ACCOUNTS } from "@haben/core";
import { buildEInvoice } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { kuerzeKorrektur } from "./test-korrektur.ts";

/*
 * Rechnung nach § 19 UStG nach dem Wechsel zur Regelbesteuerung (#2014). Umsätze, die vor dem Übergang ausgeführt wurden,
 * fallen unter § 19 Abs. 1 UStG, auch wenn das Entgelt erst danach vereinnahmt wird (Abschn. 19.7 Abs. 1 Satz 1 UStAE,
 * BMF-Schreiben vom 18.03.2025); maßgeblich ist der Leistungstag. Spätere Minderungen laufen weiter nach § 19 (Abs. 3).
 * Die Firma war Kleinunternehmer und ist ab dem 1. Januar des laufenden Jahres regelbesteuert („Regelbesteuerung ab“, #2772);
 * die Leistung lag im Dezember davor, die Rechnung trägt das heutige Datum.
 */
describe.skipIf(!testDatabaseUrl)("§ 19 UStG nach dem Wechsel zur Regelbesteuerung (Postgres, #2014)", () => {
  let sql: postgres.Sql;
  let company: typeof import("../stammdaten/company.ts");
  let guard: typeof import("../auswertungen/settings-guard.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let invoices: typeof import("./index.ts");
  let foreign: typeof import("./fremdrechnung.ts");
  let fremdstorno: typeof import("./fremdstorno.ts");
  let cash: typeof import("../bank/index.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const wechsel = `${year}-01-01`;
  const dezember = `${year - 1}-12-15`;
  const actor = "test:ku-nach-wechsel";
  const pdf = new TextEncoder().encode("%PDF-1.7\n% Testdatei\n%%EOF\n");

  beforeAll(async () => {
    sql = await setupTestDb();
    company = await import("../stammdaten/company.ts");
    guard = await import("../auswertungen/settings-guard.ts");
    contacts = await import("../stammdaten/contacts.ts");
    invoices = await import("./index.ts");
    foreign = await import("./fremdrechnung.ts");
    fremdstorno = await import("./fremdstorno.ts");
    cash = await import("../bank/index.ts");
    vat = await import("../umsatzsteuer/index.ts");
    reports = await import("../auswertungen/reports.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate write_offs, allocations, cash_entries, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, vat_return_submissions, vat_returns, einrichtung, company, seals, audit_log,
      audit_chain cascade`;
  });

  /** Erst Kleinunternehmer, dann „Regelbesteuerung ab 1. Januar“; gibt den Kunden zurück */
  async function nachDemWechsel(kontenrahmen: "SKR03" | "SKR04" = "SKR03", versteuerung: "ist" | "soll" = "ist", regelbesteuerungAb = wechsel) {
    const initial = await company.loadCompany();
    const input = company.companySchema.parse({
      ...initial,
      name: "Musterbetrieb Test",
      strasse: "Musterstraße 1",
      plz: "93047",
      ort: "Regensburg",
      email: "rechnung@example.com",
      steuernummer: "198/113/10010",
      bundesland: "BY",
      iban: "DE89370400440532013000",
      kleinunternehmer: true,
      kontenrahmen,
      versteuerung,
    });
    await guard.saveCompany(actor, input, today);
    await guard.saveCompany(actor, { ...input, kleinunternehmer: false, regelbesteuerungAb }, today);
    const { id } = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Musterkunde GmbH",
      strasse: "Beispielweg 2",
      plz: "93047",
      ort: "Regensburg",
      land: "DE",
      email: "kunde@example.com",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    return id;
  }

  it.each(["ist", "soll"] as const)("%s: Lieferscheine von vor und nach dem Wechsel gehen nicht auf eine Rechnung (#3546)", async (versteuerung) => {
    const contactId = await nachDemWechsel("SKR03", versteuerung);
    const geliefert = async (deliveryDate: string) => {
      const lines = [{ description: "Leihgerät", quantity: 1000, unit: "Stk." }];
      const { id } = await invoices.createFreeDeliveryNoteDraft(actor, today, { contactId, deliveryDate, lines } as never);
      return (await invoices.finalizeDeliveryNote(actor, id)).id;
    };
    const ids = [await geliefert(dezember), await geliefert(wechsel)];
    await expect(invoices.deliveryNotesToInvoice(actor, ids, today)).rejects.toThrow("nur teilweise unter § 19 UStG");
  });

  async function entwurf(contactId: string, leistung: { serviceFrom: string | null; serviceTo: string | null }, netto = 1_500_00) {
    return invoices.createDraft(actor, {
      contactId,
      issueDate: today,
      ...leistung,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Webdesign Dezember", quantity: 1000, unit: "Psch.", unitPrice: netto, taxRate: 0 }],
      taxTreatment: "kleinunternehmer",
      exemptionReason: "",
      taxDetails: { exemption: null, ancillary: null, foreignPlace: null, assetDisposal: false },
    });
  }

  async function salden() {
    return Object.fromEntries(
      (await sql`select account, sum(debit - credit)::int as saldo from journal_lines group by account having sum(debit - credit) <> 0 order by 1`).map((r) => [
        r.account,
        r.saldo,
      ]),
    );
  }

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: Leistung im Dezember, Rechnung nach dem Wechsel: nach § 19, ohne Steuer gebucht, nicht in der Voranmeldung, in der EÜR als Kleinunternehmer",
    async (kontenrahmen, versteuerung) => {
      const a = ACCOUNTS[kontenrahmen];
      const kunde = await nachDemWechsel(kontenrahmen, versteuerung);
      const draft = await entwurf(kunde, { serviceFrom: `${year - 1}-12-01`, serviceTo: dezember });
      const final = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
      expect(final).toMatchObject({ status: "final", taxTreatment: "kleinunternehmer", serviceDate: dezember, tax: 0 });
      expect(await salden()).toEqual({ [a.forderungen]: 1_500_00, [a.erloeseSonder.kleinunternehmer]: -1_500_00 });

      await cash.createCashInvoiceEntry(actor, { invoiceId: final.id, date: today, amount: 1_500_00 }, today);
      // Regelbesteuert ist erst der Monat der Zahlung: kein Steuerbetrag, kein Umsatz in Kz 81 oder 48 (die Leistung lag davor)
      expect(await vat.computeVatFigures({ year, month })).toMatchObject({ kz81: 0, tax81: 0, kz86: 0, kz48: 0 });
      const euer = await reports.euerForYear(year);
      const zeile = (key: string) => euer.einnahmen.find((z) => z.key === key)?.amount ?? 0;
      expect({ ku: zeile("einnahmenKleinunternehmer"), steuerpflichtig: zeile("einnahmenSteuerpflichtig") }).toEqual({ ku: 1_500_00, steuerpflichtig: 0 });
    },
  );

  it("Leistung nach dem Wechsel: § 19 lässt sich nicht festschreiben", async () => {
    const kunde = await nachDemWechsel();
    const draft = await entwurf(kunde, { serviceFrom: `${year}-01-02`, serviceTo: null });
    await expect(invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).rejects.toThrow(/Jahr vor Beginn der Regelbesteuerung/);
  });

  it("ohne Leistungsangabe zählt das Rechnungsdatum nach dem Wechsel", async () => {
    const kunde = await nachDemWechsel();
    const draft = await entwurf(kunde, { serviceFrom: null, serviceTo: null });
    await expect(invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).rejects.toThrow(/Jahr vor Beginn der Regelbesteuerung/);
  });

  it("der Tag des Wechsels selbst ist schon regelbesteuert, der Vortag nicht", async () => {
    const kunde = await nachDemWechsel();
    const amTag = await entwurf(kunde, { serviceFrom: null, serviceTo: wechsel });
    await expect(invoices.finalizeInvoice(actor, amTag.id, kleinunternehmerStand)).rejects.toThrow(/Jahr vor Beginn der Regelbesteuerung/);
    const vortag = await entwurf(kunde, { serviceFrom: null, serviceTo: `${year - 1}-12-31` });
    await expect(invoices.finalizeInvoice(actor, vortag.id, kleinunternehmerStand)).resolves.toMatchObject({ status: "final" });
  });

  // Maintainer-Entscheidung zu #2851: Mitten im Jahr unterliegt auch ein vorher ausgeführter Umsatz der Regelbesteuerung
  // (Abschn. 19.7 Abs. 1 Satz 2 und 3 UStAE). Im Vorjahr, damit der Wechseltag nie in der Zukunft liegt
  it("Wechsel mitten im Jahr: eine Leistung vor dem Wechseltag desselben Jahres lässt sich nicht nach § 19 festschreiben", async () => {
    const kunde = await nachDemWechsel("SKR03", "ist", `${year - 1}-06-01`);
    const draft = await entwurf(kunde, { serviceFrom: null, serviceTo: `${year - 1}-05-20` });
    await expect(invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).rejects.toThrow(/Kleinunternehmerregelung ist nicht eingeschaltet/);
  });

  it("keine Rückfrage zur Kleinunternehmergrenze, wenn die Firma heute regelbesteuert ist", async () => {
    const kunde = await nachDemWechsel();
    const draft = await entwurf(kunde, { serviceFrom: null, serviceTo: dezember }, 30_000_00);
    await expect(invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).resolves.toMatchObject({ status: "final" });
  });

  // Storno und Korrektur zählen in Kz 48 nach dem Zeitraum der ursprünglichen Leistung, wie bei Leistungen vor 2025
  // (Entscheidung in #2851): Für die Zeit als Kleinunternehmer gab es keine Voranmeldung, ein negatives Kz 48 im
  // regelbesteuerten Zeitraum hätte kein Gegenstück
  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: Storno einer solchen Rechnung läuft nach § 19 (Abschn. 19.7 Abs. 3 UStAE), ohne Kz 48 im Monat des Stornos",
    async (kontenrahmen, versteuerung) => {
      const kunde = await nachDemWechsel(kontenrahmen, versteuerung);
      const draft = await entwurf(kunde, { serviceFrom: null, serviceTo: dezember });
      const final = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
      const storno = await invoices.cancelInvoice(actor, final.id, today);
      expect(storno).toMatchObject({ kind: "storno", taxTreatment: "kleinunternehmer", tax: 0 });
      expect(await salden()).toEqual({});
      expect(await vat.computeVatFigures({ year, month })).toMatchObject({ kz81: 0, tax81: 0, kz86: 0, kz48: 0 });
    },
  );

  // Wie Storno und Korrektur, und wie die Ausbuchung einer Leistung vor 2025 (umsaetze-nach-leistung.ts)
  it("Forderungsausfall nach dem Wechsel mindert Kz 48 nicht", async () => {
    const kunde = await nachDemWechsel("SKR04", "ist");
    const final = await invoices.finalizeInvoice(actor, (await entwurf(kunde, { serviceFrom: null, serviceTo: dezember })).id, kleinunternehmerStand);
    await cash.writeOff(actor, { kind: "forderungsausfall", invoiceId: final.id, date: today });
    expect(await vat.computeVatFigures({ year, month })).toMatchObject({ kz81: 0, tax81: 0, kz86: 0, kz48: 0, kz50: 0 });
  });

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)("%s, %s: Korrektur einer solchen Rechnung läuft nach § 19, ohne Umsatzsteuer (Abschn. 19.7 Abs. 3 UStAE)", async (kontenrahmen, versteuerung) => {
    const a = ACCOUNTS[kontenrahmen];
    const kunde = await nachDemWechsel(kontenrahmen, versteuerung);
    const final = await invoices.finalizeInvoice(actor, (await entwurf(kunde, { serviceFrom: null, serviceTo: dezember })).id, kleinunternehmerStand);
    const korrektur = await invoices.createCorrection(actor, final.id, today);
    await kuerzeKorrektur(invoices, actor, korrektur.id);
    const fertig = await invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    expect(fertig).toMatchObject({ kind: "korrektur", taxTreatment: "kleinunternehmer", tax: 0 });
    // Nur Forderung und Erlös nach § 19 bewegen sich, kein Umsatzsteuerkonto
    const konten = Object.keys(await salden()).sort();
    expect(konten).toEqual([a.forderungen, a.erloeseSonder.kleinunternehmer].sort());
    expect((await salden())[a.forderungen]).toBeLessThan(1_500_00);
    expect(await vat.computeVatFigures({ year, month })).toMatchObject({ kz81: 0, tax81: 0, kz86: 0, kz48: 0 });
  });

  // Rechnungsaustausch einer § 19-Rechnung aus der Kleinunternehmerzeit ohne Leistungszeitraum; Leistungstag des
  // Ersatzes ist der des Originals (replacementPerformanceDate), also Dezember
  it("Ersatzrechnung nach Storno einer § 19-Rechnung aus der Kleinunternehmerzeit ohne Leistungszeitraum", async () => {
    const initial = await company.loadCompany();
    const input = company.companySchema.parse({
      ...initial,
      name: "Musterbetrieb Test",
      strasse: "Musterstraße 1",
      plz: "93047",
      ort: "Regensburg",
      email: "rechnung@example.com",
      steuernummer: "198/113/10010",
      bundesland: "BY",
      iban: "DE89370400440532013000",
      kleinunternehmer: true,
      kontenrahmen: "SKR03",
      versteuerung: "ist",
    });
    await guard.saveCompany(actor, input, today);
    const { id: kunde } = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Musterkunde GmbH",
      strasse: "Beispielweg 2",
      plz: "93047",
      ort: "Regensburg",
      land: "DE",
      email: "kunde@example.com",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const lines = [{ description: "Webdesign Dezember", quantity: 1000, unit: "Psch.", unitPrice: 1_500_00, taxRate: 0 as const }];
    const base = {
      contactId: kunde,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd" as const,
      note: "",
      lines,
      taxTreatment: "kleinunternehmer" as const,
      exemptionReason: "",
      taxDetails: { exemption: null, ancillary: null, foreignPlace: null, assetDisposal: false },
    };
    const original = await invoices.finalizeInvoice(actor, (await invoices.createDraft(actor, { ...base, issueDate: dezember })).id, kleinunternehmerStand);
    expect(original.serviceDate ?? original.issueDate).toBe(dezember);
    await guard.saveCompany(actor, { ...input, kleinunternehmer: false, regelbesteuerungAb: wechsel }, today);
    await invoices.cancelInvoice(actor, original.id, today);
    const ersatz = await invoices.createDraft(actor, { ...base, issueDate: today, replacesInvoiceId: original.id });
    await expect(invoices.finalizeInvoice(actor, ersatz.id, kleinunternehmerStand)).resolves.toMatchObject({
      status: "final",
      taxTreatment: "kleinunternehmer",
      serviceDate: dezember,
    });
  });

  // Als E-Rechnung: Kategorie E mit 0 % und Befreiungstext (BT-120, sonst BR-E-10), dazu das Leistungsdatum (BT-72), das
  // den Hinweis begründet. Dieselbe Datei als Fremdrechnung eingelesen schlägt wieder § 19 vor
  it("E-Rechnung: Kategorie E, Befreiungstext und Leistungsdatum; als Fremdrechnung gelesen § 19 vorgeschlagen", async () => {
    const kunde = await nachDemWechsel();
    const final = await invoices.finalizeInvoice(actor, (await entwurf(kunde, { serviceFrom: null, serviceTo: dezember })).id, kleinunternehmerStand);
    const xml = final.xml!;
    expect(xml).toContain("<ram:CategoryCode>E</ram:CategoryCode>");
    expect(xml).toContain("Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.");
    expect(xml).toContain(`<udt:DateTimeString format="102">${dezember.replaceAll("-", "")}</udt:DateTimeString>`);
    const vorschlag = await foreign.foreignInvoiceProposal({ bytes: new TextEncoder().encode(xml), filename: "re.xml", mimeType: "application/xml" });
    expect(vorschlag.taxTreatment).toBe("kleinunternehmer");
  });

  // Kategorie E bei einer Leistung nach dem Wechsel ist steuerfrei nach § 4, nicht § 19
  it("E-Rechnung mit Kategorie E über eine Leistung nach dem Wechsel: steuerfrei vorgeschlagen", async () => {
    await nachDemWechsel();
    const datei = await buildEInvoice({
      ...sampleDocument({
        kind: "rechnung",
        number: "FS-2014-9",
        taxTreatment: "steuerfrei",
        exemptionReason: "Steuerfrei nach § 4 Nr. 14 UStG",
        lines: [{ description: "Heilbehandlung", quantity: 1000, unit: "Psch.", unitPrice: 300_00, taxRate: 0 }],
      }),
      issueDate: today,
      dueDate: today,
      serviceFrom: wechsel,
      serviceTo: today,
    });
    const vorschlag = await foreign.foreignInvoiceProposal({ bytes: datei.pdf, filename: "FS-2014-9.pdf", mimeType: "application/pdf" });
    expect(vorschlag.taxTreatment).toBe("steuerfrei");
  });

  describe("Rechnung aus einem Fremdsystem", () => {
    const fremd = (contactId: string, over: Record<string, unknown> = {}) => ({
      number: "FS-2014-1",
      issueDate: today,
      dueDate: today,
      serviceFrom: `${year - 1}-12-01`,
      serviceTo: dezember,
      contactId,
      taxTreatment: "kleinunternehmer" as const,
      exemptionReason: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
      taxes: [{ rate: 0, net: 800_00, tax: 0 }],
      ...over,
    });

    it.each([
      ["SKR03", "soll"],
      ["SKR04", "ist"],
    ] as const)("%s, %s: Leistung vor dem Wechsel wird nach § 19 übernommen", async (kontenrahmen, versteuerung) => {
      const a = ACCOUNTS[kontenrahmen];
      const kunde = await nachDemWechsel(kontenrahmen, versteuerung);
      const { id } = await foreign.adoptForeignInvoice(actor, fremd(kunde), pdf, kleinunternehmerStand);
      expect(await sql`select tax_treatment, tax from invoices where id = ${id}`).toEqual([{ tax_treatment: "kleinunternehmer", tax: 0 }]);
      expect(await salden()).toEqual({ [a.forderungen]: 800_00, [a.erloeseSonder.kleinunternehmer]: -800_00 });
    });

    // Storno aus dem Fremdsystem (#1900) einer solchen Rechnung: bleibt nach § 19 (Abschn. 19.7 Abs. 3 UStAE), auch nach dem Wechsel
    it.each([
      ["SKR03", "ist"],
      ["SKR04", "soll"],
    ] as const)("%s, %s: Storno aus dem Fremdsystem einer Rechnung aus der Zeit als Kleinunternehmer läuft nach § 19", async (kontenrahmen, versteuerung) => {
      const kunde = await nachDemWechsel(kontenrahmen, versteuerung);
      const { id: rechnungId } = await foreign.adoptForeignInvoice(actor, fremd(kunde), pdf, kleinunternehmerStand);
      const gutschrift = await buildEInvoice({
        ...sampleDocument({
          kind: "storno",
          number: "FS-2014-2",
          taxTreatment: "kleinunternehmer",
          exemptionReason: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
          lines: [{ description: "Beratung Dezember", quantity: 1000, unit: "Psch.", unitPrice: 800_00, taxRate: 0 }],
        }),
        issueDate: today,
        dueDate: today,
        serviceFrom: `${year - 1}-12-01`,
        serviceTo: dezember,
        corrects: { number: "FS-2014-1", issueDate: today },
      });
      const { id } = await fremdstorno.adoptForeignCancellationFile(
        actor,
        { invoiceId: rechnungId, number: "FS-2014-2", issueDate: today },
        { bytes: gutschrift.pdf, filename: "FS-2014-2.pdf", mimeType: "application/pdf" },
      );
      expect(await sql`select kind, tax_treatment, net, tax, service_to::text from invoices where id = ${id}`).toEqual([
        { kind: "storno", tax_treatment: "kleinunternehmer", net: -800_00, tax: 0, service_to: dezember },
      ]);
      expect(await salden()).toEqual({});
      // Die Rechnung zählt im Dezember (keine Voranmeldung), das Storno nach dem Zeitraum der ursprünglichen Leistung
      // (Entscheidung in #2851): Kz 48 bleibt im Monat des Stornos unberührt, Kz 81 und 86 ohne Steuer
      expect(await vat.computeVatFigures({ year, month })).toMatchObject({ kz81: 0, tax81: 0, kz86: 0, kz48: 0 });
    });

    it("Leistung nach dem Wechsel wird nicht nach § 19 übernommen", async () => {
      const kunde = await nachDemWechsel();
      await expect(
        foreign.adoptForeignInvoice(actor, fremd(kunde, { serviceFrom: `${year}-01-05`, serviceTo: null }), pdf, kleinunternehmerStand),
      ).rejects.toThrow(/Jahr vor Beginn der Regelbesteuerung/);
    });
  });
});
