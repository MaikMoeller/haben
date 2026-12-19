import { ACCOUNTS } from "@haben/core";
import { buildEInvoice } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { pdfWithXml } from "../../test-pdf.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { kuerzeKorrektur } from "./test-korrektur.ts";

/*
 * Rechnung mit Umsatzsteuer nach dem Wechsel zum Kleinunternehmer (#2938). Umsätze, die vor dem Übergang zu § 19 ausgeführt
 * wurden, unterliegen der Regelbesteuerung (Abschn. 19.7 Abs. 5 UStAE, BMF-Schreiben vom 18.03.2025): bei Soll im Zeitraum
 * der Leistung, bei Ist in dem der Vereinnahmung. Minderungen danach beachten die Regelbesteuerung (Abs. 8).
 * Die Firma war regelbesteuert und ist seit heute Kleinunternehmer; das gilt für das ganze laufende Jahr (§ 19 Abs. 1
 * Satz 1 UStG). Die Leistung lag im Dezember davor, die Rechnung trägt das heutige Datum.
 */
describe.skipIf(!testDatabaseUrl)("Umsatzsteuer nach dem Wechsel zum Kleinunternehmer (Postgres, #2938)", () => {
  let sql: postgres.Sql;
  let company: typeof import("../stammdaten/company.ts");
  let guard: typeof import("../auswertungen/settings-guard.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let invoices: typeof import("./index.ts");
  let foreign: typeof import("./fremdrechnung.ts");
  let cash: typeof import("../bank/index.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const dezember = `${year - 1}-12-15`;
  const jahresbeginn = `${year}-01-01`;
  const actor = "test:regel-vor-ku";
  const pdf = new TextEncoder().encode("%PDF-1.7\n% Testdatei\n%%EOF\n");

  beforeAll(async () => {
    sql = await setupTestDb();
    company = await import("../stammdaten/company.ts");
    guard = await import("../auswertungen/settings-guard.ts");
    contacts = await import("../stammdaten/contacts.ts");
    invoices = await import("./index.ts");
    foreign = await import("./fremdrechnung.ts");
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

  /** Firmendaten gespeichert und ein Kunde angelegt */
  async function firmaUndKunde(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll", kleinunternehmer: boolean) {
    const input = company.companySchema.parse({
      ...(await company.loadCompany()),
      name: "Musterbetrieb Test",
      strasse: "Musterstraße 1",
      plz: "93047",
      ort: "Regensburg",
      email: "rechnung@example.com",
      steuernummer: "198/113/10010",
      bundesland: "BY",
      iban: "DE89370400440532013000",
      kleinunternehmer,
      kontenrahmen,
      versteuerung,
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
    return { input, kunde };
  }

  /** Regelbesteuert gespeichert, dann (vor der ersten Buchung im Jahr) Kleinunternehmer; gibt den Kunden zurück */
  async function nachDemWechsel(kontenrahmen: "SKR03" | "SKR04" = "SKR03", versteuerung: "ist" | "soll" = "ist", vorher?: () => Promise<void>) {
    const { input, kunde } = await firmaUndKunde(kontenrahmen, versteuerung, false);
    await vorher?.();
    await guard.saveCompany(actor, { ...input, kleinunternehmer: true }, today);
    return kunde;
  }

  const ohneSteuer = { taxTreatment: "kleinunternehmer" as const, taxRate: 0 as const };
  const mitSteuer = { taxTreatment: "regulaer" as const, taxRate: 1900 as const };

  async function entwurf(
    contactId: string,
    serviceTo: string | null,
    art: typeof ohneSteuer | typeof mitSteuer = mitSteuer,
    over: Record<string, unknown> = {},
  ) {
    return invoices.createDraft(actor, {
      contactId,
      issueDate: today,
      serviceFrom: null,
      serviceTo,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Webdesign Dezember", quantity: 1000, unit: "Psch.", unitPrice: 1_500_00, taxRate: art.taxRate }],
      taxTreatment: art.taxTreatment,
      exemptionReason: "",
      taxDetails: { exemption: null, ancillary: null, foreignPlace: null, assetDisposal: false },
      ...over,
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

  const kennzahlen = async (jahr: number, monat: number) => {
    const f = await vat.computeVatFigures({ year: jahr, month: monat });
    return { kz81: f.kz81, tax81: f.tax81, kz48: f.kz48, kleinunternehmer: f.kleinunternehmer };
  };

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: Leistung im Dezember, Rechnung nach dem Wechsel: mit 19 % gebucht, Kz 81 im Zeitraum nach Abschn. 19.7 Abs. 5 UStAE, EÜR Zeilen 15 und 17",
    async (kontenrahmen, versteuerung) => {
      const a = ACCOUNTS[kontenrahmen];
      const kunde = await nachDemWechsel(kontenrahmen, versteuerung);
      const final = await invoices.finalizeInvoice(actor, (await entwurf(kunde, dezember)).id, kleinunternehmerStand);
      expect(final).toMatchObject({ status: "final", taxTreatment: "regulaer", serviceDate: dezember, net: 1_500_00, tax: 285_00 });

      await cash.createCashInvoiceEntry(actor, { invoiceId: final.id, date: today, amount: 1_785_00 }, today);
      const s = await salden();
      expect(s).toMatchObject({ [a.erloese[1900]]: -1_500_00, [a.ust[1900]]: -285_00 });
      expect(s[a.forderungen]).toBeUndefined();
      expect(s[a.erloeseSonder.kleinunternehmer]).toBeUndefined();

      // Soll: im Dezember der Leistung, noch regelbesteuert (Abs. 5 Nr. 1); Ist: im Monat der Zahlung, schon als Kleinunternehmer (Nr. 2)
      const leistungsmonat = await kennzahlen(year - 1, 12);
      const zahlungsmonat = await kennzahlen(year, month);
      expect({ kleinunternehmer: leistungsmonat.kleinunternehmer, zahlungsmonat: zahlungsmonat.kleinunternehmer }).toEqual({
        kleinunternehmer: false,
        zahlungsmonat: true,
      });
      const gemeldet = { kz81: 1_500_00, tax81: 285_00, kz48: 0 };
      const leer = { kz81: 0, tax81: 0, kz48: 0 };
      expect(leistungsmonat).toMatchObject(versteuerung === "soll" ? gemeldet : leer);
      expect(zahlungsmonat).toMatchObject(versteuerung === "ist" ? gemeldet : leer);

      const euer = await reports.euerForYear(year);
      const zeile = (key: string) => euer.einnahmen.find((z) => z.key === key)?.amount ?? 0;
      expect({ ku: zeile("einnahmenKleinunternehmer"), steuerpflichtig: zeile("einnahmenSteuerpflichtig"), ust: zeile("vereinnahmteUst") }).toEqual({
        ku: 0,
        steuerpflichtig: 1_500_00,
        ust: 285_00,
      });
    },
  );

  // Anleitung zur Anlage EÜR 2026, Zeile 12: Umsätze vor dem Übergang gehören in die Zeilen 15 bis 17, ein steuerfreier in Zeile 16
  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: steuerfreie Leistung vor dem Wechsel, als Kleinunternehmer bezahlt: EÜR Zeile 16, nicht Zeile 12",
    async (kontenrahmen, versteuerung) => {
      const kunde = await nachDemWechsel(kontenrahmen, versteuerung);
      const steuerfrei = { taxTreatment: "steuerfrei", exemptionReason: "Steuerfrei nach § 4 Nr. 12 Buchst. a UStG" };
      const final = await invoices.finalizeInvoice(actor, (await entwurf(kunde, dezember, ohneSteuer, steuerfrei)).id, kleinunternehmerStand);
      expect(final).toMatchObject({ status: "final", taxTreatment: "steuerfrei", net: 1_500_00, tax: 0 });
      await cash.createCashInvoiceEntry(actor, { invoiceId: final.id, date: today, amount: 1_500_00 }, today);
      const euer = await reports.euerForYear(year);
      const zeile = (key: string) => euer.einnahmen.find((z) => z.key === key)?.amount ?? 0;
      expect({ ku: zeile("einnahmenKleinunternehmer"), steuerfrei: zeile("einnahmenSteuerfrei") }).toEqual({ ku: 0, steuerfrei: 1_500_00 });
    },
  );

  it("§ 19 lässt sich für eine Leistung vor dem Wechsel nicht festschreiben", async () => {
    const kunde = await nachDemWechsel();
    const draft = await entwurf(kunde, dezember, ohneSteuer);
    await expect(invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).rejects.toThrow(/vor deinem Wechsel zum Kleinunternehmer/);
  });

  // Der Wechsel gilt ab dem 1. Januar, auch wenn er später gespeichert ist; ohne Leistungsangabe zählt das Rechnungsdatum
  it.each([
    ["am Jahresbeginn", jahresbeginn],
    ["ohne Leistungsangabe", null],
  ])("Leistung %s des Jahres mit dem Wechsel: nur § 19", async (_, serviceTo) => {
    const kunde = await nachDemWechsel();
    await expect(invoices.finalizeInvoice(actor, (await entwurf(kunde, serviceTo)).id, kleinunternehmerStand)).rejects.toThrow(/Als Kleinunternehmer/);
    await expect(invoices.finalizeInvoice(actor, (await entwurf(kunde, serviceTo, ohneSteuer)).id, kleinunternehmerStand)).resolves.toMatchObject({
      status: "final",
      taxTreatment: "kleinunternehmer",
    });
  });

  // Abschn. 16.4 UStAE: Bei Ist zählt der Kurs des Monats der Zahlung; Haben rechnet mit dem der Rechnung (invoice-finalize.ts)
  it("Fremdwährung mit Umsatzsteuer bei Ist bleibt gesperrt, auch als Kleinunternehmer", async () => {
    const kunde = await nachDemWechsel("SKR03", "ist");
    const draft = await entwurf(kunde, dezember, mitSteuer, { currency: "CHF", exchangeRate: "0,94" });
    await expect(invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).rejects.toThrow(/gehen nur bei Soll-Versteuerung/);
  });

  // Ein Jahr als Kleinunternehmer hat keine Voranmeldung, die Versteuerung spielt dort keine Rolle (versteuerung-pruefung.ts),
  // auch wenn die Firma heute regelbesteuert ist; für ein regelbesteuertes Jahr davor prüft Haben sie weiter
  // (buchhaltung/jahreswechsel.test.ts)
  it.each([
    ["bleibt Kleinunternehmer", {}],
    ["regelbesteuert ab dem 1. Januar", { kleinunternehmer: false, regelbesteuerungAb: jahresbeginn }],
  ])("Jahr als Kleinunternehmer, danach Ist statt Soll (%s): § 19 im Vorjahr ohne Prüfung der Versteuerung", async (_, danach) => {
    const { input, kunde } = await firmaUndKunde("SKR03", "soll", true);
    const vorjahr = async (tag: string) => (await entwurf(kunde, `${year - 1}-${tag}`, ohneSteuer, { issueDate: `${year - 1}-${tag}` })).id;
    const bezahlt = await invoices.finalizeInvoice(actor, await vorjahr("11-10"), kleinunternehmerStand);
    // Umstellen geht erst ohne offene Rechnung
    await cash.createCashInvoiceEntry(actor, { invoiceId: bezahlt.id, date: `${year - 1}-11-20`, amount: 1_500_00 }, today);
    await guard.saveCompany(actor, { ...input, ...danach, versteuerung: "ist" }, today);
    expect(await invoices.finalizeIssues(await vorjahr("12-30"))).toEqual([]);
  });

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)("%s, %s: Korrektur nach dem Wechsel mindert die Umsatzsteuer (Abschn. 19.7 Abs. 8 UStAE)", async (kontenrahmen, versteuerung) => {
    const a = ACCOUNTS[kontenrahmen];
    const kunde = await nachDemWechsel(kontenrahmen, versteuerung);
    const final = await invoices.finalizeInvoice(actor, (await entwurf(kunde, dezember)).id, kleinunternehmerStand);
    const korrektur = await invoices.createCorrection(actor, final.id, today);
    await kuerzeKorrektur(invoices, actor, korrektur.id);
    const fertig = await invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    expect(fertig).toMatchObject({ kind: "korrektur", taxTreatment: "regulaer" });
    expect(fertig.tax).toBeLessThan(0);
    const steuer = versteuerung === "soll" ? a.ust[1900] : a.ustNichtFaellig[1900];
    expect(await salden()).toMatchObject({ [a.erloese[1900]]: -1_500_00 - fertig.net, [steuer]: -285_00 - fertig.tax });
    // Soll: die Minderung im Monat der Korrektur (§ 17 Abs. 1 UStG); Ist: nichts gezahlt, nichts zu melden
    expect(await kennzahlen(year, month)).toMatchObject(versteuerung === "soll" ? { kz81: fertig.net, tax81: fertig.tax } : { kz81: 0, tax81: 0 });
  });

  it.each([
    ["SKR04", "soll"],
    ["SKR03", "ist"],
  ] as const)("%s, %s: Storno nach dem Wechsel bleibt regelbesteuert und hebt die Buchung auf", async (kontenrahmen, versteuerung) => {
    const kunde = await nachDemWechsel(kontenrahmen, versteuerung);
    const final = await invoices.finalizeInvoice(actor, (await entwurf(kunde, dezember)).id, kleinunternehmerStand);
    const storno = await invoices.cancelInvoice(actor, final.id, today);
    expect(storno).toMatchObject({ kind: "storno", taxTreatment: "regulaer", tax: -285_00 });
    expect(await salden()).toEqual({});
    expect(await kennzahlen(year, month)).toMatchObject(versteuerung === "soll" ? { kz81: -1_500_00, tax81: -285_00 } : { kz81: 0, tax81: 0 });
  });

  // Abs. 6: Eine Leistung nach dem Wechsel fällt unter § 19, auch wenn vorher eine Anzahlung mit Umsatzsteuer berechnet
  // wurde. Die Schlussrechnung verlangt dieselbe Behandlung wie die Anzahlung (advance-deductions.ts); den Übergang bildet
  // Haben noch nicht ab, es bucht also nichts Falsches
  it("Anzahlung vor dem Wechsel, Leistung danach: keine Schlussrechnung, weder regulär noch nach § 19", async () => {
    let anzahlung = "";
    const kunde = await nachDemWechsel("SKR03", "ist", async () => {
      const contactId = (await sql`select id from contacts`)[0]!.id as string;
      const draft = await invoices.createDraft(actor, {
        contactId,
        issueDate: `${year - 1}-11-15`,
        serviceFrom: null,
        serviceTo: null,
        paymentTermDays: 14,
        format: "zugferd",
        note: "",
        variant: "abschlag",
        advanceType: "anzahlung",
        lines: [{ description: "Anzahlung vor Leistung", quantity: 1000, unit: "Psch.", unitPrice: 500_00, taxRate: 1900 }],
      });
      anzahlung = (await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).id;
    });
    const schluss = (art: typeof ohneSteuer | typeof mitSteuer) =>
      entwurf(kunde, jahresbeginn, art, { variant: "schluss", deducts: [anzahlung] }).then((d) => invoices.finalizeInvoice(actor, d.id, kleinunternehmerStand));
    await expect(schluss(mitSteuer)).rejects.toThrow(/Als Kleinunternehmer/);
    await expect(schluss(ohneSteuer)).rejects.toThrow(/andere Umsatzsteuer-Behandlung/);
  });

  describe("Rechnung aus einem Fremdsystem", () => {
    const fremd = (contactId: string, over: Record<string, unknown> = {}) => ({
      number: "FS-2938-1",
      issueDate: today,
      dueDate: today,
      serviceFrom: `${year - 1}-12-01`,
      serviceTo: dezember,
      contactId,
      taxTreatment: "regulaer" as const,
      exemptionReason: "",
      taxes: [{ rate: 1900, net: 800_00, tax: 152_00 }],
      ...over,
    });

    it.each([
      ["SKR03", "soll"],
      ["SKR04", "ist"],
    ] as const)("%s, %s: Leistung vor dem Wechsel wird mit Umsatzsteuer übernommen", async (kontenrahmen, versteuerung) => {
      const a = ACCOUNTS[kontenrahmen];
      const kunde = await nachDemWechsel(kontenrahmen, versteuerung);
      const { id } = await foreign.adoptForeignInvoice(actor, fremd(kunde), pdf, kleinunternehmerStand);
      expect(await sql`select tax_treatment, tax from invoices where id = ${id}`).toEqual([{ tax_treatment: "regulaer", tax: 152_00 }]);
      const steuer = versteuerung === "soll" ? a.ust[1900] : a.ustNichtFaellig[1900];
      expect(await salden()).toEqual({ [a.forderungen]: 952_00, [a.erloese[1900]]: -800_00, [steuer]: -152_00 });
    });

    it("§ 19 für eine Leistung vor dem Wechsel lehnt Haben ab", async () => {
      const kunde = await nachDemWechsel();
      await expect(
        foreign.adoptForeignInvoice(
          actor,
          fremd(kunde, {
            taxTreatment: "kleinunternehmer",
            exemptionReason: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
            taxes: [{ rate: 0, net: 800_00, tax: 0 }],
          }),
          pdf,
          kleinunternehmerStand,
        ),
      ).rejects.toThrow(/vor deinem Wechsel zum Kleinunternehmer/);
    });

    // Der Vorschlag aus der E-Rechnung: Kategorie S für eine Leistung vor dem Wechsel regulär, danach § 19
    it.each([
      ["vor dem Wechsel", `${year - 1}-12-01`, dezember, "regulaer"],
      ["im Jahr des Wechsels", jahresbeginn, jahresbeginn, "kleinunternehmer"],
    ])("E-Rechnung mit Kategorie S zu 19 Prozent über eine Leistung %s: %s vorgeschlagen", async (_, serviceFrom, serviceTo, erwartet) => {
      await nachDemWechsel();
      const datei = await buildEInvoice({
        ...sampleDocument({
          number: "FS-2938-2",
          lines: [{ description: "Webdesign", quantity: 1000, unit: "Psch.", unitPrice: 800_00, taxRate: 1900 }],
        }),
        issueDate: today,
        dueDate: today,
        serviceFrom,
        serviceTo,
      });
      const vorschlag = await foreign.foreignInvoiceProposal({ bytes: datei.pdf, filename: "FS-2938-2.pdf", mimeType: "application/pdf" });
      expect(vorschlag.taxTreatment).toBe(erwartet);
    });

    /** E-Rechnung von heute, Kategorie S zu 19 %, ohne Leistungsdatum (Haben schreibt immer eins, ein Shop lässt es oft weg) */
    async function dateiOhneLeistungsdatum() {
      const kunde = { name: "Musterkunde GmbH", strasse: "Beispielweg 2", plz: "93047", ort: "Regensburg", land: "DE", email: "kunde@example.com" };
      const { xml } = await buildEInvoice({
        ...sampleDocument({
          number: "FS-2938-4",
          buyer: kunde,
          lines: [{ description: "Webdesign", quantity: 1000, unit: "Psch.", unitPrice: 800_00, taxRate: 1900 }],
        }),
        issueDate: today,
        dueDate: today,
      });
      const ohneDatum = xml
        .replace(/<ram:BillingSpecifiedPeriod>[\s\S]*?<\/ram:BillingSpecifiedPeriod>/, "")
        .replace(/<ram:ActualDeliverySupplyChainEvent>[\s\S]*?<\/ram:ActualDeliverySupplyChainEvent>/, "");
      expect(ohneDatum).not.toMatch(/BillingSpecifiedPeriod|ActualDeliverySupplyChainEvent/);
      return { bytes: pdfWithXml(ohneDatum), filename: "FS-2938-4.pdf", mimeType: "application/pdf" };
    }

    // Den Zeitraum nennt dann das Fremdsystem über die REST-API, oft mit der Behandlung. Danach richten sich der Vorschlag fürs
    // Formular, seine Hinweise auf abweichende Angaben (#104) und „Alle eindeutigen übernehmen“ gleich
    it.each([
      ["ohne Behandlung", {}, [], "19 % USt"],
      ["und „regulaer“", { taxTreatment: "regulaer" }, [], "19 % USt"],
      [
        "und „kleinunternehmer“",
        { taxTreatment: "kleinunternehmer" },
        [expect.stringMatching(/^Die REST-API nennt Steuerbehandlung „Inland: Kleinunternehmer/)],
        null,
      ],
    ] as const)(
      "E-Rechnung mit Kategorie S zu 19 Prozent ohne Leistungsdatum, REST-API nennt Zeitraum vor dem Wechsel %s: regulär",
      async (_, behandlung, hinweise, sammel) => {
        await nachDemWechsel();
        const datei = await dateiOhneLeistungsdatum();
        const angaben = { serviceFrom: `${year - 1}-12-01`, serviceTo: dezember, ...behandlung };
        const vorschlag = await foreign.foreignInvoiceProposal(datei, angaben);
        const eindeutig = await invoices.eindeutigeFremdrechnung(datei, angaben);
        const { serviceTo, taxTreatment, warnings } = vorschlag;
        expect({ serviceTo, taxTreatment, warnings, sammel: eindeutig.eindeutig ? eindeutig.steuer : null }).toEqual({
          serviceTo: dezember,
          taxTreatment: "regulaer",
          warnings: hinweise,
          sammel,
        });
      },
    );

    it("dieselbe E-Rechnung ohne Angaben aus der REST-API: Rechnungsdatum von heute, § 19", async () => {
      await nachDemWechsel();
      expect(await foreign.foreignInvoiceProposal(await dateiOhneLeistungsdatum(), null)).toMatchObject({ serviceTo: null, taxTreatment: "kleinunternehmer" });
    });

    // „Alle eindeutigen übernehmen“ (#2628) wie das Formular: Kategorie S zu 19 % vor dem Wechsel ist eindeutig regulär,
    // Kategorie E (§ 19) dafür nicht eindeutig, statt in der Rückfrage als § 19 zu stehen und beim Buchen abgelehnt zu werden
    const ohneUst = { taxTreatment: "kleinunternehmer" as const, exemptionReason: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet." };
    it.each([
      ["Kategorie S zu 19 Prozent", "vor dem Wechsel", dezember, 1900, { eindeutig: true, steuer: "19 % USt" }],
      ["Kategorie S zu 19 Prozent", "im Jahr des Wechsels", jahresbeginn, 1900, { eindeutig: false }],
      ["Kategorie E", "vor dem Wechsel", dezember, 0, { eindeutig: false }],
    ] as const)("E-Rechnung mit %s über eine Leistung %s unter „Alle eindeutigen übernehmen“", async (_, __, tag, taxRate, erwartet) => {
      await nachDemWechsel();
      const kunde = { name: "Musterkunde GmbH", strasse: "Beispielweg 2", plz: "93047", ort: "Regensburg", land: "DE", email: "kunde@example.com" };
      const datei = await buildEInvoice({
        ...sampleDocument({
          number: "FS-2938-3",
          buyer: kunde,
          lines: [{ description: "Webdesign", quantity: 1000, unit: "Psch.", unitPrice: 800_00, taxRate }],
          ...(taxRate === 0 ? ohneUst : {}),
        }),
        issueDate: today,
        dueDate: today,
        serviceFrom: tag,
        serviceTo: tag,
      });
      const ergebnis = await invoices.eindeutigeFremdrechnung({ bytes: datei.pdf, filename: "FS-2938-3.pdf", mimeType: "application/pdf" }, null);
      expect(ergebnis).toMatchObject(erwartet);
    });
  });
});
