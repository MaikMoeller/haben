import { bwaZeitraum, istPlanbar, planForm01, planForm43, planWerte, WIRTSCHAFTSJAHR_KALENDERJAHR, type PlanZeile } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import type { AssetInput } from "../buchhaltung/assets.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

const uhr = vi.hoisted(() => ({ heute: "2027-02-15" }));
vi.mock("../../today.ts", () => ({ today: () => uhr.heute }));

/*
 * Vorbelegung des Plans aus dem Ist (#1611): Laufendes und Einmaliges ergeben zusammen Monat für Monat die BWA des Basisjahres.
 * Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Vorbelegung des Plans (Postgres, #1611)", () => {
  let sql: postgres.Sql;
  let auswertungen: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let belege: typeof import("../belege/documents.ts");
  let buchhaltung: typeof import("../buchhaltung/manual.ts");
  let assets: typeof import("../buchhaltung/assets.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  const actor = "test-user";
  const VORGABEN = { verteilung: "saisonal", regler: 0, reglerJeKostenart: {} } as const;
  const zaehler = { beleg: 0 };

  beforeAll(async () => {
    sql = await setupTestDb();
    auswertungen = await import("./index.ts");
    bank = await import("../bank/index.ts");
    belege = await import("../belege/documents.ts");
    buchhaltung = await import("../buchhaltung/manual.ts");
    assets = await import("../buchhaltung/assets.ts");
    rechnungen = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(() => {
    uhr.heute = "2027-02-15";
  });

  async function reset(versteuerung: "ist" | "soll", kontenrahmen: "SKR03" | "SKR04", rechtsform = "einzelunternehmen") {
    await leeren(
      sql,
    )`truncate trip_log_postings, trips, vehicles, leased_vehicles, accounting_transitions, year_closings, business_plan_values, business_plans, own_accounts, document_settlements, asset_depreciations, assets, pauschalen, allocations, bank_transactions, bank_imports,
      bank_accounts, cash_entries, write_offs, journal_lines, journal_entries, document_splits, document_amounts, documents, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, rechtsform)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, ${rechtsform})`;
  }

  /** Rechnung an einen neuen Kunden, vom Geschäftskonto am selben Tag bezahlt */
  async function rechnung(datum: string, netto: number, kunde: string) {
    const kontakt = {
      kundennummer: "",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "a@b.example",
      ustId: "",
      iban: "",
      leitwegId: "",
    };
    const { id: contactId } = await contacts.createContact(actor, { ...kontakt, name: kunde, defaultFormat: null });
    const entwurf = await rechnungen.createDraft(actor, {
      ...{ contactId, issueDate: datum, serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "" },
      lines: [{ description: "Leistung", quantity: 1000, unit: "Psch.", unitPrice: netto, taxRate: 1900 }],
    });
    const { id, number } = await rechnungen.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    const brutto = Math.round(netto * 1.19);
    const transactionId = await umsatz(datum, brutto, `RE ${number}`);
    await bank.allocate(actor, { kind: "invoice", transactionId, invoiceId: id, amount: brutto });
  }

  async function umsatz(datum: string, betrag: number, zweck: string) {
    const [konto] = await sql`insert into bank_accounts (name, iban) values ('Geschäftskonto', 'DE12120300001234567890')
      on conflict (iban) do update set name = excluded.name returning id`;
    const schluessel = crypto.randomUUID();
    const [quelle] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'a.csv', ${schluessel.replaceAll("-", "").repeat(2)}, 'swan', 1, 0) returning id`;
    const [tx] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      values (${konto!.id}, ${quelle!.id}, ${datum}, ${betrag}, 'Testkunde', ${zweck}, ${schluessel}) returning id`;
    return tx!.id as string;
  }

  /** Privat bezahlter Beleg: zählt in EÜR und Bilanz am selben Tag */
  async function beleg(
    datum: string,
    netto: number,
    lieferant: string,
    category: "miete" | "werbung" | "bewirtung" | "versicherung",
    payment: "privat" | "bank" = "privat",
    supplierContactId: string | null = null,
  ) {
    zaehler.beleg++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, zaehler.beleg % 256, Math.floor(zaehler.beleg / 256), 16]);
    const { id } = await belege.uploadDocument(actor, { bytes, filename: `p${zaehler.beleg}.jpg` });
    await belege.updateDocument(
      actor,
      id,
      mitKontierung({
        ...{ supplierName: lieferant, supplierUstId: "", supplierContactId, invoiceNumber: `P${zaehler.beleg}`, documentDate: datum, dueDate: null },
        ...{ category, payment, note: "", privateShare: 0, reverseCharge: null },
        amounts: [{ taxRate: 1900, net: netto, tax: Math.round(netto * 0.19) }],
      }),
    );
    await belege.bookDocument(actor, id);
    return id;
  }

  const maschine = {
    ...{ name: "Drehbank", kind: "sonstiges", acquisitionDate: "2025-01-10", cost: 600_000, method: "linear", usefulLifeMonths: 120, note: "" },
    ...{ openingDate: "2026-01-01", openingBookValue: 540_000, disposalDate: "2026-07-15", disposalWithdrawal: null },
  };

  const jahreswert = (zeile: PlanZeile) => zeile.betraege.reduce<number>((s, b) => s + (b ?? 0), 0);
  const kurz = (zeilen: readonly PlanZeile[]) =>
    zeilen.map((z) => `${z.kostenart} ${z.bezeichnung || "–"} ${z.ausgenommen ? "einmalig" : "laufend"} ${jahreswert(z)}`).sort();

  /** Alle Zeilen mit ihrer Basis, Einmaliges eingeschlossen, gegen die BWA jedes Monats von 2026 */
  async function gleichBwa(zeilen: readonly PlanZeile[], form: "form43" | "form01") {
    const monate = Array.from({ length: 12 }, (_, i) => `2027-${String(i + 1).padStart(2, "0")}-01`);
    const werte = planWerte(
      zeilen.map((z) => ({ ...z, betraege: z.basis!, ausgenommen: null })),
      monate,
    );
    const plan = form === "form43" ? planForm43 : planForm01;
    for (const monat of monate) {
      const { zeilen: ist } = await auswertungen.bwaBericht(bwaZeitraum("monat", 2026, Number(monat.slice(5, 7)), WIRTSCHAFTSJAHR_KALENDERJAHR), "keiner");
      const planwerte = plan(werte, { von: monat, bis: monat }) as Readonly<Record<string, number>>;
      for (const { key, betrag } of ist.filter((z) => z.art === "zeile" && istPlanbar(form, z.key))) {
        // Der Buchwert der Abgänge hat in Form 43 eine eigene Zeile, im Plan steht er beim neutralen Aufwand
        const abgang = key === "sonstigeAufwendungen" ? ist.find((z) => z.key === "buchwertAnlagenabgang")!.betrag : 0;
        expect(planwerte[key], `${monat} ${key}`).toBe(betrag + abgang);
      }
    }
  }

  async function geschaeftsjahr() {
    for (const monat of ["01", "03", "05", "07", "09", "11"]) {
      await rechnung(`2026-${monat}-10`, 100_000, `Kunde ${monat}`);
      await beleg(`2026-${monat}-03`, 80_000, "Hafen Immobilien", "miete");
      await beleg(`2026-${monat}-04`, 2_500, "Plakat & Co", "werbung");
    }
    await beleg("2026-02-05", 5_000, "Gasthaus Krone", "bewirtung");
    await beleg("2026-05-20", 90_000, "Messe Nord", "werbung");
    // Nicht in der Basis
    await beleg("2027-01-05", 70_000, "Messe Nord", "werbung");
    await assets.createAsset(actor, maschine as unknown as AssetInput);
  }

  for (const [kontenrahmen, versteuerung, rechtsform, form] of [
    ["SKR03", "ist", "einzelunternehmen", "form43"],
    ["SKR04", "soll", "einzelunternehmen", "form43"],
    ["SKR03", "soll", "gmbh", "form01"],
    ["SKR04", "ist", "gmbh", "form01"],
  ] as const) {
    it(`Laufendes und Einmaliges ergeben die BWA des Vorjahres (${rechtsform}, ${kontenrahmen}, ${versteuerung})`, async () => {
      await reset(versteuerung, kontenrahmen, rechtsform);
      await geschaeftsjahr();
      const pruefen = async () => {
        const { basis, zeilen, andereGewinnermittlung } = await auswertungen.planVorschlagen(2027, VORGABEN);
        expect(basis).toEqual({ von: "2026-01-01", bis: "2026-12-31", art: "vorjahr" });
        expect(andereGewinnermittlung).toBe(false);
        expect(kurz(zeilen)).toEqual([
          // Verkauft: Die Abschreibung läuft im Planjahr nicht weiter
          "abschreibungen Drehbank einmalig 35000",
          "erloese – laufend 600000",
          "neutralAufwand Drehbank einmalig 505000",
          "raum – laufend 480000",
          "werbeReise Messe Nord einmalig 90000",
          "werbeReise – laufend 20000",
        ]);
        await gleichBwa(zeilen, form);
        return zeilen;
      };
      const zeilen = await pruefen();
      // Nach dem Buchen der AfA stehen AfA und Restbuchwert im Journal statt im Plan der Anlage
      await assets.bookDepreciation(actor, 2026, "2027-02-15");
      expect(await pruefen()).toEqual(zeilen);
      // Der Vorschlag lässt sich so speichern
      const { basis } = await auswertungen.planVorschlagen(2027, VORGABEN);
      await auswertungen.planAnlegen(actor, 2027, { ...VORGABEN, basis: basis!, zeilen });
      expect(kurz((await auswertungen.planLaden(2027))!.zeilen)).toEqual(kurz(zeilen));
    }, 60_000);
  }

  it("ein Lieferant ohne Kontakt zählt über alle seine Belege als einer, unabhängig von der Schreibweise", async () => {
    await reset("ist", "SKR03");
    await beleg("2026-01-05", 10_000, "Plakat & Co", "werbung");
    const erster = await beleg("2026-06-05", 30_000, "Messe Nord", "werbung");
    await beleg("2026-06-20", 30_000, "MESSE NORD ", "werbung");
    const { zeilen } = await auswertungen.planVorschlagen(2027, VORGABEN);
    expect(zeilen.filter((z) => z.ausgenommen).map((z) => [z.bezeichnung, z.herkunftId, jahreswert(z)])).toEqual([["Messe Nord", erster, 60_000]]);
  });

  it("GmbH: Ergebnisverwendung und Bilanzkonten zählen nicht, Zinsen und Neutrales getrennt", async () => {
    await reset("soll", "SKR04", "gmbh");
    const buche = (date: string, soll: string, haben: string, betrag: number) =>
      buchhaltung.createManualEntry(
        actor,
        {
          date,
          description: "Umbuchung",
          lines: [
            { account: soll, debit: betrag, credit: 0 },
            { account: haben, debit: 0, credit: betrag },
          ],
        },
        "2099-12-31",
      );
    await buche("2026-01-02", "7300", "3510", 4_000);
    await buche("2026-05-02", "6930", "3510", 5_000);
    const { zeilen } = await auswertungen.planVorschlagen(2027, VORGABEN);
    expect(kurz(zeilen)).toEqual(["neutralAufwand – einmalig 5000", "zinsaufwand – laufend 4000"]);
  });

  async function privatanteilJanuar2026() {
    const fahrtenbuch = await import("../fahrtenbuch/index.ts");
    const vehicle = { name: "Kombi", licensePlate: "XX-HB 123", assignment: "betrieblich", assetId: null, leasedVehicleId: null } as const;
    const { id: vehicleId } = await fahrtenbuch.createVehicle(actor, vehicle);
    const day = "2026-01-10";
    await fahrtenbuch.createTrip(actor, { kind: "privat", vehicleId, startDate: day, endDate: day, startKm: 0, endKm: 100 }, uhr.heute);
    const costs = { runningWithVat: 10_000, runningWithoutVat: 0, leasingWithVat: 0, leasingWithoutVat: 0 };
    await fahrtenbuch.bookPrivateUse(actor, { vehicleId, year: 2026, month: 1, costs, costShare: 10_000, inputVat: false, note: "Kontenliste" }, uhr.heute);
  }

  it("Buchungen aus dem Anlagenverzeichnis und dem Fahrtenbuch sind kein Beginn: Der Vorschlag bleibt danach derselbe", async () => {
    await reset("ist", "SKR03");
    await assets.createAsset(actor, { ...maschine, openingDate: "2025-02-01", openingBookValue: 595_000, disposalDate: null } as unknown as AssetInput);
    for (const monat of ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01"])
      await beleg(`${monat}-03`, 80_000, "Hafen Immobilien", "miete");
    const pruefen = async () => {
      const { basis, zeilen } = await auswertungen.planVorschlagen(2027, VORGABEN);
      expect(basis).toEqual({ von: "2026-07-01", bis: "2027-01-31", art: "letzteMonate" });
      expect(kurz(zeilen).filter((z) => z.startsWith("raum"))).toEqual(["raum – laufend 960000"]);
    };
    await pruefen();
    for (const jahr of [2025, 2026]) await assets.bookDepreciation(actor, jahr, uhr.heute);
    await pruefen();
    await privatanteilJanuar2026();
    await pruefen();
  });

  it("derselbe Lieferant mit und ohne Kontakt zählt als einer, wie in „Warum?“", async () => {
    await reset("ist", "SKR03");
    for (const monat of ["01", "03", "05", "07", "09", "11"]) await beleg(`2026-${monat}-04`, 10_000, `Plakat ${monat}`, "werbung");
    await beleg("2026-01-05", 80_000, "Messe Nord", "werbung");
    // Der Kontakt entsteht erst danach; der gebuchte Beleg bleibt, wie er ist
    const { id } = await contacts.createContact(actor, {
      ...{ kundennummer: "", strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE", email: "a@b.example", ustId: "", iban: "", leitwegId: "" },
      ...{ name: "Messe Nord", isSupplier: true, defaultFormat: null },
    });
    await beleg("2026-01-06", 5_000, "Messe Nord", "werbung", "privat", id);
    const einmalig = async () =>
      (await auswertungen.planVorschlagen(2027, VORGABEN)).zeilen.filter((z) => z.ausgenommen).map((z) => [z.herkunftId, z.bezeichnung, jahreswert(z)]);
    expect(await einmalig()).toEqual([[id, "Messe Nord", 85_000]]);
    // Ein zweiter Monat, also nichts Einmaliges mehr
    await beleg("2026-06-05", 40_000, "Messe Nord", "werbung", "privat", id);
    expect(await einmalig()).toEqual([]);
  });

  async function wechselZurBilanz2027() {
    await sql`insert into year_closings (year) values (2026)`;
    const { bilanzEntwurf, bilanzFestschreiben } = await import("../gewinnermittlung/index.ts");
    const einstieg = { year: 2027, kind: "wechsel" } as const;
    const { stand } = await bilanzEntwurf(einstieg, uhr.heute);
    await bilanzFestschreiben(actor, { ...einstieg, stand, balances: [], corrections: [], bestaetigt: true }, uhr.heute);
  }

  it("Wechsel zur Bilanz in der Basis: Zwei Lieferanten ohne Kontakt bleiben zwei, auch über die Teile", async () => {
    await reset("soll", "SKR03");
    uhr.heute = "2027-07-01";
    await beleg("2026-08-05", 60_000, "Messe Nord", "werbung");
    await wechselZurBilanz2027();
    await beleg("2027-03-05", 50_000, "Druckerei Süd", "werbung");
    const { zeilen } = await auswertungen.planVorschlagen(2028, VORGABEN);
    expect(kurz(zeilen)).toEqual(["werbeReise Druckerei Süd einmalig 50000", "werbeReise Messe Nord einmalig 60000"]);
  });

  it("die Privatnutzung eines Leasingwagens ist kein Beginn: Der Vorschlag bleibt nach dem Buchen derselbe", async () => {
    await reset("ist", "SKR03");
    const { createLeasedVehicle } = await import("../buchhaltung/leased-vehicles.ts");
    await createLeasedVehicle(actor, {
      ...{ name: "Leasingwagen", listPrice: 8_000_000, drive: "elektro", rate: 25, vat: true },
      ...{ leaseStart: "2026-01-01", openingDate: null, leaseEnd: null, note: "" },
    });
    for (const monat of ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01"])
      await beleg(`${monat}-03`, 80_000, "Hafen Immobilien", "miete");
    const pruefen = async () => {
      const { basis, zeilen } = await auswertungen.planVorschlagen(2027, VORGABEN);
      expect([basis?.von, ...kurz(zeilen).filter((z) => z.startsWith("raum"))]).toEqual(["2026-07-01", "raum – laufend 960000"]);
    };
    await pruefen();
    await assets.bookDepreciation(actor, 2026, uhr.heute);
    await pruefen();
  });

  /** Buchung am Formular vorbei, für Herkünfte, die sonst nur aus einem Import oder einer Fremdwährung entstehen */
  async function buchung(
    date: string,
    sourceType: "eroeffnung" | "manuell" | "allocation",
    [soll, haben, betrag]: [string, string, number],
    sourceId: string = crypto.randomUUID(),
  ) {
    const { withActor } = await import("../../db/actor.ts");
    const ledger = await import("../buchhaltung/ledger.ts");
    const lines = [
      { account: soll, debit: betrag, credit: 0, taxCode: null },
      { account: haben, debit: 0, credit: betrag, taxCode: null },
    ];
    await withActor(actor, async (tx) => ledger.post(tx, await ledger.openBooks(tx), { date, description: "Buchung", sourceType, sourceId, lines }));
  }

  it("GmbH: Skonto und Zahlungsdifferenzen zählen beim Kunden bzw. Lieferanten", async () => {
    await reset("soll", "SKR03", "gmbh");
    await rechnung("2026-04-10", 100_000, "Nordwerk");
    const [zahlung] = await sql`select id, invoice_id from allocations`;
    await buchung("2026-04-10", "allocation", ["8736", "1360", 2_000], zahlung!.id as string);
    const messe = await beleg("2026-05-20", 90_000, "Messe Nord", "werbung", "bank");
    await bank.writeOff(actor, { kind: "skontoErhalten", documentId: messe, date: "2026-05-28", amount: -2_142 });
    const { zeilen } = await auswertungen.planVorschlagen(2027, VORGABEN);
    await gleichBwa(zeilen, "form01");
    expect(kurz(zeilen).filter((z) => /Nordwerk|erloese/.test(z))).toEqual(["erloese Nordwerk einmalig 98000"]);
  });

  it("GmbH: Saldenvorträge und Konten außerhalb der BWA zählen nicht, ein eigenes Konto bei seiner Kategorie", async () => {
    await reset("soll", "SKR03", "gmbh");
    // Ein Saldenvortrag ist auch kein Beginn: Die Basis fängt mit der ersten echten Buchung an
    await buchung("2025-12-31", "eroeffnung", ["4210", "9000", 70_000]);
    await buchung("2026-04-01", "eroeffnung", ["4210", "9000", 70_000]);
    await buchung("2026-04-01", "manuell", ["5000", "0730", 3_000]);
    const { createOwnAccount } = await import("../eigene-konten/index.ts");
    await createOwnAccount(actor, { account: "4999", name: "Lagerfläche", parentCategory: "miete" });
    await buchung("2026-06-01", "manuell", ["4999", "0730", 40_000]);
    const { basis, zeilen } = await auswertungen.planVorschlagen(2027, VORGABEN);
    expect(basis).toEqual({ von: "2026-04-01", bis: "2027-01-31", art: "letzteMonate" });
    expect(zeilen.map((z) => [z.kostenart, z.basis![3], z.basis![5]])).toEqual([["raum", 0, 40_000]]);
  });

  it("Vorjahr nicht voll: die letzten zwölf vollen Monate, höchstens ab der ersten Buchung; ohne vollen Monat leer", async () => {
    await reset("ist", "SKR03");
    expect(await auswertungen.planVorschlagen(2027, VORGABEN)).toEqual({ basis: null, zeilen: [], andereGewinnermittlung: false });
    await beleg("2026-10-05", 80_000, "Hafen Immobilien", "miete");
    await beleg("2026-12-05", 80_000, "Hafen Immobilien", "miete");
    await beleg("2027-02-01", 80_000, "Hafen Immobilien", "miete");
    const { basis, zeilen } = await auswertungen.planVorschlagen(2027, VORGABEN);
    expect(basis).toEqual({ von: "2026-10-01", bis: "2027-01-31", art: "letzteMonate" });
    // 1.600 € in vier Monaten: aufs Jahr 4.800 €
    expect(kurz(zeilen)).toEqual(["raum – laufend 480000"]);
  });

  it("Wechsel zur Bilanz in der Basis: jeder Teil nach seiner Gewinnermittlung, mit Hinweis", async () => {
    await reset("soll", "SKR03");
    uhr.heute = "2027-07-01";
    await beleg("2026-08-05", 60_000, "Hafen Immobilien", "miete");
    await wechselZurBilanz2027();
    await beleg("2027-03-05", 60_000, "Hafen Immobilien", "miete");
    const { basis, zeilen, andereGewinnermittlung } = await auswertungen.planVorschlagen(2028, VORGABEN);
    expect(basis).toEqual({ von: "2026-08-01", bis: "2027-06-30", art: "letzteMonate" });
    expect(andereGewinnermittlung).toBe(true);
    expect(zeilen).toHaveLength(1);
    expect([zeilen[0]!.basis![2], zeilen[0]!.basis![7]]).toEqual([60_000, 60_000]);
  });

  it("nur für das letzte, laufende und nächste Wirtschaftsjahr", async () => {
    await reset("ist", "SKR03");
    await expect(auswertungen.planVorschlagen(2029, VORGABEN)).rejects.toThrow("nur für das letzte, das laufende und das nächste");
  });
});
