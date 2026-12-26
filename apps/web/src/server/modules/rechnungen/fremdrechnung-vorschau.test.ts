import { buildEInvoice } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import type { Uebernahmevorschau } from "./fremdrechnung-vorschau.ts";

/*
 * „So wird gebucht“ beim Übernehmen (#3743): Die Vorschau nennt dieselben Buchungen, die das Übernehmen danach ins Journal
 * schreibt, und schreibt selbst nichts. Beispiele: Rechnung SHOP-1042 über 119,00 € mit Leistung im November, ihr Storno
 * und eine Teilkorrektur, dazu eine Korrektur zu einer Rechnung vor dem Start.
 */
describe.skipIf(!testDatabaseUrl)("Buchungsvorschau beim Übernehmen (Postgres, #3743)", () => {
  let foreign: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let bank: typeof import("../bank/index.ts");
  let kst: typeof import("../kostenstellen/index.ts");
  let sql: postgres.Sql;
  const actor = "test:vorschau";
  const startInHaben = async () => "2026-01-01";
  const deps = { umsatzStand: kleinunternehmerStand, startInHaben };
  const artikel = (description: string, unitPrice: number) => ({ description, quantity: 1000, unit: "Psch." as const, unitPrice, taxRate: 1900 as const });
  const zeilen = [artikel("Artikel A", 5_000), artikel("Artikel B", 5_000)];
  const bezug = { number: "SHOP-1042", issueDate: "2026-10-02" };
  const leistung = { issueDate: "2026-10-02", dueDate: "2026-10-16", serviceFrom: "2026-11-01", serviceTo: "2026-11-30" };
  const datei = (bytes: Uint8Array) => ({ bytes, filename: "original.pdf", mimeType: "application/pdf" });
  const pdfs: Record<"rechnung" | "sofort" | "storno" | "korrektur" | "vorStart", Uint8Array> = {} as never;
  let contactId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    foreign = await import("./index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    bank = await import("../bank/index.ts");
    kst = await import("../kostenstellen/index.ts");
    const rechnung = { ...sampleDocument({ number: "SHOP-1042", lines: zeilen }), ...leistung };
    pdfs.rechnung = (await buildEInvoice(rechnung)).pdf;
    pdfs.sofort = (await buildEInvoice({ ...rechnung, serviceFrom: undefined, serviceTo: undefined })).pdf;
    const minderung = (kind: "storno" | "korrektur", number: string, lines: typeof zeilen) =>
      buildEInvoice({ ...sampleDocument({ kind, number, lines }), ...leistung, issueDate: "2026-10-20", dueDate: "2026-10-20", corrects: bezug });
    pdfs.storno = (await minderung("storno", "SHOP-S-1", zeilen)).pdf;
    pdfs.korrektur = (await minderung("korrektur", "SHOP-G-1", [zeilen[1]!])).pdf;
    pdfs.vorStart = (
      await buildEInvoice({
        ...sampleDocument({ kind: "storno", number: "SHOP-K-1", lines: zeilen }),
        issueDate: "2026-10-20",
        dueDate: "2026-10-20",
        serviceFrom: "2025-12-15",
        serviceTo: "2025-12-15",
        corrects: { number: "SHOP-ALT-1", issueDate: "2025-12-15" },
      })
    ).pdf;
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate seals, audit_log, company, year_closings, invoice_settlements, invoices, invoice_number_counters, contacts, journal_entries,
      write_offs, allocations, cash_entries, bank_transactions, bank_imports, bank_accounts, cost_centers, betriebe cascade`;
  });

  interface Firma {
    kontenrahmen: "SKR03" | "SKR04";
    versteuerung: "ist" | "soll";
    gmbh?: boolean;
    kleinunternehmer?: boolean;
  }

  async function firma({ kontenrahmen, versteuerung, gmbh = false, kleinunternehmer = false }: Firma) {
    await sql`insert into company (id, name, rechtsform, kleinunternehmer, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban,
                                   kontenrahmen, versteuerung, datev_berater_nr, datev_mandant_nr)
      values (1, 'Erika Mustermann', ${gmbh ? "gmbh" : "einzelunternehmen"}, ${kleinunternehmer}, 'Lindenstraße 12', '10969', 'Berlin',
              'rechnung@mustermann.example', '+49 30 1234567', '13/345/67890', 'DE123456789', 'BE', 'DE89370400440532013000', ${kontenrahmen}, ${versteuerung}, '1001', '1')`;
    const kunde = { kundennummer: "", name: "Musterkunde GmbH", strasse: "Marktplatz 3", plz: "93047", ort: "Regensburg", land: "DE", email: "k@example.com" };
    contactId = (await contacts.createContact(actor, { ...kunde, ustId: "", iban: "", leitwegId: "", defaultFormat: null })).id;
  }

  const rechnungsAngaben = async (pdf: Uint8Array, over: Record<string, unknown> = {}) => {
    const vorschlag = await foreign.foreignInvoiceProposal(datei(pdf));
    return { ...vorschlag, contactId, ...over };
  };
  const uebernehmen = async (pdf = pdfs.rechnung, over: Record<string, unknown> = {}) =>
    foreign.adoptForeignInvoiceFile(actor, await rechnungsAngaben(pdf, over), datei(pdf), kleinunternehmerStand);
  const minderungsAngaben = async (pdf: Uint8Array) => {
    const { cancels, korrigiert, number, issueDate } = await foreign.foreignInvoiceProposal(datei(pdf));
    return { invoiceId: (cancels ?? korrigiert)!.invoiceId, number, issueDate };
  };
  const zahlen = (invoiceId: string, amount: number) => bank.createCashInvoiceEntry(actor, { invoiceId, date: "2026-10-05", amount }, "2026-12-01");

  type Zeile = { account: string; debit: number; credit: number };
  const sortiert = (buchungen: { datum: string; titel: string; zeilen: Zeile[] }[]) =>
    buchungen
      .map((b) => ({ datum: b.datum, titel: b.titel, zeilen: b.zeilen.map((z) => `${z.account} ${z.debit} ${z.credit}`).sort() }))
      .sort((a, b) => `${a.datum} ${a.titel}`.localeCompare(`${b.datum} ${b.titel}`));

  async function journalSeit(bekannt: string[]) {
    const rows = await sql`select e.id, e.date::text as datum, e.description as titel,
        json_agg(json_build_object('account', l.account, 'debit', l.debit, 'credit', l.credit)) as zeilen
      from journal_entries e join journal_lines l on l.entry_id = e.id group by e.id`;
    return rows.filter((r) => !bekannt.includes(r.id)).map((r) => ({ datum: r.datum as string, titel: r.titel as string, zeilen: r.zeilen as Zeile[] }));
  }

  const stand = async () =>
    sql`select (select count(*) from invoices)::int as belege, (select count(*) from journal_entries)::int as buchungen,
      (select count(*) from audit_log)::int as protokoll, (select coalesce(sum(last), 0) from invoice_number_counters)::int as zaehler`;

  const buchungenVon = (vorschau: Uebernahmevorschau) => {
    if ("problem" in vorschau) throw new Error(vorschau.problem);
    return vorschau.buchungen;
  };

  /** Vorschau, dann Übernehmen: Die Vorschau schreibt nichts, und das Journal bekommt genau ihre Buchungen */
  async function vergleiche(art: Parameters<typeof foreign.uebernahmeVorschau>[0], angaben: unknown, pdf: Uint8Array, ausfuehren: () => Promise<unknown>) {
    const vorher = await stand();
    const vorschau = await foreign.uebernahmeVorschau(art, angaben, datei(pdf), deps);
    expect(await stand()).toEqual(vorher);
    const bekannt = (await sql`select id from journal_entries`).map((r) => r.id as string);
    await ausfuehren();
    const gebucht = await journalSeit(bekannt);
    expect(sortiert(buchungenVon(vorschau))).toEqual(sortiert(gebucht));
    return gebucht;
  }

  const FIRMEN: Firma[] = [
    { kontenrahmen: "SKR03", versteuerung: "ist" },
    { kontenrahmen: "SKR04", versteuerung: "soll" },
    { kontenrahmen: "SKR03", versteuerung: "ist", gmbh: true },
    { kontenrahmen: "SKR04", versteuerung: "soll", gmbh: true },
  ];

  describe.each(FIRMEN)("$kontenrahmen, $versteuerung, GmbH $gmbh", (einstellung) => {
    it("Rechnung mit späterer Leistung: Buchung, Abgrenzung und Steuer auf die Anzahlung", async () => {
      await firma(einstellung);
      const angaben = await rechnungsAngaben(pdfs.rechnung);
      const gebucht = await vergleiche("rechnung", angaben, pdfs.rechnung, () => uebernehmen());
      const titel = gebucht.map((b) => b.titel.split(" SHOP")[0]);
      expect(titel).toContain(einstellung.gmbh ? "Erlösabgrenzung Rechnung" : "Rechnung");
      expect(titel.includes("Umsatzsteuer Anzahlung")).toBe(einstellung.versteuerung === "soll");
    }, 30_000);

    it("Storno einer bezahlten Rechnung", async () => {
      await firma(einstellung);
      const { id } = await uebernehmen(pdfs.sofort);
      await zahlen(id, 11_900);
      const angaben = await minderungsAngaben(pdfs.storno);
      await vergleiche("storno", angaben, pdfs.storno, () => foreign.adoptForeignCancellationFile(actor, angaben, datei(pdfs.storno)));
    }, 30_000);

    it("Teilkorrektur einer bezahlten Rechnung mit späterer Leistung", async () => {
      await firma(einstellung);
      const { id } = await uebernehmen();
      await zahlen(id, 11_900);
      const angaben = await minderungsAngaben(pdfs.korrektur);
      await vergleiche("korrektur", angaben, pdfs.korrektur, () => foreign.adoptForeignCorrectionFile(actor, angaben, datei(pdfs.korrektur)));
    }, 30_000);
  });

  it("Rechnung ohne Leistungszeitraum, Gutschrift und Kostenstellen", async () => {
    await firma({ kontenrahmen: "SKR03", versteuerung: "soll" });
    const kost1Id = await kst.createCostCenter(actor, { dimension: "kost1", code: "SHOP", name: "Shop" });
    const angaben = await rechnungsAngaben(pdfs.sofort, { art: "gutschrift", kost1Id });
    const gebucht = await vergleiche("rechnung", angaben, pdfs.sofort, () => uebernehmen(pdfs.sofort, { art: "gutschrift", kost1Id }));
    expect(gebucht.map((b) => b.titel)).toContain("Gutschrift SHOP-1042 aus dem Fremdsystem · Musterkunde GmbH");
  }, 30_000);

  it.each(["storno", "korrektur"] as const)(
    "Soll, bezahlt, ohne Leistungszeitraum: %s hält die Steuer bis zur Rückzahlung",
    async (art) => {
      await firma({ kontenrahmen: "SKR03", versteuerung: "soll" });
      const ohneDatei = new TextEncoder().encode("%PDF-1.7\n");
      const { id } = await foreign.adoptForeignInvoice(
        actor,
        { number: "SHOP-1042", issueDate: "2026-10-02", dueDate: "2026-10-16", contactId, taxes: [{ rate: 1900, net: 10_000, tax: 1_900 }] },
        ohneDatei,
        kleinunternehmerStand,
      );
      await zahlen(id, 11_900);
      const pdf = pdfs[art];
      const angaben = await minderungsAngaben(pdf);
      const ausfuehren = art === "storno" ? foreign.adoptForeignCancellationFile : foreign.adoptForeignCorrectionFile;
      const gebucht = await vergleiche(art, angaben, pdf, () => ausfuehren(actor, angaben, datei(pdf)));
      expect(gebucht.map((b) => b.titel)).toContain("Umsatzsteuer bis zur Rückzahlung SHOP-1042");
    },
    30_000,
  );

  it("Korrektur zu einer Rechnung vor dem Start", async () => {
    await firma({ kontenrahmen: "SKR04", versteuerung: "soll" });
    const angaben = { contactId, number: "SHOP-K-1", issueDate: "2026-10-20", bezahlt: true as const };
    await vergleiche("vorstart", angaben, pdfs.vorStart, () => foreign.adoptKorrekturVorStartFile(actor, angaben, datei(pdfs.vorStart), startInHaben));
  }, 30_000);

  it("nennt die Rückfrage zur Kleinunternehmergrenze als Hinweis", async () => {
    await firma({ kontenrahmen: "SKR03", versteuerung: "ist", kleinunternehmer: true });
    const pdf = new TextEncoder().encode("%PDF-1.7\n");
    const angaben = {
      number: "K-1",
      issueDate: "2026-10-02",
      dueDate: "2026-10-16",
      contactId,
      taxTreatment: "kleinunternehmer",
      taxes: [{ rate: 0, net: 20_000_000, tax: 0 }],
    };
    const vorschau = await foreign.uebernahmeVorschau("rechnung", angaben, datei(pdf), deps);
    expect(vorschau).toMatchObject({ hinweis: expect.stringContaining("Kleinunternehmergrenze"), buchungen: [{ datum: "2026-10-02" }] });
  });

  it("nennt statt der Buchungen den Grund", async () => {
    await firma({ kontenrahmen: "SKR03", versteuerung: "ist" });
    const problem = async (art: Parameters<typeof foreign.uebernahmeVorschau>[0], angaben: unknown, pdf: Uint8Array) =>
      foreign.uebernahmeVorschau(art, angaben, datei(pdf), deps);
    const angaben = await rechnungsAngaben(pdfs.rechnung);
    expect(await problem("rechnung", { ...angaben, contactId: "" }, pdfs.rechnung)).toEqual({ problem: "Der Kunde fehlt." });
    expect(await problem("rechnung", { ...angaben, number: "" }, pdfs.rechnung)).toEqual({ problem: "Die Angaben sind noch unvollständig." });
    expect(await problem("rechnung", { ...angaben, taxes: [{ rate: 1900, net: 1, tax: 0 }] }, pdfs.rechnung)).toMatchObject({
      problem: expect.stringContaining("passt nicht zu den Angaben"),
    });
    await uebernehmen();
    expect(await problem("rechnung", angaben, pdfs.rechnung)).toEqual({ problem: "Die Rechnungsnummer SHOP-1042 gibt es in Haben schon." });
    const storno = await minderungsAngaben(pdfs.storno);
    await sql`insert into year_closings(year) values (2026)`;
    expect(await problem("storno", storno, pdfs.storno)).toMatchObject({ problem: expect.stringContaining("2026 ist abgeschlossen") });
  }, 30_000);

  it.each(["storno", "korrektur"] as const)(
    "%s zu einer Rechnung mit Kostenstelle",
    async (art) => {
      await firma({ kontenrahmen: "SKR03", versteuerung: "soll" });
      const kost1Id = await kst.createCostCenter(actor, { dimension: "kost1", code: "SHOP", name: "Shop" });
      await uebernehmen(pdfs.sofort, { kost1Id });
      const angaben = await minderungsAngaben(pdfs[art]);
      const ausfuehren = art === "storno" ? foreign.adoptForeignCancellationFile : foreign.adoptForeignCorrectionFile;
      await vergleiche(art, angaben, pdfs[art], () => ausfuehren(actor, angaben, datei(pdfs[art])));
    },
    30_000,
  );

  it("Korrektur einer bezahlten Rechnung mit Kostenstelle: Steuer auf die Anzahlung wie gebucht (#3909)", async () => {
    await firma({ kontenrahmen: "SKR04", versteuerung: "soll" });
    const kost1Id = await kst.createCostCenter(actor, { dimension: "kost1", code: "SHOP", name: "Shop" });
    const { id } = await uebernehmen(pdfs.rechnung, { kost1Id });
    await zahlen(id, 11_900);
    const angaben = await minderungsAngaben(pdfs.korrektur);
    await vergleiche("korrektur", angaben, pdfs.korrektur, () => foreign.adoptForeignCorrectionFile(actor, angaben, datei(pdfs.korrektur)));
    const kost1 =
      await sql`select distinct l.kost1 from journal_lines l join journal_entries e on e.id = l.entry_id where e.description like 'Umsatzsteuer Anzahlung %'`;
    expect([...kost1]).toEqual([{ kost1: "SHOP" }]);
  }, 30_000);

  it("nennt statt der Buchungen, dass eine Korrektur unter den ausgebuchten Teil mindert", async () => {
    await firma({ kontenrahmen: "SKR03", versteuerung: "soll" });
    const { id } = await uebernehmen(pdfs.sofort);
    await zahlen(id, 100);
    await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-10-06", amount: 11_800 });
    const angaben = await minderungsAngaben(pdfs.korrektur);
    expect(await foreign.uebernahmeVorschau("korrektur", angaben, datei(pdfs.korrektur), deps)).toMatchObject({
      problem: expect.stringContaining("als Skonto oder Forderungsausfall ausgebucht"),
    });
  }, 30_000);
});
