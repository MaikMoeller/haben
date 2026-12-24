import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { EricGeprueftClient } from "../../test-eric.ts";
import { beimSendenBeendet } from "../elster/test-abbruch.ts";
import { klaeren } from "../finanzamt/test-klaeren.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Anlage EÜR je Betrieb abgeben (#484, Stufe 3-5): Ein Einzelunternehmer mit den Betrieben Beratung (Rückfall-Betrieb, selbständig) und
 * Photovoltaik (gewerblich). Mit eingeschalteten Betrieben geht die Anlage EÜR je Betrieb raus, übermittelt (Fake-Client mit ERiC-Prüfung, wo
 * ERiC da ist) oder vermerkt; die gemeinsame Abgabe ist gesperrt, ein Altjahr mit gemeinsamer Abgabe bleibt gemeinsam.
 */

/** Review Runde 3b: zählt die Durchläufe der EÜR je Betrieb (euerJeBetrieb), die euerAbgegebeneJahre für die Fristen rechnet */
const zaehler = vi.hoisted(() => ({ euerJeBetrieb: 0 }));
vi.mock("../auswertungen/betriebe-euer.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../auswertungen/betriebe-euer.ts")>();
  return {
    ...original,
    euerJeBetrieb: (...args: Parameters<typeof original.euerJeBetrieb>) => {
      zaehler.euerJeBetrieb++;
      return original.euerJeBetrieb(...args);
    },
  };
});

const TODAY = "2026-10-02";
const YEAR = 2025;

describe.skipIf(!testDatabaseUrl)("Anlage EÜR je Betrieb abgeben (Postgres, #484)", () => {
  let annual: typeof import("./annual.ts");
  let abgaben: typeof import("./abgaben.ts");
  let vermerk: typeof import("./vermerk.ts");
  let pruefen: typeof import("./erklaert-pruefen.ts");
  let meinElster: typeof import("./mein-elster.ts");
  let fristen: typeof import("../finanzamt/fristen.ts");
  let gewinnermittlung: typeof import("../gewinnermittlung/pruefung.ts");
  let iab: typeof import("../buchhaltung/iab.ts");
  let bank: typeof import("../bank/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let documents: typeof import("../belege/documents.ts");
  let dbModul: typeof import("../../db/index.ts");
  let crypto: typeof import("../../crypto.ts");
  let sql: postgres.Sql;
  const actor = "betriebe-abgabe";
  let lauf = 0;
  let ber: string;
  let pv: string;
  let kost: { BER: string; PV: string };

  beforeAll(async () => {
    sql = await setupTestDb();
    annual = await import("./annual.ts");
    abgaben = await import("./abgaben.ts");
    vermerk = await import("./vermerk.ts");
    pruefen = await import("./erklaert-pruefen.ts");
    meinElster = await import("./mein-elster.ts");
    fristen = await import("../finanzamt/fristen.ts");
    gewinnermittlung = await import("../gewinnermittlung/pruefung.ts");
    iab = await import("../buchhaltung/iab.ts");
    bank = await import("../bank/index.ts");
    invoices = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    documents = await import("../belege/documents.ts");
    dbModul = await import("../../db/index.ts");
    crypto = await import("../../crypto.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function reset(betriebe = true) {
    await leeren(
      sql,
    )`truncate annual_submissions, year_closings, vat_return_filings, vat_return_submissions, vat_returns, vat_frequencies, vat_extensions, write_offs,
      allocations, bank_transactions, bank_imports, bank_accounts, external_imports, journal_lines, journal_entries, document_amounts, document_splits, documents,
      invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, iab_abzuege, cost_centers, betriebe, company, elster_certificates cascade`;
    await sql`insert into company (id, name, rechtsform, mehrere_betriebe, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, kontenrahmen, versteuerung,
                                   datev_berater_nr, datev_mandant_nr, einkunftsart, taetigkeit)
      values (1, 'Testfirma', 'einzelunternehmen', ${betriebe}, 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '0941 1', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'SKR03', 'soll', '29098', '55003', 'selbstaendig', 'Beratung und Photovoltaik')`;
    await sql`insert into elster_certificates (filename, ciphertext) values ('test.pfx', ${crypto.encrypt(new Uint8Array([1, 2, 3]))})`;
    const betrieb = async (name: string, art: string, isFallback: boolean) =>
      (
        await sql<
          { id: string }[]
        >`insert into betriebe (name, einkunftsart, is_fallback, created_by) values (${name}, ${art}, ${isFallback}, 'test') returning id`
      )[0]!.id;
    ber = await betrieb("Beratung", "selbstaendig", true);
    pv = await betrieb("Photovoltaik", "gewerbe", false);
    const kostenstelle = async (code: string, betriebId: string) =>
      (
        await sql<
          { id: string }[]
        >`insert into cost_centers (dimension, code, name, betrieb_id, created_by) values ('kost1', ${code}, ${code}, ${betriebId}, 'test') returning id`
      )[0]!.id;
    kost = { BER: await kostenstelle("KBER", ber), PV: await kostenstelle("KPV", pv) };
    // Beratung 1.000 € netto, Photovoltaik 500 € netto Einnahmen und 200 € Ausgaben, alles bezahlt
    await rechnung("2025-05-10", 100_000, "BER");
    await rechnung("2025-06-10", 50_000, "PV");
    await beleg("2025-06-12", 20_000);
  }

  /** Ein Umsatz auf dem Konto: Betrag mit Vorzeichen in Cent */
  async function umsatz(datum: string, betrag: number) {
    const euro = (Math.abs(betrag) / 100).toFixed(2).replace(".", ",");
    const [jahr, monat, tag] = datum.split("-");
    const zweck = `Zahlung ${++lauf}`;
    const csv =
      `"Girokonto";"DE89 3704 0044 0532 0130 00"\n\n` +
      `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n` +
      `"${tag}.${monat}.${jahr!.slice(2)}";"${tag}.${monat}.${jahr!.slice(2)}";"Gebucht";"${betrag < 0 ? "Finanzamt" : "Kunde"}";"Testfirma";"${zweck}";"${betrag < 0 ? "Ausgang" : "Eingang"}";"DE02100100100006820101";"${betrag < 0 ? "-" : ""}${euro}";"";"";""\n`;
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(csv), filename: `abgabe-${lauf}.csv` }, null);
    return (await sql`select id from bank_transactions where purpose = ${zweck}`)[0]!.id as string;
  }

  async function rechnung(datum: string, netto: number, betrieb: keyof typeof kost) {
    const kontakt = await stammdaten.createContact(actor, {
      kundennummer: "",
      name: `Nordwerk Software GmbH ${++lauf}`,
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
    const draft = await invoices.createDraft(actor, {
      contactId: kontakt.id,
      issueDate: datum,
      serviceFrom: datum,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Leistung", quantity: 1000, unit: "Psch.", unitPrice: netto, taxRate: 1900, kost1Id: kost[betrieb] }],
    } as never);
    const rechnung = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    const brutto = Math.round(netto * 1.19);
    await bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(datum, brutto), invoiceId: rechnung.id, amount: brutto });
  }

  async function beleg(datum: string, netto: number) {
    lauf++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, lauf % 256, Math.floor(lauf / 256), 92]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `abgabe-${lauf}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Stadtwerke Beispiel GmbH",
        supplierUstId: "",
        invoiceNumber: `A-${lauf}`,
        documentDate: datum,
        dueDate: null,
        payment: "privat",
        note: "",
        category: "software",
        amounts: [{ taxRate: 1900, net: netto, tax: Math.round(netto * 0.19) }],
        positions: [{ category: "software", taxRate: 1900, net: netto, kost1Id: kost.PV }],
      } as never),
    );
    await documents.bookDocument(actor, id);
  }

  /** Prüflauf, Testübermittlung oder Übermittlung der Anlage EÜR; Betrieb als id, ohne Angabe die gemeinsame Abgabe */
  async function abgabe(kind: "validate" | "test" | "send", betriebId?: string, berichtigung = false, year = YEAR) {
    const client = new EricGeprueftClient();
    const lokal = { validate: client.validate.bind(client), send: client.send.bind(client), fetchPostfach: client.fetchPostfach.bind(client) };
    return annual.submitAnnual(actor, "euer", year, lokal, { kind, pin: "1234", herstellerId: "12345", today: TODAY, betriebId, berichtigung });
  }

  const zeilen = () =>
    sql<
      { betrieb_id: string | null; kind: string; request_xml: string; figures: Record<string, unknown> }[]
    >`select betrieb_id, kind, request_xml, figures from annual_submissions
      where form = 'euer' and ok and kind = 'send' order by created_at`;
  const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];

  async function vermerken(betriebId: string | undefined, ticket: string, extra: { amount?: number; abweichungBestaetigt?: boolean } = {}) {
    const gewinn = (await annual.euerYear(YEAR, betriebId)).gewinn;
    return vermerk.vermerkeJahresabgabe(
      actor,
      "euer",
      YEAR,
      {
        filedOn: `${YEAR + 1}-02-01`,
        transferTicket: ticket,
        amount: extra.amount ?? gewinn,
        note: "Mit der Steuerberatung abgegeben",
        abweichungBestaetigt: extra.abweichungBestaetigt,
        betriebId,
      },
      TODAY,
    );
  }

  it("übermittelt je Betrieb eine Anlage EÜR unter derselben Steuernummer: Art des Betriebs, Rechtsform und Einkunftsart unterscheiden sie", async () => {
    await reset();
    expect((await abgabe("send", ber)).ok).toBe(true);
    expect((await abgabe("send", pv)).ok).toBe(true);
    const [a, b] = await zeilen();
    expect([a!.betrieb_id, b!.betrieb_id]).toEqual([ber, pv]);
    expect([tag(a!.request_xml, "E6000017"), tag(a!.request_xml, "E6000602"), tag(a!.request_xml, "E6000603")]).toEqual(["Beratung", "140", "3"]);
    expect([tag(b!.request_xml, "E6000017"), tag(b!.request_xml, "E6000602"), tag(b!.request_xml, "E6000603")]).toEqual(["Photovoltaik", "120", "2"]);
    expect(tag(a!.request_xml, "StNr")).toBe("9198011310010");
    expect(tag(b!.request_xml, "StNr")).toBe("9198011310010");
    // Gewinn je Betrieb, nicht der gemeinsame
    const [gBer, gPv] = [(await annual.euerYear(YEAR, ber)).gewinn, (await annual.euerYear(YEAR, pv)).gewinn];
    expect(gBer).toBeGreaterThan(gPv);
    expect(gPv).toBeGreaterThan(0);
    expect([a!.figures.gewinn, b!.figures.gewinn]).toEqual([gBer, gPv]);
    for (const z of [a!, b!]) {
      expect(z.request_xml).not.toContain("E6000026");
      expect(z.request_xml).not.toContain("E6000404");
    }
  }, 120_000);

  it("ein Betrieb lässt sich nicht zweimal übermitteln", async () => {
    await reset();
    await abgabe("send", ber);
    await expect(abgabe("send", ber)).rejects.toThrow(/schon übermittelt/);
    await expect(sql`select 1 from annual_submissions where betrieb_id = ${ber} and kind = 'send'`).resolves.toHaveLength(1);
    expect((await abgabe("send", pv)).ok).toBe(true);
    // Prüflauf und Test gehen weiter
    expect((await abgabe("validate", ber)).ok).toBe(true);
  }, 120_000);

  it("sperrt die gemeinsame Abgabe, solange Betriebe eingeschaltet sind, und verlangt den Betrieb; ein unbekannter Betrieb wird abgelehnt", async () => {
    await reset();
    await expect(abgabe("send")).rejects.toThrow(/je Betrieb/);
    await expect(abgabe("validate")).rejects.toThrow(/je Betrieb/);
    await expect(vermerken(undefined, "1234567890123")).rejects.toThrow(/je Betrieb/);
    await expect(abgabe("send", "00000000-0000-4000-8000-000000000001")).rejects.toThrow(/Betrieb nicht gefunden/);
    await expect(sql`select 1 from annual_submissions`).resolves.toHaveLength(0);
  }, 120_000);

  it("ohne eingeschaltete Betriebe bleibt es bei der gemeinsamen Abgabe; eine Betriebsangabe wird abgelehnt", async () => {
    await reset(false);
    await expect(abgabe("send", pv)).rejects.toThrow(/nicht eingeschaltet/);
    expect((await abgabe("send")).ok).toBe(true);
    const [z] = await zeilen();
    expect(z!.betrieb_id).toBeNull();
    expect(tag(z!.request_xml, "E6000017")).toBe("Beratung und Photovoltaik");
  }, 120_000);

  it("ein Altjahr mit gemeinsamer Abgabe bleibt gemeinsam, auch wenn Betriebe eingeschaltet sind; mit Abgaben je Betrieb ist die gemeinsame gesperrt", async () => {
    await reset(false);
    await abgabe("send");
    await sql`update company set mehrere_betriebe = true`;
    await expect(abgabe("send", pv)).rejects.toThrow(/gemeinsam/);
    await expect(vermerken(pv, "1234567890123")).rejects.toThrow(/gemeinsam/);
    const stand = await annual.annualOverview(YEAR, TODAY);
    expect(stand.euer.betriebe).toBeNull();
    expect(stand.euer.sent).not.toBeNull();
    await reset();
    await abgabe("send", ber);
    await sql`update company set mehrere_betriebe = false`;
    await expect(abgabe("send")).rejects.toThrow(/je Betrieb/);
  }, 120_000);

  it("zeigt je Betrieb Stand, Gewinn und Abgabe, dazu Gesamt ohne Abgabe", async () => {
    await reset();
    await abgabe("send", ber);
    const stand = (await annual.annualOverview(YEAR, TODAY)).euer;
    expect(stand.sent).toBeNull();
    expect(stand.submitted).toBeNull();
    expect(stand.betriebe!.map((b) => [b.betrieb.name, b.sent !== null])).toEqual([
      ["Beratung", true],
      ["Photovoltaik", false],
    ]);
    expect(stand.betriebe![0]!.gewinn).toBe((await annual.euerYear(YEAR, ber)).gewinn);
    expect(stand.betriebe!.reduce((s, b) => s + b.gewinn, 0)).toBe(stand.gewinn);
    expect(stand.betriebe!.map((b) => b.ohneZuordnung)).toEqual([0, 0]);
  }, 120_000);

  it("fehlt die Einkunftsart eines Betriebs, verweist der Fehler auf den Betrieb und die Abgabe scheitert", async () => {
    await reset();
    await sql`alter table betriebe disable trigger user`;
    await sql`update betriebe set einkunftsart = null where id = ${pv}`;
    await sql`alter table betriebe enable trigger user`;
    const stand = (await annual.annualOverview(YEAR, TODAY)).euer;
    const fehler = stand.betriebe!.find((b) => b.betrieb.id === pv)!.issues.find((i) => i.tone === "fehler" && /Einkunftsart/.test(i.text));
    expect(fehler).toMatchObject({ link: "/einstellungen", bereich: "konten" });
    await expect(abgabe("send", pv)).rejects.toThrow(/Einkunftsart/);
    expect((await abgabe("send", ber)).ok).toBe(true);
  }, 120_000);

  it("eigene Steuernummer des Betriebs im Vorsatz, die der Firma als Leitsteuernummer, dazu die W-IdNr", async () => {
    await reset();
    await sql`alter table betriebe disable trigger user`;
    await sql`update betriebe set steuernummer = '296/815/08153', bundesland = 'BY', w_idnr = 'DE123456788-00002' where id = ${pv}`;
    await sql`alter table betriebe enable trigger user`;
    await abgabe("send", ber);
    await abgabe("send", pv);
    const [a, b] = await zeilen();
    expect(tag(a!.request_xml, "StNr")).toBe("9198011310010");
    expect(a!.request_xml).not.toContain("E6000026");
    expect(tag(b!.request_xml, "StNr")).toBe("9296081508153");
    expect(tag(b!.request_xml, "E6000026")).toBe("9198011310010");
    expect(tag(b!.request_xml, "E6000404")).toBe("DE123456788-00002");
  }, 120_000);

  it("vermerkt die Abgabe je Betrieb; ein Betrieb nur einmal, beide dürfen dasselbe Transferticket tragen", async () => {
    await reset();
    await vermerken(ber, "1234567890123");
    await expect(vermerken(ber, "1234567890124")).rejects.toThrow(/schon vermerkt/);
    await vermerken(pv, "1234567890123");
    const zeilenVermerk = await sql<{ betrieb_id: string }[]>`select betrieb_id from annual_submissions where kind = 'vermerk' order by created_at`;
    expect(zeilenVermerk.map((z) => z.betrieb_id)).toEqual([ber, pv]);
    // Der Vermerk eines Betriebs sperrt dessen Übermittlung, nicht die des anderen
    await expect(abgabe("send", ber)).rejects.toThrow(/außerhalb von Haben abgegeben/);
  }, 120_000);

  it("vergleicht den Betrag des Vermerks mit dem Gewinn des Betriebs, nicht dem Gesamtgewinn", async () => {
    await reset();
    const gesamt = (await annual.euerYear(YEAR)).gewinn;
    const betrieb = (await annual.euerYear(YEAR, pv)).gewinn;
    await expect(vermerken(pv, "1234567890123", { amount: gesamt })).rejects.toThrow(/weicht.*ab/);
    await vermerken(pv, "1234567890123", { amount: gesamt, abweichungBestaetigt: true });
    const [z] = await sql<{ figures: { berechnet: number; abweichung: number } }[]>`select figures from annual_submissions where kind = 'vermerk'`;
    expect([z!.figures.berechnet, z!.figures.abweichung]).toEqual([betrieb, gesamt - betrieb]);
  }, 120_000);

  it("erklärte Zeilen gehören zum Vermerk des Betriebs", async () => {
    await reset();
    await vermerken(ber, "1234567890123");
    await vermerken(pv, "1234567890124");
    const { speichereErklaerteZeilen } = await import("./zeilenwerte.ts");
    await speichereErklaerteZeilen(actor, "euer", YEAR, [{ field: "gewinn", amount: 100_000 }], pv);
    const je = await sql<{ betrieb_id: string }[]>`select a.betrieb_id from annual_submission_figures f join annual_submissions a on a.id = f.submission_id`;
    expect(je.map((z) => z.betrieb_id)).toEqual([pv]);
    await expect(speichereErklaerteZeilen(actor, "euer", YEAR, [{ field: "gewinn", amount: 1 }])).rejects.toThrow(/je Betrieb|keinen Vermerk/);
  }, 120_000);

  it("der Abgleich mit dem Journal meldet bei einer Übermittlung und einem Vermerk je Betrieb keine Abweichung", async () => {
    await reset();
    await abgabe("send", ber);
    await vermerken(pv, "1234567890123");
    expect(await pruefen.erklaerteAbweichungen([YEAR])).toEqual([]);
  }, 120_000);

  it("die Frist der Anlage EÜR ist erst erledigt, wenn alle Betriebe abgegeben sind", async () => {
    await reset();
    const status = async () => (await fristen.listFristen("2026-08-15")).find((f) => f.id === `euer-${YEAR}`)?.status;
    expect(await status()).toBe("offen");
    await abgabe("send", ber);
    expect(await status()).toBe("offen");
    await vermerken(pv, "1234567890123");
    expect(await status()).toBe("erledigt");
  }, 120_000);

  it("das letzte EÜR-Jahr vor einem Wechsel zur Bilanz ist erst mit allen Betrieben abgeschlossen", async () => {
    await reset();
    expect(await gewinnermittlung.euerVorjahrAbgeschlossen(dbModul.db, YEAR + 1)).toBe(false);
    await abgabe("send", ber);
    expect(await gewinnermittlung.euerVorjahrAbgeschlossen(dbModul.db, YEAR + 1)).toBe(false);
    await abgabe("send", pv);
    expect(await gewinnermittlung.euerVorjahrAbgeschlossen(dbModul.db, YEAR + 1)).toBe(true);
  }, 120_000);

  it("eine IAB-Berichtigung betrifft nur den Betrieb des IAB; der Betrieb eines IAB ändert sich nicht mehr, wenn einer der beiden abgegeben ist", async () => {
    await reset();
    await abgabe("send", ber);
    await abgabe("send", pv);
    await iab.iabErfassen(actor, { jahr: YEAR, art: "neu", betrag: 15_000, kosten: 30_000, gewinn: 30_000, bestandVollstaendig: true, betriebId: pv });
    const stand = (await annual.annualOverview(YEAR, TODAY)).euer;
    expect(stand.betriebe!.map((b) => [b.betrieb.name, b.iabBerichtigung])).toEqual([
      ["Beratung", false],
      ["Photovoltaik", true],
    ]);
    await expect(abgabe("send", ber, true)).rejects.toThrow(/keine IAB-Werte/);
    expect((await abgabe("send", pv, true)).ok).toBe(true);
    // Der IAB des Jahres gehört zu Photovoltaik, dessen Anlage EÜR abgegeben ist: Beratung als neuer Betrieb ginge erst nach beiden nicht mehr
    await expect(iab.iabBetriebAendern(actor, (await sql<{ id: string }[]>`select id from iab_abzuege`)[0]!.id, ber)).rejects.toThrow(/bereits abgegeben/);
  }, 120_000);

  it("die Zahlungen ans Finanzamt bleiben mit der zweiten Abgabe wie mit der ersten eingefroren", async () => {
    await reset();
    await abgabe("send", ber);
    await abgabe("send", pv);
    const rows = await sql<{ figures: Record<string, unknown> }[]>`select figures from annual_submissions where kind = 'send' order by created_at`;
    const [erste, zweite] = rows.map((r) => r.figures.ustZahlungenBetriebe ?? null);
    expect(zweite).toEqual(erste);
  }, 120_000);

  it("Mein ELSTER bekommt die Werte des Betriebs; die ESt kennt bei Betrieben keinen Gewinn zum Kopieren", async () => {
    await reset();
    const pvWerte = await meinElster.meinElsterWerte("euer", YEAR, TODAY, new Date("2026-10-02T10:00:00Z"), pv);
    expect(JSON.stringify(pvWerte)).toContain("Photovoltaik");
    await expect(meinElster.meinElsterWerte("euer", YEAR, TODAY, new Date("2026-10-02T10:00:00Z"))).rejects.toThrow(/je Betrieb/);
    await expect(meinElster.meinElsterWerte("est", YEAR, TODAY)).rejects.toThrow(/je Betrieb in Mein ELSTER/);
    const est = (await annual.annualOverview(YEAR, TODAY)).est!;
    expect(est.betriebe!.map((b) => [b.name, b.einkunftsart, b.gewinn])).toEqual([
      ["Beratung", "selbstaendig", (await annual.euerYear(YEAR, ber)).gewinn],
      ["Photovoltaik", "gewerbe", (await annual.euerYear(YEAR, pv)).gewinn],
    ]);
  }, 120_000);

  // Selbstprüfung 3-5, Befund 1: Die eigene Steuernummer des Betriebs gehört in jedem Jahr in den Vorsatz („Tragen Sie die Steuernummer, unter der der
  // Betrieb geführt wird“, Anleitung zur Anlage EÜR, Allgemeine Angaben). Erst ab 2025 gibt es Leitsteuernummer und W-IdNr; ERiC 45.2.6.0 nimmt eine
  // Anlage EÜR 2023 und 2024 mit einer anderen Steuernummer im Vorsatz und ohne Leitsteuernummer an.
  it("Review 3-5: auch vor 2025 steht die eigene Steuernummer des Betriebs im Vorsatz, nur Leitsteuernummer und W-IdNr fehlen", async () => {
    await reset();
    await sql`alter table betriebe disable trigger user`;
    await sql`update betriebe set steuernummer = '296/815/08153', bundesland = 'BY', w_idnr = 'DE123456788-00002' where id = ${pv}`;
    await sql`alter table betriebe enable trigger user`;
    // Das XML der Abgabe 2024 (ohne Buchungen in 2024 bräche checkAnnual mit „Keine Betriebseinnahmen“ ab, darum direkt)
    const { annualXml } = await import("./erklaerung-xml.ts");
    const { listBetriebe } = await import("../kostenstellen/index.ts");
    const betrieb = (await listBetriebe()).find((b) => b.id === pv)!;
    const checked = { company: await stammdaten.loadCompany(), data: await annual.euerYear(2024, pv), betrieb };
    const { xml } = await annualXml("euer", 2024, checked, true, "12345");
    expect(tag(xml, "StNr")).toBe("9296081508153");
    expect(xml).not.toContain("E6000026");
    expect(xml).not.toContain("E6000404");
  }, 120_000);

  // Selbstprüfung 3-5, Befund 2: Ein Betrieb, der nach den Abgaben aller Betriebe eines Jahres angelegt wird (eine neue Tätigkeit im Folgejahr), macht
  // das schon erledigte Jahr wieder offen: Frist überfällig, Wechsel zur Bilanz gesperrt, und Haben verlangt für ihn eine leere Anlage EÜR.
  it("Review 3-5: ein nach den Abgaben neu angelegter Betrieb öffnet das abgegebene Jahr nicht wieder", async () => {
    await reset();
    const status = async () => (await fristen.listFristen("2026-08-15")).find((f) => f.id === `euer-${YEAR}`)?.status;
    await abgabe("send", ber);
    await abgabe("send", pv);
    expect(await status()).toBe("erledigt");
    expect(await gewinnermittlung.euerVorjahrAbgeschlossen(dbModul.db, YEAR + 1)).toBe(true);
    await sql`insert into betriebe (name, einkunftsart, is_fallback, created_by) values ('Lehrtätigkeit', 'selbstaendig', false, 'test')`;
    expect(await status()).toBe("erledigt");
    expect(await gewinnermittlung.euerVorjahrAbgeschlossen(dbModul.db, YEAR + 1)).toBe(true);
  }, 120_000);

  // Selbstprüfung 3-5, Befund 3: Der Name des Betriebs ist die Art des Betriebs (E6000017), die das Schema E77 auf 25 Zeichen begrenzt
  // (String_MinL1_MaxL25; ERiC: „darf maximal 25 Zeichen enthalten“); Namen dürfen 80 Zeichen haben. Die Übersicht muss das vor dem Senden
  // und vor „Für ELSTER kopieren“ als Fehler am Betrieb zeigen.
  it("Review 3-5: ein Betriebsname über 25 Zeichen ist ein Fehler am Betrieb, bevor ERiC ihn ablehnt", async () => {
    await reset();
    await sql`alter table betriebe disable trigger user`;
    await sql`update betriebe set name = 'Photovoltaikanlage Dach Nord' where id = ${pv}`;
    await sql`alter table betriebe enable trigger user`;
    const stand = (await annual.annualOverview(YEAR, TODAY)).euer;
    const fehler = stand.betriebe!.find((b) => b.betrieb.id === pv)!.issues.filter((i) => i.tone === "fehler");
    expect(fehler.map((i) => i.text).join(" ")).toMatch(/28 von 25 Zeichen/);
    // Design-Prüfung 3-5: Der Link führt zum Betrieb; die Einkommensteuer zählt die Länge des Namens nicht
    expect(fehler[0]).toMatchObject({ link: "/einstellungen", bereich: "konten", betrieb: pv });
    const est = (await annual.annualOverview(YEAR, TODAY)).est!;
    expect(est.issues.filter((i) => i.betrieb === pv)).toEqual([]);
    await sql`alter table betriebe disable trigger user`;
    await sql`update betriebe set einkunftsart = null where id = ${pv}`;
    await sql`alter table betriebe enable trigger user`;
    expect((await annual.annualOverview(YEAR, TODAY)).est!.issues.filter((i) => i.betrieb === pv).map((i) => i.text)).toEqual([
      expect.stringMatching(/Einkunftsart/),
    ]);
  }, 120_000);

  // Selbstprüfung 3-5, Befund 2: Was für ein Jahr zählt (betriebeDesJahres): der Rückfall-Betrieb, wer schon abgegeben hat und wer Werte der EÜR hat
  // (hier ein geprüfter IAB des Jahres); ein Betrieb ohne Werte nicht
  it("ein später angelegter Betrieb bekommt für das Jahr keine Abgabe, solange er dort keine Werte hat; ein IAB des Jahres zählt", async () => {
    await reset();
    const { euerAbgabeModus, abgabeBetrieb } = await import("./euer-abgabe-betrieb.ts");
    expect(await euerAbgabeModus(YEAR)).toEqual({ gemeinsam: false, jeBetrieb: true });
    const [neu] = await sql<
      { id: string }[]
    >`insert into betriebe (name, einkunftsart, is_fallback, created_by) values ('Lehrtätigkeit', 'selbstaendig', false, 'test') returning id`;
    const namen = async () => (await annual.annualOverview(YEAR, TODAY)).euer.betriebe!.map((b) => b.betrieb.name);
    expect(await namen()).toEqual(["Beratung", "Photovoltaik"]);
    await expect(abgabeBetrieb("euer", YEAR, neu!.id)).rejects.toThrow(/keine Anlage EÜR/);
    await sql`insert into iab_abzuege (jahr, betrag, art, bestand_vollstaendig, geprueft, betrieb_id) values (${YEAR}, 100000, 'neu', true, true, ${neu!.id})`;
    expect(await namen()).toEqual(["Beratung", "Photovoltaik", "Lehrtätigkeit"]);
    await expect(abgabeBetrieb("euer", YEAR, neu!.id)).resolves.toMatchObject({ name: "Lehrtätigkeit" });
  }, 120_000);

  // Selbstprüfung 3-5, Befund 5: Ein je Betrieb abgegebenes Jahr, dessen Betriebe danach ausgeschaltet wurden, zeigt keine offene gemeinsame Abgabe
  it("ein je Betrieb abgegebenes Jahr bei ausgeschalteten Betrieben meldet einen Fehler an der Karte", async () => {
    await reset();
    await abgabe("send", ber);
    await sql`update company set mehrere_betriebe = false`;
    const stand = (await annual.annualOverview(YEAR, TODAY)).euer;
    expect(stand.betriebe).toBeNull();
    const fehler = stand.issues.filter((i) => i.tone === "fehler");
    // Abgegeben ist nur ein Betrieb: Der Text sagt nicht, die Anlage sei je Betrieb abgegeben, und der Link führt zu den Betrieben
    expect(fehler).toContainEqual(
      expect.objectContaining({ text: expect.stringMatching(/mindestens einen .* schon abgegeben/), link: "/einstellungen", bereich: "konten" }),
    );
    // Der Verlauf nennt den Betrieb auch jetzt, mit ausgeschalteten Betrieben
    const verlauf = (await annual.annualOverview(YEAR, TODAY)).history.find((h) => h.form === "euer");
    expect(verlauf).toMatchObject({ betriebId: ber, betriebName: "Beratung" });
  }, 120_000);

  // Selbstprüfung 3-5, Befund 4: Das Protokoll einer Anlage EÜR je Betrieb trägt den Namen des Betriebs im Dateinamen
  it("der Dateiname des Protokolls nennt den Betrieb, dateisicher", async () => {
    await reset();
    await sql`insert into annual_submissions (form, year, betrieb_id, kind, ok, code, message, figures, request_xml, response_xml, server_response_xml, protocol_pdf)
      values ('euer', ${YEAR}, ${pv}, 'send', true, 0, '', '{}', '<x/>', '<y/>', '<z/>', 'pdf')`;
    const protokoll = await abgaben.loadAnnualProtocol((await sql`select id from annual_submissions`)[0]!.id as string);
    expect(protokoll?.filename).toBe(`EUER-${YEAR}-Photovoltaik-Protokoll.pdf`);
  }, 120_000);

  // tdd-review 3-5: Ein Betrieb ohne Werte im Jahr (Tätigkeit beendet oder erst im Folgejahr begonnen) zählt nicht für das Jahr; sonst sperrte
  // seine Anlage EÜR euerIssues („Keine Betriebseinnahmen und -ausgaben im Jahr“), Frist, „Alle abgegeben“ und der Wechsel zur Bilanz blieben offen.
  it("tdd-review 3-5: jeder Betrieb, den Haben für das Jahr erwartet, lässt sich abgeben; danach ist die Frist erledigt", async () => {
    await reset();
    await sql`insert into betriebe (name, einkunftsart, is_fallback, created_by, created_at)
      values ('Lehrtätigkeit', 'selbstaendig', false, 'test', '2024-03-01T10:00:00Z')`;
    for (const b of (await annual.annualOverview(YEAR, TODAY)).euer.betriebe!) {
      expect(
        b.issues.filter((i) => i.tone === "fehler").map((i) => i.text),
        b.betrieb.name,
      ).toEqual([]);
      expect((await abgabe("send", b.betrieb.id)).ok, b.betrieb.name).toBe(true);
    }
    expect((await fristen.listFristen("2026-08-15")).find((f) => f.id === `euer-${YEAR}`)?.status).toBe("erledigt");
    expect(await gewinnermittlung.euerVorjahrAbgeschlossen(dbModul.db, YEAR + 1)).toBe(true);
  }, 120_000);

  // tdd-review 3-5: dateiteil zerlegt Akzente mit NFKD, ersetzt das abgetrennte Zeichen dann aber durch einen Bindestrich („Cre-me“)
  it("tdd-review 3-5: der Dateiname des Protokolls schreibt Akzente im Namen des Betriebs ohne Bindestrich mitten im Wort", async () => {
    await reset();
    await sql`alter table betriebe disable trigger user`;
    await sql`update betriebe set name = 'Café Crème' where id = ${pv}`;
    await sql`alter table betriebe enable trigger user`;
    await sql`insert into annual_submissions (form, year, betrieb_id, kind, ok, code, message, figures, request_xml, response_xml, server_response_xml, protocol_pdf)
      values ('euer', ${YEAR}, ${pv}, 'send', true, 0, '', '{}', '<x/>', '<y/>', '<z/>', 'pdf')`;
    const protokoll = await abgaben.loadAnnualProtocol((await sql`select id from annual_submissions`)[0]!.id as string);
    expect(protokoll?.filename).toBe(`EUER-${YEAR}-Cafe-Creme-Protokoll.pdf`);
  }, 120_000);

  // tdd-review 3-5 (Gegenprobe): Den Betrieb eines IAB ändern sperrt die Abgabe des alten oder des neuen Betriebs (euerAbgegeben mit beiden).
  // Der vorhandene Test gibt beide ab und bleibt grün, wenn nur einer der beiden geprüft wird.
  it("tdd-review 3-5: den Betrieb eines IAB ändern sperrt schon die Abgabe nur des alten oder nur des neuen Betriebs, sonst geht es", async () => {
    const iabInPv = async () => {
      await iab.iabErfassen(actor, { jahr: YEAR, art: "neu", betrag: 15_000, kosten: 30_000, gewinn: 30_000, bestandVollstaendig: true, betriebId: pv });
      return (await sql<{ id: string }[]>`select id from iab_abzuege`)[0]!.id;
    };
    // Nur der neue Betrieb (Beratung) ist abgegeben
    await reset();
    await abgabe("send", ber);
    await expect(iab.iabBetriebAendern(actor, await iabInPv(), ber)).rejects.toThrow(/bereits abgegeben/);
    // Nur der alte Betrieb (Photovoltaik) ist abgegeben
    await reset();
    await abgabe("send", pv);
    await expect(iab.iabBetriebAendern(actor, await iabInPv(), ber)).rejects.toThrow(/bereits abgegeben/);
    // Keiner der beiden abgegeben: Der Betrieb wechselt
    await reset();
    const id = await iabInPv();
    await iab.iabBetriebAendern(actor, id, ber);
    expect((await sql<{ betrieb_id: string }[]>`select betrieb_id from iab_abzuege where id = ${id}`)[0]!.betrieb_id).toBe(ber);
  }, 180_000);
  /*
   * sicherheit-pruefen 3-5: Der eindeutige Index trennt null vom Betrieb. Läuft die Übermittlung eines Betriebs noch (ERiC braucht Sekunden),
   * wenn die Betriebe ausgeschaltet werden, sieht die gemeinsame Abgabe desselben Jahres keine Abgabe je Betrieb. Darum nehmen beide dieselbe
   * Sperre je Formular und Jahr (SPERRE.jahreserklaerung); sonst bekäme das Finanzamt für ein Jahr eine gemeinsame Anlage EÜR und eine je Betrieb.
   */
  async function waehrendBetriebSendet(gegenzug: () => Promise<unknown>) {
    await reset();
    const { setBetriebe } = await import("../kostenstellen/index.ts");
    const { FakeElsterClient } = await import("@haben/elster");
    const fake = new FakeElsterClient();
    let weiter!: () => void;
    const tor = new Promise<void>((resolve) => (weiter = resolve));
    let imSenden!: () => void;
    const sendet = new Promise<void>((resolve) => (imSenden = resolve));
    const langsam = {
      validate: (xml: string) => fake.validate(xml),
      fetchPostfach: fake.fetchPostfach.bind(fake),
      send: async (...args: Parameters<typeof fake.send>) => {
        imSenden();
        await tor;
        return fake.send(...args);
      },
    };
    const betrieb = annual.submitAnnual(actor, "euer", YEAR, langsam, { kind: "send", pin: "1234", herstellerId: "12345", today: TODAY, betriebId: ber });
    await sendet;
    // Derselbe Inhaber schaltet die Betriebe aus und gibt gemeinsam ab, solange ERiC für den Betrieb noch arbeitet
    await setBetriebe(actor, false);
    const zweite = gegenzug();
    // Wartet die zweite Abgabe auf eine Sperre, geht es nach einer Sekunde weiter
    await Promise.race([zweite.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 1_000))]);
    weiter();
    await Promise.allSettled([betrieb, zweite]);
    return sql<{ betrieb_id: string | null; kind: string }[]>`select betrieb_id, kind from annual_submissions
      where form = 'euer' and year = ${YEAR} and ok and kind in ('send', 'vermerk') order by created_at`;
  }

  it("sicherheit-pruefen 3-5: während ein Betrieb übermittelt, geht keine gemeinsame Anlage EÜR desselben Jahres raus", async () => {
    const abgaben = await waehrendBetriebSendet(() => abgabe("send"));
    expect(abgaben.map((a) => [a.betrieb_id === ber ? "Beratung" : a.betrieb_id, a.kind])).toEqual([["Beratung", "send"]]);
  }, 120_000);

  it("sicherheit-pruefen 3-5: während ein Betrieb übermittelt, lässt sich keine gemeinsame Anlage EÜR desselben Jahres vermerken", async () => {
    const abgaben = await waehrendBetriebSendet(() => vermerken(undefined, "1234567890123"));
    expect(abgaben.map((a) => [a.betrieb_id === ber ? "Beratung" : a.betrieb_id, a.kind])).toEqual([["Beratung", "send"]]);
  }, 120_000);

  // sicherheit-pruefen 3-5 (Gegenprobe, verworfen): Name des Betriebs als Art des Betriebs im ELSTER-XML und im Dateinamen des Protokolls
  it("sicherheit-pruefen 3-5: Markup im Namen des Betriebs bleibt Text im XML, Pfad und Zeilenumbruch fallen aus dem Dateinamen", async () => {
    await reset();
    const { updateBetrieb } = await import("../kostenstellen/index.ts");
    const boese = `PV</E6000017><x>&"'`;
    await updateBetrieb(actor, pv, { name: boese, einkunftsart: "gewerbe" });
    expect((await abgabe("send", pv)).ok).toBe(true);
    const [z] = await zeilen();
    expect(z!.request_xml).not.toContain("<x>");
    expect(z!.request_xml).toContain("<E6000017>PV&lt;/E6000017&gt;&lt;x&gt;&amp;&quot;&apos;</E6000017>");
    await updateBetrieb(actor, pv, { name: `../..\\a"\r\nSet-Cookie: b`, einkunftsart: "gewerbe" });
    await sql`insert into annual_submissions (form, year, betrieb_id, kind, ok, code, message, figures, request_xml, response_xml, server_response_xml, protocol_pdf)
      values ('euer', ${YEAR - 1}, ${pv}, 'send', true, 0, '', '{}', '<x/>', '<y/>', '<z/>', 'pdf')`;
    const id = (await sql<{ id: string }[]>`select id from annual_submissions where year = ${YEAR - 1}`)[0]!.id;
    expect((await abgaben.loadAnnualProtocol(id))?.filename).toBe(`EUER-${YEAR - 1}-a-Set-Cookie-b-Protokoll.pdf`);
  }, 120_000);

  // Runde 2 (3-5): Eine beendete Tätigkeit (Laptop 2023 gekauft, 2024 verkauft) hat in den Folgejahren keine Werte und zählt dort nicht; die
  // Frist bleibt nicht an ihr hängen (tdd-review 3-5, Finding 1).
  it("Runde 2 3-5: eine vor dem Jahr abgegangene Anlage hält einen beendeten Betrieb nicht im Jahr; die Frist wird erledigt", async () => {
    await reset();
    const [lehre] = await sql<{ id: string }[]>`insert into betriebe (name, einkunftsart, is_fallback, created_by, created_at)
      values ('Lehrtätigkeit', 'selbstaendig', false, 'test', '2023-01-10T10:00:00Z') returning id`;
    const [k] = await sql<{ id: string }[]>`insert into cost_centers (dimension, code, name, betrieb_id, created_by)
      values ('kost1', 'KLE', 'KLE', ${lehre!.id}, 'test') returning id`;
    await sql`insert into assets (name, kind, method, account, acquisition_date, cost, useful_life_months, disposal_date, kost1_id)
      values ('Laptop Lehre', 'edv', 'linear', '0650', '2023-02-01', 150000, 36, '2024-06-30', ${k!.id})`;
    for (const b of (await annual.annualOverview(YEAR, TODAY)).euer.betriebe!) {
      expect(
        b.issues.filter((i) => i.tone === "fehler").map((i) => i.text),
        b.betrieb.name,
      ).toEqual([]);
      expect((await abgabe("send", b.betrieb.id)).ok, b.betrieb.name).toBe(true);
    }
    expect((await fristen.listFristen("2026-08-15")).find((f) => f.id === `euer-${YEAR}`)?.status).toBe("erledigt");
    expect(await gewinnermittlung.euerVorjahrAbgeschlossen(dbModul.db, YEAR + 1)).toBe(true);
  }, 180_000);

  // Runde 2 (3-5, Gegenprobe): betriebeDesJahres zählt einen Betrieb mit Abgabe für das Jahr auch ohne Werte (etwa nachdem seine Buchungen
  // einem anderen Betrieb zugeordnet wurden). Ohne diese Regel verschwände er samt Abgabe aus der Auswahl; kein Test hielt sie fest.
  it("Runde 2 3-5: ein Betrieb mit Abgabe bleibt in der Übersicht des Jahres, auch ohne Werte", async () => {
    await reset();
    const [lehre] = await sql<{ id: string }[]>`insert into betriebe (name, einkunftsart, is_fallback, created_by, created_at)
      values ('Lehrtätigkeit', 'selbstaendig', false, 'test', '2024-03-01T10:00:00Z') returning id`;
    await sql`insert into annual_submissions (form, year, betrieb_id, kind, ok, code, message, figures, request_xml, response_xml, server_response_xml, transfer_ticket)
      values ('euer', ${YEAR}, ${lehre!.id}, 'vermerk', true, 0, '', '{}', '', '', '', 'et1234567890')`;
    const lehrtaetigkeit = (await annual.annualOverview(YEAR, TODAY)).euer.betriebe!.find((b) => b.betrieb.id === lehre!.id);
    expect(lehrtaetigkeit, "Lehrtätigkeit in der Auswahl").toBeDefined();
    expect(lehrtaetigkeit!.submitted).not.toBeNull();
  }, 120_000);

  // Runde 2 (3-5): Seit tdd-review 3-5, Finding 1 zählt das Anlagedatum nicht mehr. Die Meldung von abgabeBetrieb begründet aber weiter mit
  // „erst später angelegt“, auch für einen Betrieb, der lange vor dem Jahr angelegt ist und nur im Jahr keine Werte hat.
  it("Runde 2 3-5: ein vor dem Jahr angelegter Betrieb ohne Werte bekommt keine Begründung „erst später angelegt“", async () => {
    await reset();
    const [lehre] = await sql<{ id: string }[]>`insert into betriebe (name, einkunftsart, is_fallback, created_by, created_at)
      values ('Lehrtätigkeit', 'selbstaendig', false, 'test', '2024-03-01T10:00:00Z') returning id`;
    const { abgabeBetrieb } = await import("./euer-abgabe-betrieb.ts");
    const meldung = await abgabeBetrieb("euer", YEAR, lehre!.id).then(
      () => null,
      (error: Error) => error.message,
    );
    expect(meldung).toMatch(/keine Anlage EÜR/);
    expect(meldung).not.toMatch(/später angelegt/);
  }, 120_000);

  // Ohne Betriebe geht die Art des Betriebs aus den Firmendaten in die Anlage EÜR (E6000017): bis 100 Zeichen in den Firmendaten, 25 im Schema (#3715)
  const ZU_LANG = /Art des Betriebs .*zu lang/;
  const zuLang = (issues: { text: string }[]) => issues.filter((i) => ZU_LANG.test(i.text));
  const nurPruefen = async (year: number) => {
    const client = new EricGeprueftClient();
    const validate = vi.spyOn(client, "validate");
    const ergebnis = await annual.submitAnnual(actor, "euer", year, client, { kind: "validate", today: TODAY, herstellerId: "00000" }).then(
      (result) => (result.ok ? "ok" : result.message),
      (error: Error) => error.message,
    );
    return { ergebnis, aufrufe: validate.mock.calls.length };
  };

  it("ohne Betriebe sperren 26 Zeichen Art des Betriebs die Anlage EÜR, mit Link ins Feld der Firmendaten (#3715)", async () => {
    await reset(false);
    await sql`update company set taetigkeit = ${"x".repeat(26)}`;
    const { euer, ust } = await annual.annualOverview(YEAR, TODAY);
    expect(zuLang(euer.issues)).toEqual([
      {
        tone: "fehler",
        text: "Die Art des Betriebs in den Firmendaten ist für die Anlage EÜR zu lang (26 von 25 Zeichen); kürze sie.",
        link: "/einstellungen",
        bereich: "firma",
        feld: "taetigkeit",
      },
    ]);
    expect(zuLang(ust.issues)).toEqual([]);
    // Prüfen, Senden und „Für ELSTER kopieren“ brechen vor ERiC ab
    expect(await nurPruefen(YEAR)).toEqual({ ergebnis: expect.stringMatching(ZU_LANG), aufrufe: 0 });
    await expect(meinElster.meinElsterWerte("euer", YEAR, TODAY)).rejects.toThrow(ZU_LANG);
  }, 120_000);

  it("genau 25 Zeichen Art des Betriebs gehen in die Anlage EÜR, Leerzeichen am Rand zählen nicht (#3715)", async () => {
    await reset(false);
    const genau = "Beratung für Übersetzer A";
    expect([...genau]).toHaveLength(25);
    await sql`update company set taetigkeit = ${` ${genau} `}`;
    expect((await annual.annualOverview(YEAR, TODAY)).euer.issues.filter((i) => i.tone === "fehler")).toEqual([]);
    expect(await nurPruefen(YEAR)).toEqual({ ergebnis: "ok", aufrufe: 1 });
    const [zeile] = await sql<{ request_xml: string }[]>`select request_xml from annual_submissions where form = 'euer'`;
    expect(tag(zeile!.request_xml, "E6000017")).toBe(genau);
  }, 120_000);

  // ELSTER bekommt den Text nach zeichenErsetzen: „…“ wird zu drei Zeichen, ein zerlegter Umlaut (macOS) zu einem
  it("zählt die Art des Betriebs so, wie sie an ELSTER geht, in den Firmendaten und am Betrieb (#3715)", async () => {
    const laenger = "Handel und Beratung usw.…";
    const kuerzer = "Beratung für Übersetzer A".normalize("NFD");
    expect([[...laenger].length, [...kuerzer].length]).toEqual([25, 27]);

    await reset(false);
    await sql`update company set taetigkeit = ${laenger}`;
    expect(zuLang((await annual.annualOverview(YEAR, TODAY)).euer.issues).map((i) => i.text)).toEqual([expect.stringContaining("(27 von 25 Zeichen)")]);
    expect(await nurPruefen(YEAR)).toEqual({ ergebnis: expect.stringMatching(ZU_LANG), aufrufe: 0 });
    await sql`update company set taetigkeit = ${kuerzer}`;
    expect(zuLang((await annual.annualOverview(YEAR, TODAY)).euer.issues)).toEqual([]);
    expect(await nurPruefen(YEAR)).toEqual({ ergebnis: "ok", aufrufe: 1 });

    await reset();
    await sql`update betriebe set name = ${laenger} where id = ${ber}`;
    await expect(abgabe("validate", ber)).rejects.toThrow(/zu lang \(27 von 25 Zeichen\)/);
    await sql`update betriebe set name = ${kuerzer} where id = ${ber}`;
    expect((await abgabe("validate", ber)).ok).toBe(true);
    const [zeile] = await sql<{ request_xml: string }[]>`select request_xml from annual_submissions where form = 'euer'`;
    expect(tag(zeile!.request_xml, "E6000017")).toBe("Beratung für Übersetzer A");
  }, 120_000);

  it("auch annualXml selbst weist einen Betriebsnamen zurück, der durch „…“ auf 27 Zeichen wächst (#3715)", async () => {
    await reset();
    await sql`update betriebe set name = 'Handel und Beratung usw.…' where id = ${ber}`;
    const { annualXml } = await import("./erklaerung-xml.ts");
    const { listBetriebe } = await import("../kostenstellen/index.ts");
    const betrieb = (await listBetriebe()).find((b) => b.id === ber)!;
    const checked = { company: await stammdaten.loadCompany(), data: await annual.euerYear(YEAR, ber), betrieb };
    await expect(annualXml("euer", YEAR, checked, true, "00000")).rejects.toThrow(/mehr als 25 Zeichen/);
  }, 120_000);

  it("ohne Anlage EÜR aus den Firmendaten gibt es keinen Hinweis zur Länge: mit Betrieben, im Bilanzjahr, bei GmbH und UG (#3715)", async () => {
    await reset();
    await sql`update company set taetigkeit = ${"x".repeat(26)}`;
    const hinweise = async () => {
      const { euer, ust } = await annual.annualOverview(YEAR, TODAY);
      return zuLang([...euer.issues, ...(euer.betriebe?.flatMap((b) => b.issues) ?? []), ...ust.issues]);
    };
    expect(await hinweise()).toEqual([]);
    // Rechtsform und Bilanzwechsel sperren Trigger, sobald gebucht ist; hier zählt nur, was die Übersicht daraus macht
    const firma = (rechtsform: string, bilanzAbJahr: number | null) =>
      sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await tx`update company set mehrere_betriebe = false, rechtsform = ${rechtsform}, bilanz_ab_jahr = ${bilanzAbJahr},
          bilanz_einstieg = ${bilanzAbJahr && "direkt"}`;
      });
    await firma("einzelunternehmen", YEAR);
    expect(await hinweise()).toEqual([]);
    for (const rechtsform of ["gmbh", "ug"]) {
      await firma(rechtsform, null);
      expect(await hinweise(), rechtsform).toEqual([]);
    }
    // Gegenprobe: dieselbe Firma mit Anlage EÜR bekommt ihn, auch als GbR
    for (const rechtsform of ["einzelunternehmen", "gbr"]) {
      await firma(rechtsform, null);
      expect(await hinweise(), rechtsform).toHaveLength(1);
    }
  }, 120_000);

  it("eine zu lange Art des Betriebs in den Firmendaten sperrt weder die Umsatzsteuererklärung noch die Anlage EÜR je Betrieb (#3715)", async () => {
    await reset();
    await sql`update company set taetigkeit = ${"x".repeat(26)}`;
    const ust = await annual.submitAnnual(actor, "ust", YEAR, new EricGeprueftClient(), { kind: "validate", today: TODAY, herstellerId: "00000" });
    expect(ust.ok).toBe(true);
    expect((await abgabe("validate", ber)).ok).toBe(true);
  }, 120_000);

  it("ein je Betrieb abgegebenes Jahr bekommt nach dem Ausschalten der Betriebe keinen Hinweis zur Länge (#3715)", async () => {
    await reset();
    await abgabe("send", ber);
    await sql`update company set mehrere_betriebe = false, taetigkeit = ${"x".repeat(26)}`;
    const { euer } = await annual.annualOverview(YEAR, TODAY);
    expect(euer.betriebe).toBeNull();
    expect(zuLang(euer.issues)).toEqual([]);
  }, 120_000);

  it("ein gemeinsam abgegebenes Jahr nimmt auch mit Betrieben die Art des Betriebs aus den Firmendaten und meldet ihre Länge (#3715)", async () => {
    await reset(false);
    await vermerken(undefined, "1234567890123");
    await sql`update company set taetigkeit = ${"x".repeat(26)}, mehrere_betriebe = true`;
    expect(zuLang((await annual.annualOverview(YEAR, TODAY)).euer.issues)).toHaveLength(1);
  }, 120_000);

  /*
   * Maintainer-Befund (3-5): Was Haben einem Betrieb ohne eigene KOST1-Zeile im Jahr zurechnet, gehört in die Betriebe des Jahres. Maßstab ist
   * dieselbe Rechnung wie in euerIssues (euerJeBetrieb: Einnahmen oder Ausgaben ≠ 0, IAB), nicht eine Näherung über Buchungszeilen.
   * Fixture: Beratung 190 € USt, Photovoltaik 57 € USt (95 € auf die Einnahmen, 38 € Vorsteuer) im Jahr 2025.
   */
  const betriebeDesJahres = async (jahr: number) => (await annual.annualOverview(jahr, TODAY)).euer.betriebe?.map((b) => b.betrieb.name) ?? [];

  it("Befund firsttris 1: die Abschlusszahlung der Umsatzsteuer 2025 im Februar 2026 hält Photovoltaik im Jahr 2026, auch ohne eigene Buchung", async () => {
    await reset();
    const { euerJeBetrieb } = await import("../auswertungen/index.ts");
    const { abgabeBetrieb } = await import("./euer-abgabe-betrieb.ts");
    await bank.allocate(actor, {
      kind: "steuer",
      transactionId: await umsatz("2026-02-20", -24_700),
      amount: -24_700,
      steuer: { art: "ust", jahr: 2025, posten: "steuer" },
    } as never);
    const je = (await euerJeBetrieb(2026))!.je;
    expect(je.get(pv)!.euer.gewinn).toBe(-5_700);
    expect(je.get(ber)!.euer.gewinn).toBe(-19_000);
    expect(await betriebeDesJahres(2026)).toEqual(["Beratung", "Photovoltaik"]);
    await expect(abgabeBetrieb("euer", 2026, pv)).resolves.toMatchObject({ name: "Photovoltaik" });
  }, 120_000);

  it("Befund firsttris 2: die Gewerbesteuer 2025 des einzigen Gewerbebetriebs im Jahr 2026: die Übersicht bietet nur Betriebe an, deren Anlage nicht an „Keine Betriebseinnahmen“ scheitert", async () => {
    await reset();
    await bank.allocate(actor, {
      kind: "steuer",
      transactionId: await umsatz("2026-03-10", -30_000),
      amount: -30_000,
      steuer: { art: "gewst", jahr: 2025, posten: "steuer" },
    } as never);
    const { euerJeBetrieb } = await import("../auswertungen/index.ts");
    expect((await euerJeBetrieb(2026))!.je.get(pv)!.euer.gewerbesteuerNichtAbziehbar).toBe(30_000);
    // Beratung (Rückfall-Betrieb) steht immer in der Übersicht; die Gewerbesteuer ist keine Betriebsausgabe und gibt der Anlage keine Werte
    const stand = (await annual.annualOverview(2026, TODAY)).euer.betriebe!;
    for (const b of stand.filter((x) => x.betrieb.id !== ber)) {
      expect(
        b.issues.some((i) => i.tone === "fehler" && /Keine Betriebseinnahmen/.test(i.text)),
        b.betrieb.name,
      ).toBe(false);
    }
  }, 120_000);

  it("Befund firsttris 3 (Gegenprobe): ein Betrieb mit voll abgeschriebener Anlage ohne Abgang und ohne Buchungen im Jahr gehört nicht zu den Betrieben des Jahres", async () => {
    await reset();
    const [lehre] = await sql<{ id: string }[]>`insert into betriebe (name, einkunftsart, is_fallback, created_by, created_at)
      values ('Lehrtätigkeit', 'selbstaendig', false, 'test', '2021-01-10T10:00:00Z') returning id`;
    const [k] = await sql<{ id: string }[]>`insert into cost_centers (dimension, code, name, betrieb_id, created_by)
      values ('kost1', 'KLE', 'KLE', ${lehre!.id}, 'test') returning id`;
    await sql`insert into assets (name, kind, method, account, acquisition_date, cost, useful_life_months, kost1_id)
      values ('Laptop Lehre', 'edv', 'linear', '0650', '2021-02-01', 150000, 36, ${k!.id})`;
    expect(await betriebeDesJahres(YEAR)).toEqual(["Beratung", "Photovoltaik"]);
  }, 120_000);

  it("Befund firsttris 4 (Gegenprobe): eine KOST1 nur auf einem Konto ohne Zeile der EÜR macht keinen Betrieb für das Jahr", async () => {
    await reset();
    const [lehre] = await sql<{ id: string }[]>`insert into betriebe (name, einkunftsart, is_fallback, created_by, created_at)
      values ('Lehrtätigkeit', 'selbstaendig', false, 'test', '2021-01-10T10:00:00Z') returning id`;
    await sql`insert into cost_centers (dimension, code, name, betrieb_id, created_by) values ('kost1', 'KLE', 'KLE', ${lehre!.id}, 'test')`;
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${actor}, true)`;
      const [e] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values ('2025-07-01', 'Umbuchung ohne EÜR-Zeile', 'manual', gen_random_uuid(), 'SKR03') returning id`;
      await tx`insert into journal_lines (entry_id, account, debit, credit, kost1) values (${e!.id}, '1400', 1000, 0, 'KLE'), (${e!.id}, '1200', 0, 1000, null)`;
      await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
    });
    expect(await betriebeDesJahres(YEAR)).toEqual(["Beratung", "Photovoltaik"]);
  }, 120_000);

  // Review Runde 3 (Frage 1): Der Befund firsttris 1 gilt auch für Frist und Wechsel zur Bilanz. Hat nur Beratung 2026 abgegeben, ist 2026 nicht
  // erledigt, solange Photovoltaik mit der USt-Abschlusszahlung 2025 Werte hat.
  it("Review Runde 3: die Abschlusszahlung der Umsatzsteuer 2025 im Jahr 2026 hält auch Frist und Wechsel zur Bilanz für Photovoltaik offen", async () => {
    await reset();
    const { euerAbgegebeneJahre } = await import("../auswertungen/index.ts");
    await bank.allocate(actor, {
      kind: "steuer",
      transactionId: await umsatz("2026-02-20", -24_700),
      amount: -24_700,
      steuer: { art: "ust", jahr: 2025, posten: "steuer" },
    } as never);
    await sql`insert into annual_submissions (form, year, betrieb_id, kind, ok, code, message, figures, request_xml, response_xml, server_response_xml, transfer_ticket)
      values ('euer', 2026, ${ber}, 'vermerk', true, 0, '', '{}', '', '', '', 'et1234567890')`;
    expect(await euerAbgegebeneJahre()).not.toContain(2026);
    expect(await gewinnermittlung.euerVorjahrAbgeschlossen(dbModul.db, 2027)).toBe(false);
  }, 120_000);

  /*
   * Review Runde 3, Befund 1: Ein IAB wird oft vor der Tätigkeit gebildet (Laptop und Beamer für eine Lehrtätigkeit ab dem Folgejahr). Ohne Gewinn
   * erfasst bleibt er ein Entwurf (geprueft = false) und gibt der Anlage EÜR noch keinen Wert. Vor e1c4d04e3 zählte der Betrieb über den IAB für das
   * Jahr; seine Karte meldete „Beim Investitionsabzugsbetrag fehlen Angaben zur Prüfung“ und die Frist wartete. Jetzt fällt er aus der Liste, die
   * Frist ist mit den übrigen Betrieben erledigt, und der Abzug geht in keine Abgabe ein.
   */
  it("Review Runde 3: ein Betrieb, dessen einziger Wert ein ungeprüfter IAB des Jahres ist, bleibt im Jahr mit dem Fehler zur Prüfung", async () => {
    await reset();
    const [lehre] = await sql<{ id: string }[]>`insert into betriebe (name, einkunftsart, is_fallback, created_by, created_at)
      values ('Lehrtätigkeit', 'selbstaendig', false, 'test', '2025-09-01T10:00:00Z') returning id`;
    await sql`insert into iab_abzuege (jahr, betrag, art, kosten, bestand_vollstaendig, geprueft, betrieb_id)
      values (${YEAR}, 150000, 'neu', 300000, false, false, ${lehre!.id})`;
    const lehrtaetigkeit = (await annual.annualOverview(YEAR, TODAY)).euer.betriebe!.find((b) => b.betrieb.id === lehre!.id);
    expect(lehrtaetigkeit, "Lehrtätigkeit in der Liste").toBeDefined();
    expect(lehrtaetigkeit!.issues.map((i) => i.text)).toContain("Beim Investitionsabzugsbetrag fehlen Angaben zur Prüfung.");
    expect((await abgabe("send", ber)).ok).toBe(true);
    expect((await abgabe("send", pv)).ok).toBe(true);
    expect((await fristen.listFristen("2026-08-15")).find((f) => f.id === `euer-${YEAR}`)?.status).toBe("offen");
  }, 120_000);

  /*
   * Review Runde 3, Befund 2: Nach einer Abgabe je Betrieb ausgeschaltete Betriebe meldet die Karte als Fehler („Schalte mehrere Betriebe wieder
   * ein, um die übrigen abzugeben“). Ohne eingeschaltete Betriebe rechnet euerJeBetrieb nichts, betriebeDesJahres kennt dann nur Abgaben und
   * Rückfall-Betrieb: Frist und Wechsel zur Bilanz gelten als erledigt, obwohl Photovoltaik mit Werten fehlt. Vor e1c4d04e3 blieben sie offen.
   */
  it("Review Runde 3: nach Abgabe nur eines Betriebs und ausgeschalteten Betrieben bleiben Frist und Wechsel zur Bilanz offen", async () => {
    await reset();
    expect((await abgabe("send", ber)).ok).toBe(true);
    await sql`update company set mehrere_betriebe = false`;
    expect((await fristen.listFristen("2026-08-15")).find((f) => f.id === `euer-${YEAR}`)?.status).toBe("offen");
    expect(await gewinnermittlung.euerVorjahrAbgeschlossen(dbModul.db, YEAR + 1)).toBe(false);
  }, 120_000);
  /*
   * Review Runde 3b, Befund 1 (Frage 1): 2025 ist je Betrieb vollständig abgegeben: Beratung und Photovoltaik haben Werte und sind übermittelt, die
   * Lehrtätigkeit (erst 2026 begonnen) hat 2025 keine Werte und braucht keine Abgabe (abgabeBetrieb lehnt sie ab). Jahre später gibt der Nutzer
   * Photovoltaik und Lehrtätigkeit auf und schaltet „Mehrere Betriebe“ aus. Ohne eingeschaltete Betriebe rechnet euerJeBetrieb nichts, und seit
   * 15b4ba875 zählen dann alle Betriebe ohne Abgabe: 2025 ist wieder offen, die Frist überfällig, der Wechsel zur Bilanz verlangt eine Abgabe, die es
   * für die Lehrtätigkeit 2025 nie geben kann.
   */
  it("Review Runde 3b: ein je Betrieb vollständig abgegebenes Jahr bleibt erledigt, wenn die Betriebe später ausgeschaltet werden", async () => {
    await reset();
    const status = async () => (await fristen.listFristen("2026-08-15")).find((f) => f.id === `euer-${YEAR}`)?.status;
    await sql`insert into betriebe (name, einkunftsart, is_fallback, created_by, created_at)
      values ('Lehrtätigkeit', 'selbstaendig', false, 'test', '2026-01-15T10:00:00Z')`;
    expect((await abgabe("send", ber)).ok).toBe(true);
    expect((await abgabe("send", pv)).ok).toBe(true);
    expect(await status()).toBe("erledigt");
    expect(await gewinnermittlung.euerVorjahrAbgeschlossen(dbModul.db, YEAR + 1)).toBe(true);
    await sql`update company set mehrere_betriebe = false`;
    expect(await status()).toBe("erledigt");
    expect(await gewinnermittlung.euerVorjahrAbgeschlossen(dbModul.db, YEAR + 1)).toBe(true);
  }, 120_000);

  /*
   * Review Runde 3b, Befund 2 (Frage 1, Karte): Beratung und Photovoltaik haben 2025 je eine Anlage EÜR übermittelt; danach ist Photovoltaik verkauft
   * und „Mehrere Betriebe“ aus. Es gibt nichts mehr abzugeben, die Karte meldet trotzdem den Fehler „Schalte mehrere Betriebe wieder ein, um die übrigen
   * abzugeben“ und sperrt (sperrgrund); der Stand der Karte ist „Offen“, weil ohne Betriebe nur eine gemeinsame Abgabe als abgegeben zählt.
   */
  it("Review Runde 3b: ein je Betrieb vollständig abgegebenes Jahr zeigt bei ausgeschalteten Betrieben keinen Fehler und gilt als abgegeben", async () => {
    await reset();
    expect((await abgabe("send", ber)).ok).toBe(true);
    expect((await abgabe("send", pv)).ok).toBe(true);
    await sql`update company set mehrere_betriebe = false`;
    const stand = (await annual.annualOverview(YEAR, TODAY)).euer;
    expect(stand.issues.filter((i) => i.tone === "fehler").map((i) => i.text)).toEqual([]);
    expect(stand.sent ?? stand.submitted, "Stand der Karte: abgegeben").not.toBeNull();
  }, 120_000);

  /** Vermerk der Anlage EÜR eines Betriebs für ein Jahr, ohne Prüfung (wie die Tests oben), mit dem Stand der Betriebe des Jahres, den jede Abgabe festhält (ohne `stand` wie eine Abgabe von davor) */
  const vermerkDirekt = (jahr: number, betriebId: string, stand?: string[]) =>
    sql`insert into annual_submissions (form, year, betrieb_id, kind, ok, code, message, figures, request_xml, response_xml, server_response_xml, transfer_ticket)
      values ('euer', ${jahr}, ${betriebId}, 'vermerk', true, 0, '', ${JSON.stringify(stand ? { betriebeDesJahres: stand } : {})}::jsonb, '', '', '', ${`et${jahr}${betriebId.slice(0, 6)}`})`;

  /*
   * Review Runde 3b, Befund 3 (Frage 4): Ein Jahr, in dem ein Betrieb ohne Werte keine Abgabe braucht, ist kein Zwischenstand, sondern der Dauerzustand
   * jedes Jahres, bevor ein Betrieb begonnen oder nachdem er aufgehört hat. Für jedes solche Jahr rechnet euerAbgegebeneJahre bei jedem Aufruf die EÜR
   * je Betrieb neu; listFristen läuft auf jeder Übersicht (ueberfaelligeFristen in getOverview), auf der Seite Fristen, im Kalender-Abo und im MCP.
   * Hier: Beratung und Photovoltaik haben 2025 bis 2027 abgegeben, 2028 kommt die Vermietung dazu. Ab dann kostet jeder Aufruf drei Durchläufe.
   */
  it("Review Runde 3b: abgegebene Jahre rechnen bei der Fristprüfung nicht bei jedem Aufruf die EÜR je Betrieb neu", async () => {
    await reset();
    for (const jahr of [2026, 2027]) {
      await rechnung(`${jahr}-05-10`, 100_000, "BER");
      await rechnung(`${jahr}-06-10`, 50_000, "PV");
    }
    for (const jahr of [2025, 2026, 2027]) for (const b of [ber, pv]) await vermerkDirekt(jahr, b, [ber, pv]);
    const { euerAbgegebeneJahre } = await import("../auswertungen/index.ts");
    expect([...(await euerAbgegebeneJahre())].sort()).toEqual([2025, 2026, 2027]);
    await sql`insert into betriebe (name, einkunftsart, is_fallback, created_by, created_at)
      values ('Vermietung', 'selbstaendig', false, 'test', '2028-01-15T10:00:00Z')`;
    expect([...(await euerAbgegebeneJahre())].sort()).toEqual([2025, 2026, 2027]);
    zaehler.euerJeBetrieb = 0;
    const start = performance.now();
    await fristen.listFristen("2028-03-01");
    console.info(`listFristen, drei abgegebene Jahre und ein neuer Betrieb: ${Math.round(performance.now() - start)} ms, ${zaehler.euerJeBetrieb} Durchläufe`);
    expect(zaehler.euerJeBetrieb).toBe(0);
  }, 180_000);

  /*
   * Eine Abgabe ohne festgehaltenen Stand (von vor dem Stand) rechnet die Betriebe des Jahres live. Sind die Betriebe ausgeschaltet, lässt sich nichts
   * entscheiden: Betriebe ohne Abgabe zählen alle, das Jahr bleibt offen (15b4ba875), bis die Betriebe wieder eingeschaltet und abgegeben sind.
   */
  it("Review Runde 3b: eine Abgabe ohne festgehaltenen Stand lässt das Jahr bei ausgeschalteten Betrieben offen", async () => {
    await reset();
    await vermerkDirekt(YEAR, ber);
    await sql`update company set mehrere_betriebe = false`;
    expect((await fristen.listFristen("2026-08-15")).find((f) => f.id === `euer-${YEAR}`)?.status).toBe("offen");
  }, 120_000);

  /*
   * Review Runde 3b, Gegenprobe (Frage 7, Antwort an den Maintainer): Mit Dauerfristverlängerung ist die Vorauszahlung für Dezember 2025 erst am
   * 10.02.2026 fällig und zählt im Jahr der Zahlung (BFH VIII R 25/20, docs/auswertungen.md). Photovoltaik hat 2026 keine eigene Buchung; der Anteil
   * an der Zahlung hält den Betrieb trotzdem im Jahr 2026.
   */
  it("Review Runde 3b, Gegenprobe: die Vorauszahlung Dezember 2025 mit Dauerfristverlängerung, gezahlt im Februar 2026, hält Photovoltaik im Jahr 2026", async () => {
    await reset();
    await rechnung("2025-12-10", 50_000, "PV");
    await sql`insert into vat_extensions (year, active, sondervorauszahlung) values (2025, true, null)`;
    const dezember = await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test', true)`;
      const [r] = await tx<{ id: string }[]>`insert into vat_returns (year, month, status, source, kz83, kz39, sent_at, berichtigt, corrects_id)
        values (2025, 12, 'sent', 'berechnet', 9500, 0, now(), false, null) returning id`;
      return r!.id;
    });
    await bank.allocate(actor, { kind: "ustva", transactionId: await umsatz("2026-02-10", -9_500), vatReturnId: dezember, amount: -9_500 } as never);
    const { betriebeDesJahres, euerJeBetrieb } = await import("../auswertungen/index.ts");
    expect((await euerJeBetrieb(2026))!.je.get(pv)!.euer.totalAusgaben).toBe(9_500);
    expect(await betriebeDesJahres(dbModul.db, 2026)).toContain(pv);
  }, 120_000);

  /*
   * Review Runde 3b, Gegenprobe (Frage 3): Eine Erstattung der Gewerbesteuer ist wie die Zahlung keine Betriebseinnahme (§ 4 Abs. 5b EStG); sie gibt
   * dem einzigen Gewerbebetrieb keine Werte und hält ihn nicht im Jahr.
   */
  it("Review Runde 3b, Gegenprobe: eine Erstattung der Gewerbesteuer allein hält den Gewerbebetrieb nicht im Jahr", async () => {
    await reset();
    const { betriebeDesJahres, euerJeBetrieb } = await import("../auswertungen/index.ts");
    await bank.allocate(actor, {
      kind: "steuer",
      transactionId: await umsatz("2026-06-20", 30_000),
      amount: 30_000,
      steuer: { art: "gewst", jahr: 2024, posten: "steuer" },
    } as never);
    const euer = (await euerJeBetrieb(2026))!.je.get(pv)!.euer;
    expect([euer.totalEinnahmen, euer.totalAusgaben, euer.gewerbesteuerNichtAbziehbar]).toEqual([0, 0, -30_000]);
    expect(await betriebeDesJahres(dbModul.db, 2026)).not.toContain(pv);
  }, 120_000);

  /*
   * Review Runde 3b, Gegenprobe (Frage 2): IAB 2025 für die Lehrtätigkeit, investiert 2026, die Anlage ohne KOST1 erfasst (AfA beim Rückfall-Betrieb).
   * Die Hinzurechnung nach § 7g Abs. 2 EStG im Investitionsjahr gehört dem Betrieb des IAB und hält ihn im Jahr 2026.
   */
  it("Review Runde 3b, Gegenprobe: die Hinzurechnung eines IAB im Investitionsjahr hält den Betrieb des IAB im Jahr, auch wenn die Anlage keine KOST1 trägt", async () => {
    await reset();
    const { betriebeDesJahres } = await import("../auswertungen/index.ts");
    const [lehre] = await sql<{ id: string }[]>`insert into betriebe (name, einkunftsart, is_fallback, created_by, created_at)
      values ('Lehrtätigkeit', 'selbstaendig', false, 'test', '2025-09-01T10:00:00Z') returning id`;
    const [iabRow] = await sql<{ id: string }[]>`insert into iab_abzuege (jahr, betrag, art, kosten, bestand_vollstaendig, geprueft, betrieb_id)
      values (2025, 150000, 'neu', 300000, true, true, ${lehre!.id}) returning id`;
    expect(await betriebeDesJahres(dbModul.db, 2026)).not.toContain(lehre!.id);
    const [anlage] = await sql<{ id: string }[]>`insert into assets (name, kind, method, account, acquisition_date, cost, useful_life_months)
      values ('Beamer Lehre', 'edv', 'linear', '0650', '2026-03-01', 300000, 36) returning id`;
    await sql`insert into iab_zuordnungen (iab_id, asset_id, hinzurechnung, herabsetzung, nutzung_bestaetigt)
      values (${iabRow!.id}, ${anlage!.id}, 150000, 150000, true)`;
    expect(await betriebeDesJahres(dbModul.db, 2026)).toContain(lehre!.id);
  }, 120_000);

  /*
   * Review Runde 3c, Befund 1 (Frage 2): Für die Lehrtätigkeit (ab 2026) bildet der Nutzer 2025 einen IAB (Laptop und Beamer); der Abzug gibt ihr
   * 2025 Werte. Beratung und Photovoltaik übermitteln 2025, beide Abgaben halten den Stand {Beratung, Photovoltaik, Lehrtätigkeit} fest. Vor der
   * Abgabe der Lehrtätigkeit verzichtet der Nutzer auf den IAB und nimmt ihn mit „Rest zurücknehmen“ zurück (iabRestZuruecknehmen, „auch vor
   * Fristende möglich“, der einzige Weg, einen IAB aufzugeben). Die Lehrtätigkeit hat 2025 keine Werte mehr: abgabeBetrieb lehnt Übermittlung und
   * Vermerk ab, die Übersicht nennt sie nicht mehr. Der Stand verlangt sie aber weiter: Frist 2025 für immer offen, Wechsel zur Bilanz 2026 gesperrt,
   * ohne dass der Nutzer es lösen kann (Beratung und Photovoltaik sind übermittelt, eine Berichtigung hält keinen Stand fest). Vor 23f387855 erledigt.
   */
  it("Review Runde 3c: ein Betrieb im Stand, der danach keine Werte mehr hat und nicht abgeben kann, hält das Jahr nicht für immer offen", async () => {
    await reset();
    const { abgabeBetrieb } = await import("./euer-abgabe-betrieb.ts");
    const status = async () => (await fristen.listFristen("2026-08-15")).find((f) => f.id === `euer-${YEAR}`)?.status;
    const [lehre] = await sql<{ id: string }[]>`insert into betriebe (name, einkunftsart, is_fallback, created_by, created_at)
      values ('Lehrtätigkeit', 'selbstaendig', false, 'test', '2025-09-01T10:00:00Z') returning id`;
    const abzug = await iab.iabErfassen(actor, {
      jahr: YEAR,
      art: "neu",
      betrag: 15_000,
      kosten: 30_000,
      gewinn: 30_000,
      bestandVollstaendig: true,
      betriebId: lehre!.id,
    });
    expect((await abgabe("send", ber)).ok).toBe(true);
    expect((await abgabe("send", pv)).ok).toBe(true);
    expect(await status()).toBe("offen");
    await iab.iabRestZuruecknehmen(actor, abzug.id);
    // Die Lehrtätigkeit hat 2025 nichts mehr abzugeben, die Übersicht des Jahres ist vollständig abgegeben
    await expect(abgabeBetrieb("euer", YEAR, lehre!.id)).rejects.toThrow(/keine Anlage EÜR/);
    const liste = (await annual.annualOverview(YEAR, TODAY)).euer.betriebe!;
    expect(liste.map((b) => [b.betrieb.name, b.sent !== null])).toEqual([
      ["Beratung", true],
      ["Photovoltaik", true],
    ]);
    expect(await status()).toBe("erledigt");
    expect(await gewinnermittlung.euerVorjahrAbgeschlossen(dbModul.db, YEAR + 1)).toBe(true);
  }, 120_000);

  /*
   * Review Runde 3b, Befund 5 (Nebenfund zu Frage 3, außerhalb des Diffs): Die Gewerbesteuer und ihre Nachzahlungszinsen ordnet Haben dem einzigen
   * Gewerbebetrieb zu (euerTeilZuordnen, gewerbesteuerNichtAbziehbar). Die Erstattungszinsen nach § 233a AO zur selben Gewerbesteuer sind
   * Betriebseinnahmen (steuerzahlung.test.ts, #312), landen aber ohne KOST1 beim Rückfall-Betrieb (Beratung, selbständig). Hat Photovoltaik im
   * Jahr sonst nichts, fällt sie aus den Betrieben des Jahres, und die Einnahme steht in der Anlage EÜR der freiberuflichen Beratung.
   */
  it("Review Runde 3b: Erstattungszinsen zur Gewerbesteuer gehören wie die Gewerbesteuer dem einzigen Gewerbebetrieb", async () => {
    await reset();
    const { betriebeDesJahres, euerJeBetrieb } = await import("../auswertungen/index.ts");
    const transactionId = await umsatz("2026-06-20", 35_000);
    await bank.allocateSplit(actor, {
      transactionId,
      parts: [
        { kind: "steuer", amount: 30_000, steuer: { art: "gewst", jahr: 2024, posten: "steuer" } },
        { kind: "steuer", amount: 5_000, steuer: { art: "gewst", jahr: 2024, posten: "zinsen233a" } },
      ],
    } as never);
    const je = (await euerJeBetrieb(2026))!.je;
    expect(je.get(pv)!.euer.gewerbesteuerNichtAbziehbar).toBe(-30_000);
    expect([je.get(pv)!.euer.totalEinnahmen, je.get(ber)!.euer.totalEinnahmen]).toEqual([5_000, 0]);
    expect(await betriebeDesJahres(dbModul.db, 2026)).toContain(pv);
  }, 120_000);

  // #2941 mit #484: Die unklare Übermittlung sperrt die Anlagen EÜR des Jahres; ihr Titel muss sagen, bei welchem Betrieb nachzufragen ist
  it("Review #3708: eine unklare Übermittlung nennt den Betrieb, sperrt das Jahr und wird geklärt bei ihm festgeschrieben", async () => {
    await reset();
    const options = { kind: "send", pin: "1234", herstellerId: "12345", today: TODAY, betriebId: pv } as const;
    const { id } = await beimSendenBeendet(sql, (client) => annual.submitAnnual(actor, "euer", YEAR, client, options));
    const [auftrag] = await sql`select title from elster_jobs where id = ${id}`;
    expect(auftrag!.title).toBe(`Anlage EÜR ${YEAR} „Photovoltaik“`);
    await expect(abgabe("send", ber)).rejects.toThrow("unklar");
    await expect(vermerken(ber, "1234567890123")).rejects.toThrow("unklar");
    await klaeren(id, "angekommen");
    expect((await zeilen()).map((z) => z.betrieb_id)).toEqual([pv]);
    await expect(abgabe("send", pv)).rejects.toThrow("schon übermittelt");
    await abgabe("send", ber);
    expect((await zeilen()).map((z) => z.betrieb_id)).toEqual([pv, ber]);
  }, 30_000);
});
