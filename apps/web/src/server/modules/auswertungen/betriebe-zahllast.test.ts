import type { VatPeriod } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { dkbCsv } from "../bank/test-kontoauszug.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/*
 * Zahllast je Betrieb für ein ganzes Jahr in einem Durchlauf (#3925): zahllastJeBetrieb ergibt für jeden Monat und jedes Quartal auf den
 * Cent, was der ganze Bericht (betriebeUmsatzsteuer) für diesen Zeitraum ergibt, auch beim Rückfall-Betrieb mit allem, was keine KOST1 oder
 * eine ohne Betrieb trägt oder nicht im Journal steht (Privatnutzung, entnommene Anlage).
 */

type Kost = "BER" | "PV" | "LEHRE" | "ALT" | null;

const MONATE = Array.from({ length: 12 }, (_, i) => i + 1);
const QUARTALE = [41, 42, 43, 44];

describe.skipIf(!testDatabaseUrl)("Zahllast je Betrieb in einem Durchlauf (Postgres, #3925)", { timeout: 120_000 }, () => {
  let bericht: typeof import("./betriebe-umsatzsteuer.ts");
  let auswertung: typeof import("./betriebe-ust-zahlungen.ts");
  let bank: typeof import("../bank/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let firmendaten: typeof import("../stammdaten/company.ts");
  let documents: typeof import("../belege/documents.ts");
  let assets: typeof import("../buchhaltung/assets.ts");
  let vehicles: typeof import("../buchhaltung/leased-vehicles.ts");
  let sql: postgres.Sql;
  const actor = "betriebe-zahllast";
  let lauf = 0;
  let betriebe: Record<"BER" | "PV" | "LEHRE", string>;
  let kost: Record<"BER" | "PV" | "LEHRE" | "ALT", string>;

  beforeAll(async () => {
    sql = await setupTestDb();
    bericht = await import("./betriebe-umsatzsteuer.ts");
    auswertung = await import("./betriebe-ust-zahlungen.ts");
    bank = await import("../bank/index.ts");
    invoices = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    firmendaten = await import("../stammdaten/company.ts");
    documents = await import("../belege/documents.ts");
    assets = await import("../buchhaltung/assets.ts");
    vehicles = await import("../buchhaltung/leased-vehicles.ts");
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kr: "SKR03" | "SKR04", versteuerung: "ist" | "soll", abgabe: [year: number, frequency: "monatlich" | "vierteljaehrlich"][]) {
    await leeren(
      sql,
    )`truncate vat_return_submissions, vat_returns, vat_frequencies, vat_extensions, leased_vehicle_years, leased_vehicles, asset_depreciations, assets, write_offs,
      allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, document_amounts, document_splits, documents,
      invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, cost_centers, betriebe, company cascade`;
    await sql`insert into company (id, name, rechtsform, mehrere_betriebe, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, kontenrahmen, versteuerung)
      values (1, 'Testfirma', 'einzelunternehmen', true, 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '0941 1', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', ${kr}, ${versteuerung})`;
    for (const [year, frequency] of abgabe) await sql`insert into vat_frequencies (year, from_month, frequency) values (${year}, 1, ${frequency})`;
    const betrieb = async (name: string, isFallback: boolean) =>
      (
        await sql<
          { id: string }[]
        >`insert into betriebe (name, einkunftsart, is_fallback, created_by) values (${name}, 'gewerbe', ${isFallback}, 'test') returning id`
      )[0]!.id;
    betriebe = { BER: await betrieb("Beratung", true), PV: await betrieb("Photovoltaik", false), LEHRE: await betrieb("Lehre", false) };
    const kostenstelle = async (code: string, betriebId: string | null) =>
      (
        await sql<
          { id: string }[]
        >`insert into cost_centers (dimension, code, name, betrieb_id, created_by) values ('kost1', ${code}, ${code}, ${betriebId}, 'test') returning id`
      )[0]!.id;
    kost = {
      BER: await kostenstelle("KBER", betriebe.BER),
      PV: await kostenstelle("KPV", betriebe.PV),
      LEHRE: await kostenstelle("KLEHRE", betriebe.LEHRE),
      ALT: await kostenstelle("KALT", null),
    };
  }

  const kost1Id = (k: Kost) => (k ? kost[k] : null);

  async function umsatz(datum: string, cent: number) {
    const [jahr, monat, tag] = datum.split("-");
    const zweck = `Zahlung ${++lauf}`;
    const euro = `${cent < 0 ? "-" : ""}${(Math.abs(cent) / 100).toFixed(2).replace(".", ",")}`;
    await bank.importStatement(actor, dkbCsv([[`${tag}.${monat}.${jahr!.slice(2)}`, "Kunde", zweck, euro]]), null);
    return (await sql`select id from bank_transactions where purpose = ${zweck}`)[0]!.id as string;
  }

  /** Rechnung mit Zeilen (KOST1, Netto, Satz); `bezahlt`: Teilzahlungen (Tag, Brutto) */
  async function rechnung(datum: string, zeilen: [Kost, number, 1900 | 700][], bezahlt: [string, number][] = []) {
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
      lines: zeilen.map(([k, unitPrice, taxRate]) => ({ description: "Leistung", quantity: 1000, unit: "Psch.", unitPrice, taxRate, kost1Id: kost1Id(k) })),
    } as never);
    const r = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    for (const [tag, cent] of bezahlt) await bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(tag, cent), invoiceId: r.id, amount: cent });
    return r;
  }

  /** Beleg über Software zu 19 % mit Positionen (KOST1, Netto); `rc`: innergemeinschaftlicher Erwerb oder Leistung aus der EU nach § 13b */
  async function beleg(datum: string, positionen: [Kost, number][], rc?: "ig_erwerb" | "eu") {
    lauf++;
    const category = rc === "eu" ? "software" : "wareneinkauf";
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, lauf % 256, Math.floor(lauf / 256), 39]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `z-${lauf}.jpg` });
    const net = positionen.reduce((s, [, n]) => s + n, 0);
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: rc ? "Hollandse Hardware B.V." : "Stadtwerke Beispiel GmbH",
        supplierUstId: rc ? "NL123456789B01" : "",
        invoiceNumber: `Z-${lauf}`,
        documentDate: datum,
        dueDate: null,
        category,
        payment: "bank",
        note: "",
        ...(rc && { reverseCharge: rc }),
        amounts: [{ taxRate: 1900, net, tax: Math.round(net * 0.19) }],
        positions: positionen.map(([k, n]) => ({ category, taxRate: 1900, net: n, kost1Id: kost1Id(k) })),
      } as never),
    );
    await documents.bookDocument(actor, id);
  }

  /** Ein Jahr mit Buchungen am ersten und letzten Tag von Monat, Quartal und Jahr und mit krummen Beträgen, die je Betrieb runden; gibt die Rechnung vom Jahresende zurück */
  async function buchungen(jahr: number) {
    await rechnung(`${jahr}-01-01`, [["BER", 33_333, 1900]], [[`${jahr}-01-31`, 39_666]]);
    await rechnung(
      `${jahr}-01-31`,
      [
        ["PV", 12_347, 1900],
        ["LEHRE", 7_779, 700],
        [null, 1_111, 1900],
      ],
      [
        [`${jahr}-02-01`, 10_001],
        [`${jahr}-04-01`, 14_338],
      ],
    );
    await rechnung(
      `${jahr}-03-31`,
      [
        ["ALT", 5_557, 1900],
        ["LEHRE", 99_999, 1900],
      ],
      [[`${jahr}-03-31`, 60_000]],
    );
    await beleg(`${jahr}-04-01`, [
      ["PV", 60_003],
      [null, 2_221],
      ["ALT", 1_113],
    ]);
    await beleg(`${jahr}-05-17`, [["LEHRE", 45_455]], "ig_erwerb");
    // Storno, Ausbuchung und deren Aufhebung in anderen Monaten als ihre Rechnung
    const storniert = await rechnung(`${jahr}-06-30`, [["PV", 21_213, 1900]]);
    await invoices.cancelInvoice(actor, storniert.id, `${jahr}-07-01`);
    const ausfall = await rechnung(`${jahr}-07-15`, [["LEHRE", 31_313, 1900]]);
    await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: ausfall.id, date: `${jahr}-09-30` });
    const [zeile] = await bank.listWriteOffs({ invoiceId: ausfall.id });
    await bank.reverseWriteOff(actor, zeile!.id, `${jahr}-10-01`);
    // Direkt gebuchte Einnahme ohne Rechnung
    await bank.allocate(actor, {
      kind: "kategorie",
      transactionId: await umsatz(`${jahr}-11-30`, 12_345),
      amount: 12_345,
      kategorie: { kategorie: "erloese", steuersatz: 1900 },
      kost1Id: kost.PV,
    });
    // Bis Jahresende nur zum Teil bezahlt
    return rechnung(
      `${jahr}-12-31`,
      [
        ["PV", 44_449, 1900],
        ["BER", 10_007, 1900],
      ],
      [[`${jahr}-12-31`, 30_001]],
    );
  }

  /** Umsatzsteuer, die nicht im Journal steht: Privatnutzung ab `jahr`-08 (Firmenwagen) und ab `jahr`-10-15 (geleast), Kamera im Mai entnommen */
  async function entnahmen(jahr: number) {
    const anlage = { openingDate: null, openingBookValue: null, disposalDate: null, note: "" };
    await assets.createAsset(actor, {
      ...anlage,
      name: "Firmenwagen",
      kind: "kfz",
      method: "linear",
      acquisitionDate: `${jahr}-08-03`,
      cost: 3_600_000,
      usefulLifeMonths: 72,
      privateUse: { listPrice: 5_000_000, drive: "verbrenner", rate: 100, vat: true },
    } as never);
    const kamera = await assets.createAsset(actor, {
      ...anlage,
      name: "Kamera",
      kind: "sonstiges",
      method: "linear",
      acquisitionDate: `${jahr}-01-10`,
      cost: 240_000,
      usefulLifeMonths: 48,
      kost1Id: kost.PV,
    } as never);
    await assets.updateAsset(actor, kamera.id, { name: "Kamera", disposalDate: `${jahr}-05-20`, disposalWithdrawal: { value: 80_000, inputVat: true } });
    await vehicles.createLeasedVehicle(actor, {
      name: "Leasingwagen",
      listPrice: 8_000_000,
      drive: "elektro",
      rate: 25,
      vat: true,
      leaseStart: `${jahr}-10-15`,
      openingDate: null,
      leaseEnd: null,
      note: "",
    });
  }

  /** Die Zahllast je Betrieb aus dem ganzen Bericht; „KOST1 ohne Betrieb“ und „Ohne KOST1“ gehören zum Rückfall-Betrieb */
  async function ausDemBericht(period: VatPeriod) {
    const { gruppen } = (await bericht.betriebeUmsatzsteuer(period))!;
    const je = (id: string) => gruppen.filter((g) => g.gruppe === id).reduce((s, g) => s + g.zahllast, 0);
    return { BER: je(betriebe.BER) + je("ohneBetrieb") + je("ohneKost1"), PV: je(betriebe.PV), LEHRE: je(betriebe.LEHRE) };
  }

  /** Vergleicht jeden Monat und jedes Quartal des Jahres und gibt den Bericht je Zeitraum zurück */
  async function vergleiche(jahr: number) {
    const zahllast = await bericht.zahllastJeBetrieb(betriebe.BER);
    const jeZeitraum = new Map<number, Awaited<ReturnType<typeof ausDemBericht>>>();
    for (const month of [...MONATE, ...QUARTALE]) {
      const voll = await ausDemBericht({ year: jahr, month });
      const je = await zahllast({ year: jahr, month });
      const { BER, PV, LEHRE } = betriebe;
      const andere = [...je.keys()].filter((b) => ![BER, PV, LEHRE].includes(b));
      expect({ BER: je.get(BER) ?? 0, PV: je.get(PV) ?? 0, LEHRE: je.get(LEHRE) ?? 0, andere }, `${month}/${jahr}`).toEqual({ ...voll, andere: [] });
      jeZeitraum.set(month, voll);
    }
    return jeZeitraum;
  }

  /** Zahllast des Jahres in der Auswertung: die Summe der Berichte über die Zeiträume der Voranmeldung */
  async function vergleicheJahr(jahr: number, zeitraeume: number[], jeZeitraum: Awaited<ReturnType<typeof vergleiche>>) {
    const summe = (b: "BER" | "PV" | "LEHRE") => zeitraeume.reduce((s, m) => s + jeZeitraum.get(m)![b], 0);
    const r = (await auswertung.betriebeUstZahlungen(jahr))!;
    expect(r.betriebe.map((b) => [b.name, b.zahllast])).toEqual([
      ["Beratung", summe("BER")],
      ["Photovoltaik", summe("PV")],
      ["Lehre", summe("LEHRE")],
    ]);
  }

  it("SKR03, Soll, monatlich mit Dauerfristverlängerung: jeder Monat und jedes Quartal wie im ganzen Bericht", async () => {
    await firma("SKR03", "soll", [[2026, "monatlich"]]);
    await buchungen(2026);
    await entnahmen(2026);
    await sql`insert into vat_extensions (year, active, sondervorauszahlung) values (2026, true, 12_300)`;
    const je = await vergleiche(2026);
    // Von Hand: 333,33 € zu 19 % im Januar bei der Beratung, dazu 11,11 € ohne KOST1; 123,47 € Photovoltaik; 77,79 € zu 7 % Lehre
    expect(je.get(1)).toEqual({ BER: 6_333 + 211, PV: 2_346, LEHRE: 545 });
    // Mai: entnommene Kamera (800 € zu 19 %) beim Rückfall-Betrieb, obwohl die Anlage zur Photovoltaik gehört; Erwerb hebt sich auf
    expect(je.get(5)).toEqual({ BER: 15_200, PV: 0, LEHRE: 0 });
    // August: nur die Privatnutzung, 400 € zu 19 %
    expect(je.get(8)).toEqual({ BER: 7_600, PV: 0, LEHRE: 0 });
    // Dezember ohne Abzug der Sondervorauszahlung: 100,07 € Beratung, Privatnutzung 76 € und 121,60 €. Die Rechnung hat auf 544,56 €
    // zusammen 103,47 € Steuer; einzeln gerundet sind es 84,45 € und 19,01 €, der fehlende Cent geht an die größere Zeile
    expect(je.get(12)).toEqual({ BER: 1_901 + 7_600 + 12_160, PV: 8_446, LEHRE: 0 });
    await vergleicheJahr(2026, MONATE, je);
  });

  it("SKR04, Ist, vierteljährlich: Teilzahlungen im Zeitraum der Zahlung, jeder Monat und jedes Quartal wie im ganzen Bericht", async () => {
    await firma("SKR04", "ist", [[2026, "vierteljaehrlich"]]);
    await buchungen(2026);
    await entnahmen(2026);
    const je = await vergleiche(2026);
    expect(je.get(1)).toEqual({ BER: 6_333, PV: 0, LEHRE: 0 });
    // Je Betrieb Zahlungen und Vorsteuer in beiden Richtungen, sonst wäre die Gleichheit leer
    expect(je.get(42)!.PV).toBeLessThan(0);
    expect(je.get(44)!.PV).toBeGreaterThan(0);
    expect(je.get(41)!.LEHRE).toBeGreaterThan(0);
    await vergleicheJahr(2026, QUARTALE, je);
  });

  it.each(["SKR03", "SKR04"] as const)(
    "%s: Erwerb und § 13b ohne Vorsteuerabzug stehen beim Betrieb als Zahllast, mit Abzug heben sie sich auf",
    async (kr) => {
      await firma(kr, "soll", [[2026, "monatlich"]]);
      await sql`update betriebe set ohne_vorsteuerabzug = true where id = ${betriebe.LEHRE}`;
      for (const k of ["LEHRE", "PV"] as const) {
        await beleg("2026-05-17", [[k, 45_455]], "ig_erwerb");
        await beleg("2026-05-31", [[k, 10_000]], "eu");
      }
      const je = await vergleiche(2026);
      // Von Hand: 454,55 € und 100 € zu 19 %
      expect(je.get(5)).toEqual({ BER: 0, PV: 0, LEHRE: 8_636 + 1_900 });
      await vergleicheJahr(2026, MONATE, je);
    },
  );

  it("Wechsel der Versteuerung: 2025 nach Ist und vierteljährlich, 2026 nach Soll und monatlich, mit Zahlungen auf Rechnungen von 2025", async () => {
    await firma("SKR03", "ist", [
      [2025, "vierteljaehrlich"],
      [2026, "monatlich"],
    ]);
    const offen = await buchungen(2025);
    await sql`update company set versteuerung = 'soll'`;
    await bank.allocate(actor, { kind: "invoice", transactionId: await umsatz("2026-01-02", 34_802), invoiceId: offen.id, amount: 34_802 });
    await rechnung("2026-01-15", [["PV", 100_000, 1900]]);
    await rechnung("2026-02-28", [["LEHRE", 55_555, 1900]], [["2026-04-01", 66_110]]);
    expect([await firmendaten.versteuerungForYear(2025), await firmendaten.versteuerungForYear(2026)]).toEqual(["ist", "soll"]);
    const vorher = await vergleiche(2025);
    const nachher = await vergleiche(2026);
    // Dezember 2025 nach Ist mit einem Teil bezahlt, der Rest im Januar 2026 mit seiner Steuer
    expect(vorher.get(12)!.PV).toBeGreaterThan(0);
    expect(vorher.get(12)!.PV).toBeLessThan(8_445);
    expect(nachher.get(1)!.PV).toBeGreaterThan(19_000);
    expect(nachher.get(1)!.BER).toBeGreaterThan(0);
    expect(nachher.get(4)!.LEHRE).toBe(0);
    await vergleicheJahr(2025, QUARTALE, vorher);
    await vergleicheJahr(2026, MONATE, nachher);
  });
});
