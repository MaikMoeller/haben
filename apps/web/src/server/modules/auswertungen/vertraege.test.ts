import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Auswertungen › Verträge (#3887) gegen Postgres: welche Vorlagen zählen, netto und brutto erfasste Preise, Ausgaben ohne
 * Vorsteuerabzug, Markenprofil und Reihenfolge. Die Umrechnung selbst prüft packages/core/src/vertraege.test.ts.
 */

const ACTOR = "test-user";
const HEUTE = "2026-12-24";

interface Dauerbeleg {
  status?: string;
  payment?: string;
  taxShown?: boolean;
  recurrence?: string;
  next?: string;
  end?: string | null;
  amounts: { taxRate: number; net: number; tax: number; category: string; kost1Id?: string }[];
}

interface Rechnung {
  active?: boolean;
  recurrence?: string;
  next?: string;
  end?: string | null;
  priceMode?: "netto" | "brutto";
  taxTreatment?: string;
  taxRate?: number;
  quantity?: number;
  unitPrice: number;
  profil?: string | null;
  kunde?: string;
}

describe.skipIf(!testDatabaseUrl)("Auswertungen › Verträge (Postgres)", () => {
  let sql: postgres.Sql;
  let vertraege: typeof import("./vertraege.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let kostenstellen: typeof import("../kostenstellen/index.ts");
  let kundeId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    vertraege = await import("./vertraege.ts");
    stammdaten = await import("../stammdaten/index.ts");
    kostenstellen = await import("../kostenstellen/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const neuerKunde = async (name: string, kundennummer: string) =>
    (
      await stammdaten.createContact(ACTOR, {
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

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate recurring_documents, recurring_invoices, kleinunternehmer_changes, cost_centers, betriebe, contact_versions, contacts, letterhead_profiles, company cascade`;
    await sql`insert into company (id, name, rechtsform, einkunftsart) values (1, 'Testfirma', 'einzelunternehmen', 'gewerbe')`;
    kundeId = await neuerKunde("Nordwerk Software GmbH", "10001");
  });

  async function rechnung(name: string, r: Rechnung) {
    const lines = [{ description: name, quantity: r.quantity ?? 1000, unit: "Monat", unitPrice: r.unitPrice, taxRate: r.taxRate ?? 1900 }];
    await sql`insert into recurring_invoices (name, active, contact_id, letterhead_profile_id, lines, price_mode, tax_treatment, recurrence, anchor_day,
        next_date, end_date)
      values (${name}, ${r.active ?? true}, ${r.kunde ?? kundeId}, ${r.profil ?? null}, ${JSON.stringify(lines)}::jsonb, ${r.priceMode ?? "netto"},
        ${r.taxTreatment ?? "regulaer"}, ${r.recurrence ?? "P1M"}, 1, ${r.next ?? "2027-01-01"}, ${r.end ?? null})`;
  }

  async function dauerbeleg(name: string, d: Dauerbeleg) {
    await sql`insert into recurring_documents (name, status, supplier_name, payment, amounts, tax_shown, recurrence, anchor_day, next_date, end_date,
        sha256, filename, mime_type, size)
      values (${name}, ${d.status ?? "aktiv"}, ${`Lieferant ${name}`}, ${d.payment ?? "bank"}, ${JSON.stringify(d.amounts)}::jsonb, ${d.taxShown ?? true},
        ${d.recurrence ?? "P1M"}, 1, ${d.next ?? "2027-01-01"}, ${d.end ?? null}, ${"b".repeat(64)}, 'vertrag.pdf', 'application/pdf', 1)`;
  }

  const software = { taxRate: 1900, net: 49_00, tax: 9_31, category: "software" };
  const versicherung = { taxRate: 0, net: 360_00, tax: 0, category: "versicherung" };
  const namen = (liste: { name: string }[]) => liste.map((v) => v.name);

  it("Beispiel: 287 € feste Einnahmen, 79 € feste Ausgaben, 208 € Differenz", async () => {
    for (const name of ["Wartung A", "Wartung B", "Wartung C"]) await rechnung(name, { unitPrice: 89_00 });
    await rechnung("Hosting", { unitPrice: 240_00, recurrence: "P1Y", next: "2027-05-01" });
    await dauerbeleg("Software", { amounts: [software] });
    await dauerbeleg("Versicherung", { amounts: [versicherung], recurrence: "P1Y", next: "2027-07-01", taxShown: false });

    const bericht = await vertraege.vertragsBericht(HEUTE);
    expect(bericht.summen).toEqual({
      einnahmen: { monat: 287_00, jahr: 3_444_00 },
      ausgaben: { monat: 79_00, jahr: 948_00 },
      differenz: { monat: 208_00, jahr: 2_496_00 },
    });
    expect(bericht.einnahmen[3]).toEqual({
      id: expect.any(String),
      name: "Hosting",
      kunde: "Nordwerk Software GmbH",
      recurrence: "P1Y",
      betrag: 240_00,
      monat: 20_00,
      nextDate: "2027-05-01",
      endDate: null,
      endetBald: false,
      kuendigung: null,
      markenprofilId: null,
    });
    expect(bericht.ausgaben[1]).toEqual({
      id: expect.any(String),
      name: "Versicherung",
      lieferant: "Lieferant Versicherung",
      recurrence: "P1Y",
      betrag: 360_00,
      monat: 30_00,
      nextDate: "2027-07-01",
      endDate: null,
      endetBald: false,
      kuendigung: null,
      privat: 0,
      amounts: [{ category: "versicherung" }],
    });
  });

  it("nennt den nächsten Kündigungstermin, Beträge und Termine bleiben gleich (#4050)", async () => {
    await rechnung("Hosting", { unitPrice: 240_00, recurrence: "P1Y", next: "2027-05-01" });
    await dauerbeleg("Software", { amounts: [software] });
    const ohne = await vertraege.vertragsBericht(HEUTE);
    await sql`update recurring_documents set min_term_end = '2027-04-30', renewal_months = 12, notice_period = 'P3M'`;
    await sql`update recurring_invoices set min_term_end = '2027-04-30', notice_period = 'P1M', notice_done_for = '2027-04-30'`;
    const mit = await vertraege.vertragsBericht(HEUTE);
    expect(mit.ausgaben[0]!.kuendigung).toEqual({ kuendigenBis: "2027-01-31", vertragsende: "2027-04-30", erledigt: false });
    expect(mit.einnahmen[0]!.kuendigung).toEqual({ kuendigenBis: "2027-03-31", vertragsende: "2027-04-30", erledigt: true });
    const ohneTermin = <T extends object>(liste: T[]) => liste.map((v) => ({ ...v, kuendigung: null }));
    expect({ ...mit, einnahmen: ohneTermin(mit.einnahmen), ausgaben: ohneTermin(mit.ausgaben) }).toEqual(ohne);
  });

  it("nennt für eine gekündigte Vorlage keinen Termin mehr, auch wenn die letzte Rechnung erst nach dem Vertragsende kommt (#4643)", async () => {
    await rechnung("Hosting", { unitPrice: 240_00, recurrence: "P1Y", next: "2027-05-01", end: "2027-05-01" });
    await sql`update recurring_invoices set service_period = 'vorher', min_term_end = '2027-04-30', notice_period = 'P1M', notice_done_for = '2027-04-30'`;
    expect((await vertraege.vertragsBericht(HEUTE)).einnahmen).toMatchObject([{ name: "Hosting", endDate: "2027-05-01", kuendigung: null }]);
  });

  it("pausierte, inaktive und beendete Vorlagen zählen nicht, die Zahlungsart spielt keine Rolle", async () => {
    await rechnung("Läuft", { unitPrice: 100_00, end: "2027-12-31" });
    await rechnung("Inaktiv", { unitPrice: 100_00, active: false });
    // Der Lauf hat die Vorlage noch nicht beendet, ihr Ende ist aber vorbei
    await rechnung("Ende vorbei", { unitPrice: 100_00, next: "2026-12-01", end: "2026-12-23" });
    await dauerbeleg("Bank", { amounts: [software] });
    await dauerbeleg("Privat bezahlt", { amounts: [software], payment: "privat" });
    await dauerbeleg("Bar bezahlt", { amounts: [software], payment: "kasse" });
    await dauerbeleg("Pausiert", { amounts: [software], status: "pausiert" });
    await dauerbeleg("Beendet", { amounts: [software], status: "beendet" });
    await dauerbeleg("Ende vorbei", { amounts: [software], next: "2026-12-01", end: "2026-12-23" });

    const bericht = await vertraege.vertragsBericht(HEUTE);
    expect(namen(bericht.einnahmen)).toEqual(["Läuft"]);
    expect(namen(bericht.ausgaben)).toEqual(["Bank", "Bar bezahlt", "Privat bezahlt"]);
    expect(bericht.summen.ausgaben.monat).toBe(3 * 49_00);
  });

  it("netto und brutto erfasste Preise führen zum selben Nettowert", async () => {
    await rechnung("Netto", { unitPrice: 100_00, quantity: 2_000 });
    await rechnung("Brutto", { unitPrice: 119_00, quantity: 2_000, priceMode: "brutto" });
    await rechnung("Ohne Steuerausweis", { unitPrice: 200_00, taxRate: 0, taxTreatment: "kleinunternehmer" });
    expect((await vertraege.vertragsBericht(HEUTE)).einnahmen.map((v) => v.betrag)).toEqual([200_00, 200_00, 200_00]);
  });

  it("Kleinunternehmer sehen Ausgaben brutto, mit Regelbesteuerung netto", async () => {
    await dauerbeleg("Software", { amounts: [software] });
    await sql`update company set kleinunternehmer = true`;
    // Der Wechsel gilt ab dem echten Tag des Testlaufs, der Bericht deshalb für einen Tag weit danach
    const ausgabe = async () => (await vertraege.vertragsBericht("2099-12-31")).ausgaben[0]!.betrag;
    expect(await ausgabe()).toBe(58_31);
    await sql`update company set kleinunternehmer = false`;
    expect(await ausgabe()).toBe(49_00);
  });

  it("ohne Vorsteuerabzug nach den Firmendaten oder ohne Steuerausweis zählt der Bruttobetrag", async () => {
    await dauerbeleg("Mit Ausweis", { amounts: [software] });
    await dauerbeleg("Ohne Ausweis", { amounts: [software], taxShown: false });
    const betraege = async () => (await vertraege.vertragsBericht(HEUTE)).ausgaben.map((v) => [v.name, v.betrag]);
    expect(await betraege()).toEqual([
      ["Ohne Ausweis", 58_31],
      ["Mit Ausweis", 49_00],
    ]);
    await sql`update company set ohne_vorsteuerabzug = true`;
    expect(await betraege()).toEqual([
      ["Mit Ausweis", 58_31],
      ["Ohne Ausweis", 58_31],
    ]);
  });

  it("bei mehreren Betrieben entscheidet der Betrieb der Kostenstelle über die Vorsteuer (#484)", async () => {
    await kostenstellen.setBetriebe(ACTOR, true);
    const betriebId = await kostenstellen.createBetrieb(ACTOR, { name: "Unterricht", einkunftsart: "selbstaendig", ohneVorsteuerabzug: true });
    const kost1Id = await kostenstellen.createCostCenter(ACTOR, { dimension: "kost1", code: "20", name: "Unterricht", betriebId });
    await dauerbeleg("Hauptbetrieb", { amounts: [software] });
    await dauerbeleg("Unterricht", { amounts: [{ ...software, kost1Id }] });
    expect((await vertraege.vertragsBericht(HEUTE)).ausgaben.map((v) => [v.name, v.betrag])).toEqual([
      ["Unterricht", 58_31],
      ["Hauptbetrieb", 49_00],
    ]);
  });

  it("ausgeschaltete Betriebe: Es gilt die Firma, auch wenn die Kostenstelle noch einen Betrieb ohne Abzug hat (#484)", async () => {
    await kostenstellen.setBetriebe(ACTOR, true);
    const betriebId = await kostenstellen.createBetrieb(ACTOR, { name: "Unterricht", einkunftsart: "selbstaendig", ohneVorsteuerabzug: true });
    const kost1Id = await kostenstellen.createCostCenter(ACTOR, { dimension: "kost1", code: "20", name: "Unterricht", betriebId });
    await dauerbeleg("Unterricht", { amounts: [{ ...software, kost1Id }] });
    await kostenstellen.setBetriebe(ACTOR, false);
    expect((await vertraege.vertragsBericht(HEUTE)).ausgaben.map((v) => v.betrag)).toEqual([49_00]);
  });

  it("ohne Kostenstelle zählt der Abzug des Rückfall-Betriebs (#484)", async () => {
    await kostenstellen.setBetriebe(ACTOR, true);
    await sql`update betriebe set ohne_vorsteuerabzug = true where is_fallback`;
    await dauerbeleg("Ohne Kostenstelle", { amounts: [software] });
    expect((await vertraege.vertragsBericht(HEUTE)).ausgaben.map((v) => v.betrag)).toEqual([58_31]);
  });

  it("der Privatanteil steht daneben und zählt nicht, ein ganz privater Vertrag fehlt", async () => {
    const privat = { taxRate: 1900, net: 10_00, tax: 1_90, category: "privatentnahme" };
    await dauerbeleg("Telefon", { amounts: [{ taxRate: 1900, net: 30_00, tax: 5_70, category: "telefon" }, privat] });
    await dauerbeleg("Nur privat", { amounts: [{ taxRate: 1900, net: 0, tax: 0, category: "telefon" }, privat] });
    expect((await vertraege.vertragsBericht(HEUTE)).ausgaben).toEqual([expect.objectContaining({ name: "Telefon", betrag: 30_00, privat: 11_90 })]);
  });

  it("nennt je Einnahme das wirksame Markenprofil: Vorlage vor Kunde vor Standard (#245)", async () => {
    const profil = (name: string) => stammdaten.markenprofilAnlegen(ACTOR, { name, brand: "", email: "", phone: "", website: "", bankverbindungId: null });
    const studio = await profil("Studio");
    const verlag = await profil("Verlag");
    const markenKunde = await neuerKunde("Bergmann KG", "10002");
    await sql`update contacts set letterhead_profile_id = ${studio} where id = ${markenKunde}`;
    await rechnung("Vom Kunden", { unitPrice: 30_00, kunde: markenKunde });
    await rechnung("Von der Vorlage", { unitPrice: 20_00, kunde: markenKunde, profil: verlag });
    await rechnung("Vom Standard", { unitPrice: 10_00 });

    const bericht = await vertraege.vertragsBericht(HEUTE);
    const standard = bericht.markenprofile[0]!;
    expect(bericht.markenprofile.map((p) => p.id)).toEqual([standard.id, studio, verlag]);
    expect(bericht.einnahmen.map((v) => [v.name, v.markenprofilId])).toEqual([
      ["Vom Kunden", studio],
      ["Von der Vorlage", verlag],
      ["Vom Standard", standard.id],
    ]);
  });

  it("Verträge, die in 90 Tagen enden, stehen oben", async () => {
    await rechnung("Groß", { unitPrice: 500_00 });
    await rechnung("Endet am 90. Tag", { unitPrice: 10_00, end: "2027-03-24" });
    await rechnung("Endet später", { unitPrice: 20_00, end: "2027-03-25" });
    await dauerbeleg("Leasing", { amounts: [software] });
    await dauerbeleg("Kleines Abo", { amounts: [{ ...software, net: 5_00, tax: 95 }], end: "2027-01-31" });

    const bericht = await vertraege.vertragsBericht(HEUTE);
    expect(bericht.einnahmen.map((v) => [v.name, v.endetBald])).toEqual([
      ["Endet am 90. Tag", true],
      ["Groß", false],
      ["Endet später", false],
    ]);
    expect(namen(bericht.ausgaben)).toEqual(["Kleines Abo", "Leasing"]);
  });

  it("ohne Vorlagen sind die Listen leer und die Summen null", async () => {
    const null_ = { monat: 0, jahr: 0 };
    expect(await vertraege.vertragsBericht(HEUTE)).toEqual({
      summen: { einnahmen: null_, ausgaben: null_, differenz: null_ },
      einnahmen: [],
      ausgaben: [],
      markenprofile: [],
    });
  });
});
