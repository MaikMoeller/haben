import { ACCOUNTS, type Kontenrahmen } from "@haben/core";
import { buildEInvoice } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Korrektur aus dem Fremdsystem (#3108) über den Wechsel zwischen Kleinunternehmer und Regelbesteuerung: Sie folgt der
 * Besteuerung der Rechnung, nicht dem Stand am Tag der Korrektur (Abschn. 19.7 Abs. 3 UStAE, BMF-Schreiben vom 18.03.2025).
 * Wie in kleinunternehmer-nach-wechsel.test.ts mit dem laufenden Jahr: Die Rechnung ist vom 15.12. des Vorjahres, der Wechsel
 * zum 1.1., die Korrektur von heute (im Issue: 15.12.2026, 01.01.2027 und 08.01.2027). Das Änderungsprotokoll der Firmendaten
 * trägt den Tag des Testlaufs; der Wechsel gilt also ab heute, die Rechnung liegt davor.
 */
describe.skipIf(!testDatabaseUrl)("Korrektur aus dem Fremdsystem über den Wechsel (Postgres, #3108)", () => {
  let sql: postgres.Sql;
  let company: typeof import("../stammdaten/company.ts");
  let guard: typeof import("../auswertungen/settings-guard.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let foreign: typeof import("./fremdrechnung.ts");
  let korrektur: typeof import("./fremdkorrektur-uebernommen.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const wechsel = `${year}-01-01`;
  const dezember = `${year - 1}-12-15`;
  const actor = "test:fremdkorrektur-wechsel";
  const paragraf19 = "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.";

  beforeAll(async () => {
    sql = await setupTestDb();
    company = await import("../stammdaten/company.ts");
    guard = await import("../auswertungen/settings-guard.ts");
    contacts = await import("../stammdaten/contacts.ts");
    foreign = await import("./fremdrechnung.ts");
    korrektur = await import("./fremdkorrektur-uebernommen.ts");
    vat = await import("../umsatzsteuer/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate write_offs, allocations, cash_entries, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, vat_return_submissions, vat_returns, einrichtung, company, seals, audit_log,
      audit_chain cascade`;
  });

  async function firma(kontenrahmen: Kontenrahmen, versteuerung: "ist" | "soll", kleinunternehmer: boolean) {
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
    return { id, input };
  }

  /** Rechnung FS-1 vom 15.12. des Vorjahres, Leistung im Dezember, wie über „Ausgangsrechnung hochladen“ übernommen */
  async function rechnung(contactId: string, ku: boolean) {
    const doc = sampleDocument({
      number: "FS-1",
      ...(ku ? { taxTreatment: "kleinunternehmer" as const, exemptionReason: paragraf19 } : {}),
      lines: [{ description: "Webdesign Dezember", quantity: 1000, unit: "Psch.", unitPrice: 800_00, taxRate: ku ? 0 : 1900 }],
    });
    const { pdf } = await buildEInvoice({ ...doc, issueDate: dezember, dueDate: dezember, serviceFrom: `${year - 1}-12-01`, serviceTo: dezember });
    const datei = { bytes: pdf, filename: "FS-1.pdf", mimeType: "application/pdf" };
    const proposal = await foreign.foreignInvoiceProposal(datei);
    return foreign.adoptForeignInvoiceFile(actor, { ...proposal, contactId }, datei, kleinunternehmerStand);
  }

  /** Gutschrift FS-2 von heute über 300,00 € netto, mit Steuerkategorie wie die Rechnung (`ku`) oder nach dem Stand heute */
  async function gutschrift(ku: boolean) {
    const doc = sampleDocument({
      kind: "korrektur",
      number: "FS-2",
      ...(ku ? { taxTreatment: "kleinunternehmer" as const, exemptionReason: paragraf19 } : {}),
      lines: [{ description: "Nachlass Webdesign", quantity: 1000, unit: "Psch.", unitPrice: 300_00, taxRate: ku ? 0 : 1900 }],
    });
    const { pdf } = await buildEInvoice({
      ...doc,
      issueDate: today,
      dueDate: today,
      serviceFrom: `${year - 1}-12-01`,
      serviceTo: dezember,
      corrects: { number: "FS-1", issueDate: dezember },
    });
    return { bytes: pdf, filename: "FS-2.pdf", mimeType: "application/pdf" };
  }

  async function uebernehmen(datei: Awaited<ReturnType<typeof gutschrift>>) {
    const proposal = await foreign.foreignInvoiceProposal(datei);
    return korrektur.adoptForeignCorrectionFile(actor, { invoiceId: proposal.korrigiert!.invoiceId, number: "FS-2", issueDate: today }, datei);
  }

  const salden = async () =>
    Object.fromEntries(
      (await sql`select account, sum(debit - credit)::int as saldo from journal_lines group by account having sum(debit - credit) <> 0 order by 1`).map((r) => [
        r.account,
        r.saldo,
      ]),
    );

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)("%s, %s: Kleinunternehmer → Regelbesteuerung: Korrektur ohne Umsatzsteuer, nur der Erlös nach § 19", async (kontenrahmen, versteuerung) => {
    const a = ACCOUNTS[kontenrahmen];
    const { id: kunde, input } = await firma(kontenrahmen, versteuerung, true);
    await guard.saveCompany(actor, { ...input, kleinunternehmer: false, regelbesteuerungAb: wechsel }, today);
    await rechnung(kunde, true);
    const { id } = await uebernehmen(await gutschrift(true));
    expect(await sql`select kind, tax_treatment, net, tax from invoices where id = ${id}`).toEqual([
      { kind: "korrektur", tax_treatment: "kleinunternehmer", net: -300_00, tax: 0 },
    ]);
    expect(await salden()).toEqual({ [a.forderungen]: 500_00, [a.erloeseSonder.kleinunternehmer]: -500_00 });
    // Nicht in der Voranmeldung des Monats der Korrektur
    expect(await vat.computeVatFigures({ year, month })).toMatchObject({ kz81: 0, tax81: 0, kz86: 0, kz48: 0 });
  });

  it("Kleinunternehmer → Regelbesteuerung: eine Korrektur mit 19 % nach dem Stand heute lehnt Haben ab und nennt beide Behandlungen", async () => {
    const { id: kunde, input } = await firma("SKR03", "soll", true);
    await guard.saveCompany(actor, { ...input, kleinunternehmer: false, regelbesteuerungAb: wechsel }, today);
    await rechnung(kunde, true);
    const datei = await gutschrift(false);
    const problem = /Steuerkategorie S zu 19 % \(Inland: Regulär.*\), die Rechnung FS-1 ist „Inland: Kleinunternehmer, ohne Umsatzsteuer“/;
    expect((await foreign.foreignInvoiceProposal(datei)).korrigiert?.problem).toMatch(problem);
    await expect(uebernehmen(datei)).rejects.toThrow(problem);
  });

  it.each([
    ["SKR04", "soll"],
    ["SKR03", "ist"],
  ] as const)("%s, %s: Regelbesteuerung → Kleinunternehmer: Korrektur mindert Erlös und Umsatzsteuer", async (kontenrahmen, versteuerung) => {
    const a = ACCOUNTS[kontenrahmen];
    const { id: kunde, input } = await firma(kontenrahmen, versteuerung, false);
    await rechnung(kunde, false);
    await guard.saveCompany(actor, { ...input, kleinunternehmer: true }, today);
    const { id } = await uebernehmen(await gutschrift(false));
    expect(await sql`select kind, tax_treatment, net, tax from invoices where id = ${id}`).toEqual([
      { kind: "korrektur", tax_treatment: "regulaer", net: -300_00, tax: -57_00 },
    ]);
    const steuer = versteuerung === "soll" ? a.ust[1900] : a.ustNichtFaellig[1900];
    expect(await salden()).toMatchObject({ [a.forderungen]: 595_00, [a.erloese[1900]]: -500_00, [steuer]: -95_00 });
    // Soll: die Minderung im Monat der Korrektur (§ 17 Abs. 1 UStG), auch als Kleinunternehmer; Ist: nichts gezahlt, nichts zu melden
    expect(await vat.computeVatFigures({ year, month })).toMatchObject(versteuerung === "soll" ? { kz81: -300_00, tax81: -57_00 } : { kz81: 0, tax81: 0 });
  });

  it("Regelbesteuerung → Kleinunternehmer: eine Korrektur mit Kategorie E lehnt Haben ab und nennt beide Behandlungen", async () => {
    const { id: kunde, input } = await firma("SKR04", "soll", false);
    await rechnung(kunde, false);
    await guard.saveCompany(actor, { ...input, kleinunternehmer: true }, today);
    const datei = await gutschrift(true);
    const problem = /Steuerkategorie E zu 0 % \(.*Kleinunternehmer.*\), die Rechnung FS-1 ist „Inland: Regulär/;
    expect((await foreign.foreignInvoiceProposal(datei)).korrigiert?.problem).toMatch(problem);
    await expect(uebernehmen(datei)).rejects.toThrow(problem);
  });
});
