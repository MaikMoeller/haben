import { bwaZeitraum, form01KostenartZeile, WIRTSCHAFTSJAHR_KALENDERJAHR, type PlanZeile } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import type { DauerbelegInput } from "../belege/dauerbelege.ts";
import type { AssetInput } from "../buchhaltung/assets.ts";
import type { RecurringInput } from "../rechnungen/recurring.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

const uhr = vi.hoisted(() => ({ heute: "2027-01-20" }));
vi.mock("../../today.ts", () => ({ today: () => uhr.heute }));

/*
 * Bekanntes im Plan (#1611): Dauerbelege, wiederkehrende Rechnungen, AfA und Darlehenszinsen ersetzen ihre Beträge des
 * Vorjahres. Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Bekannte Quellen des Plans (Postgres, #1611)", () => {
  let sql: postgres.Sql;
  let auswertungen: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let documents: typeof import("../belege/documents.ts");
  let dauer: typeof import("../belege/dauerbelege.ts");
  let lauf: typeof import("../belege/dauerbelege-lauf.ts");
  let assets: typeof import("../buchhaltung/assets.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let recurring: typeof import("../rechnungen/recurring.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  const actor = "test-user";
  const VORGABEN = { verteilung: "saisonal", regler: 0, reglerJeKostenart: {} } as const;
  const MONATE = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
  const zaehler = { beleg: 0 };

  beforeAll(async () => {
    sql = await setupTestDb();
    auswertungen = await import("./index.ts");
    bank = await import("../bank/index.ts");
    documents = await import("../belege/documents.ts");
    dauer = await import("../belege/dauerbelege.ts");
    lauf = await import("../belege/dauerbelege-lauf.ts");
    assets = await import("../buchhaltung/assets.ts");
    rechnungen = await import("../rechnungen/index.ts");
    recurring = await import("../rechnungen/recurring.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(() => {
    uhr.heute = "2027-01-20";
  });

  async function reset({ versteuerung = "ist", kontenrahmen = "SKR03", rechtsform = "einzelunternehmen", kleinunternehmer = false, beginn = 1 } = {}) {
    await leeren(
      sql,
    )`truncate business_plan_values, business_plans, accounting_transitions, year_closings, own_accounts, document_settlements, asset_depreciations, assets, allocations, loans,
      bank_transactions, bank_imports, bank_accounts, write_offs, journal_lines, journal_entries, document_splits, document_amounts, documents,
      recurring_documents, invoice_lines, invoices, recurring_invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   rechtsform, kleinunternehmer, wirtschaftsjahr_beginn)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, ${rechtsform}, ${kleinunternehmer}, ${beginn})`;
  }

  const datei = (inhalt: string) => ({ bytes: new TextEncoder().encode(`%PDF-1.4\n% ${inhalt}\n%%EOF\n`), filename: `${inhalt}.pdf` });

  const vertrag = (extra: Partial<DauerbelegInput> = {}) =>
    dauer.createDauerbeleg(
      actor,
      {
        ...{ name: "Büromiete", supplierName: "Hafen Immobilien", payment: "privat", taxShown: true, recurrence: "P1M", nextDate: "2026-10-03", endDate: null },
        amounts: [{ taxRate: 1900, net: 82_050, tax: 15_590, category: "miete" }],
        ...extra,
      } as DauerbelegInput,
      datei("Mietvertrag"),
    );

  /** Der Lauf legt die Belege bis heute an, danach sind alle gebucht */
  async function laufUndBuchen() {
    await lauf.runDueDauerbelege(uhr.heute);
    for (const { id } of await sql`select id from documents where status = 'neu' order by document_date`) await documents.bookDocument(actor, id as string);
  }

  async function beleg(datum: string, netto: number, lieferant: string, category: "miete" | "werbung" = "miete") {
    const { id } = await documents.uploadDocument(actor, datei(`Beleg ${++zaehler.beleg}`));
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        ...{ supplierName: lieferant, supplierUstId: "", supplierContactId: null, invoiceNumber: `P${zaehler.beleg}`, documentDate: datum, dueDate: null },
        ...{ category, payment: "privat", note: "", privateShare: 0, reverseCharge: null },
        amounts: [{ taxRate: 1900, net: netto, tax: Math.round(netto * 0.19) }],
      }),
    );
    await documents.bookDocument(actor, id);
  }

  async function umsatz(datum: string, betrag: number, gegenpartei = "Testbank", iban: string | null = null) {
    const [konto] = await sql`insert into bank_accounts (name, iban) values ('Geschäftskonto', 'DE12120300001234567890')
      on conflict (iban) do update set name = excluded.name returning id`;
    const schluessel = crypto.randomUUID();
    const [quelle] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'a.csv', ${schluessel.replaceAll("-", "").repeat(2)}, 'swan', 1, 0) returning id`;
    const [tx] =
      await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, counterparty_iban, purpose, dedup_hash)
      values (${konto!.id}, ${quelle!.id}, ${datum}, ${betrag}, ${gegenpartei}, ${iban}, 'Zahlung', ${schluessel}) returning id`;
    return tx!.id as string;
  }

  async function wartung(extra: Partial<RecurringInput> = {}) {
    const { id: contactId } = await contacts.createContact(actor, {
      ...{ kundennummer: "", name: "Nordwerk", strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE", email: "a@b.example" },
      ...{ ustId: "", iban: "", leitwegId: "", defaultFormat: null },
    });
    return recurring.createRecurring(actor, {
      ...{ name: "Wartung", active: true, contactId, format: "zugferd", paymentTermDays: 14, note: "", taxTreatment: "regulaer", exemptionReason: "" },
      lines: [{ description: "Wartung", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }],
      ...{ recurrence: "P3M", nextDate: "2026-03-10", endDate: null, servicePeriod: "keiner", mode: "entwurf" },
      ...extra,
    } as RecurringInput);
  }

  /** Rechnungen der Vorlagen bis heute, festgeschrieben und am Rechnungstag bezahlt */
  async function rechnungslauf() {
    await recurring.runDueRecurring(uhr.heute, kleinunternehmerStand);
    for (const r of await sql`select id, issue_date::text as datum, gross from invoices where status = 'draft' order by issue_date`) {
      await rechnungen.finalizeInvoice(actor, r.id as string, kleinunternehmerStand);
      await bank.allocate(actor, {
        kind: "invoice",
        transactionId: await umsatz(r.datum as string, Number(r.gross)),
        invoiceId: r.id as string,
        amount: Number(r.gross),
      });
    }
  }

  async function darlehen(openingBalance = 9_000_000) {
    const loanId = await bank.createLoan(actor, {
      ...{ name: "Hausbank", lender: "bank", term: "bis5", purpose: "betrieb", openingBalance, openingDate: "2025-12-31" },
    });
    for (const [monat, zins] of [
      ["10", 9_000],
      ["11", 8_000],
      ["12", 8_000],
    ] as const) {
      const transactionId = await umsatz(`2026-${monat}-15`, -50_000 - zins);
      await bank.allocateSplit(actor, {
        transactionId,
        parts: [
          { kind: "darlehen", amount: -50_000, darlehen: { loanId, part: "tilgung" } },
          { kind: "darlehen", amount: -zins, darlehen: { loanId, part: "zins" } },
        ],
      });
    }
    return loanId;
  }

  const anlage = (extra: Record<string, unknown> = {}) =>
    assets.createAsset(actor, {
      ...{ name: "Drehbank", kind: "sonstiges", acquisitionDate: "2026-07-10", cost: 600_000, method: "linear", usefulLifeMonths: 120, note: "" },
      ...{ openingDate: null, openingBookValue: null, disposalDate: null, disposalWithdrawal: null },
      ...extra,
    } as unknown as AssetInput);

  const summe = (betraege: readonly (number | null)[]) => betraege.reduce<number>((s, b) => s + (b ?? 0), 0);
  const kurz = (zeilen: readonly PlanZeile[]) =>
    zeilen.map((z) => [z.kostenart, z.herkunft, z.bezeichnung, z.ausgenommen, summe(z.betraege)].filter((x) => x !== null && x !== "").join(" "));
  const vorschlag = async (jahr = 2027) => (await auswertungen.planVorschlagen(jahr, VORGABEN)).zeilen;

  for (const [kontenrahmen, versteuerung, rechtsform] of [
    ["SKR03", "ist", "einzelunternehmen"],
    ["SKR04", "soll", "einzelunternehmen"],
    ["SKR03", "soll", "gmbh"],
    ["SKR04", "ist", "gmbh"],
  ] as const) {
    it(`alle vier Quellen ersetzen ihr Vorjahr, auch Belege von vor der Vorlage (${rechtsform}, ${kontenrahmen}, ${versteuerung})`, async () => {
      await reset({ kontenrahmen, versteuerung, rechtsform });
      for (const monat of MONATE.slice(0, 9)) await beleg(`2026-${monat}-03`, 80_000, "Hafen Immobilien");
      for (const monat of MONATE) await beleg(`2026-${monat}-20`, 5_000, "Lagerbox");
      const { id: vertragId } = await vertrag();
      await laufUndBuchen();
      const { id: vorlageId } = await wartung();
      await rechnungslauf();
      const loanId = await darlehen();
      const drehbank = await anlage();
      const zeilen = await vorschlag();
      expect(kurz(zeilen)).toEqual([
        "erloese wiederkehrend Wartung 200000",
        "raum vorjahr 60000",
        "raum dauerbeleg Büromiete 984600",
        "abschreibungen afa Drehbank 60000",
        "zinsaufwand darlehen Hausbank 96000",
      ]);
      expect(zeilen.map((z) => z.herkunftId)).toEqual([vorlageId, null, vertragId, (drehbank as { id: string }).id, loanId]);
      expect(zeilen.find((z) => z.herkunft === "afa")!.betraege).toEqual(MONATE.map(() => 5_000));
      // In der EÜR kommt das Geld 14 Tage später, am 24. des Rechnungsmonats
      expect(zeilen[0]!.betraege.flatMap((b, i) => (b ? [i + 1] : []))).toEqual([3, 6, 9, 12]);
      // Der Vorschlag lässt sich so speichern und nach dem Buchen der AfA bleibt er gleich
      await assets.bookDepreciation(actor, 2026, uhr.heute);
      expect(await vorschlag()).toEqual(zeilen);
      await auswertungen.planAnlegen(actor, 2027, { ...VORGABEN, basis: { von: "2026-01-01", bis: "2026-12-31" }, zeilen });
      expect(kurz((await auswertungen.planLaden(2027))!.zeilen).sort()).toEqual(kurz(zeilen).sort());
    }, 90_000);
  }

  it("beendete und pausierte Vorlagen, getilgtes Darlehen und verkaufte Anlage: das Vorjahr mit Grund, zählt nicht", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox");
    await vertrag({ nextDate: "2026-07-03", endDate: "2026-12-31" });
    const pausiert = await vertrag({ name: "Stellplatz", supplierName: "Parkhaus", nextDate: "2026-07-03" });
    await laufUndBuchen();
    await sql`update recurring_documents set status = 'pausiert' where id = ${pausiert.id}`;
    const vorlage = await wartung();
    await rechnungslauf();
    await sql`update recurring_invoices set active = false where id = ${vorlage.id}`;
    await darlehen(150_000);
    await anlage({ acquisitionDate: "2025-01-10", openingDate: "2026-01-01", openingBookValue: 540_000, disposalDate: "2026-07-15" });
    const zeilen = await vorschlag();
    expect(kurz(zeilen.filter((z) => z.ausgenommen && z.herkunft !== "vorjahr")).sort()).toEqual([
      "abschreibungen afa Drehbank Anlage abgeschrieben oder ausgeschieden 35000",
      "erloese wiederkehrend Wartung Wiederkehrende Rechnung beendet oder pausiert 200000",
      "raum dauerbeleg Büromiete Dauerbeleg beendet 492300",
      "zinsaufwand darlehen Hausbank Darlehen getilgt 25000",
    ]);
    // Der Termin im Januar liegt vor der Pause und hat seinen Beleg
    expect(kurz(zeilen.filter((z) => z.bezeichnung === "Stellplatz"))).toEqual(["raum dauerbeleg Stellplatz 82050"]);
  }, 60_000);

  it("zusammengefasste Vorlagen (#2462): der angelegte Termin zählt einmal, die Beträge stehen bei der ersten", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox");
    const erste = await wartung({ nextDate: "2027-01-10", recurrence: "P1Y" });
    await recurring.createRecurring(actor, { ...erste, name: "Zusatz" } as RecurringInput);
    await rechnungslauf();
    expect(await sql`select count(*)::int as n from invoices`).toEqual([{ n: 1 }]);
    const zeilen = (await vorschlag()).filter((z) => z.herkunft === "wiederkehrend");
    expect(kurz(zeilen.filter((z) => !z.ausgenommen))).toEqual(["erloese wiederkehrend Wartung 100000"]);
  }, 60_000);

  it("GWG und Computer kommen jedes Jahr neu: Sie bleiben beim Vorjahr", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox");
    await anlage({ name: "Bürostuhl", cost: 60_000, method: "gwg", usefulLifeMonths: null });
    await anlage({ name: "Laptop", kind: "edv", cost: 150_000, method: "digital", usefulLifeMonths: null });
    expect(kurz((await vorschlag()).filter((z) => z.kostenart === "abschreibungen"))).toEqual(["abschreibungen vorjahr 210000"]);
  });

  it("Fälligkeit in der EÜR, Belegdatum in der Bilanz; privat bezahlt zählt immer der Beleg", async () => {
    const jeMonat = async (rechtsform: string, payment: "bank" | "privat") => {
      await reset({ rechtsform });
      await beleg("2026-01-05", 1_000, "Lagerbox");
      await vertrag({ payment, nextDate: "2027-12-15", dueDays: 30, recurrence: "P1Y", startDate: "2020-12-15" });
      return (await vorschlag()).find((z) => z.herkunft === "dauerbeleg")!.betraege.flatMap((b, i) => (b ? [i + 1] : []));
    };
    expect(await jeMonat("einzelunternehmen", "bank")).toEqual([1]);
    expect(await jeMonat("einzelunternehmen", "privat")).toEqual([12]);
    expect(await jeMonat("gmbh", "bank")).toEqual([12]);
  });

  it("Leistungszeitraum: in der Bilanz zählt sein Ende, in der EÜR das Zahlungsziel", async () => {
    const jeMonat = async (rechtsform: string) => {
      await reset({ rechtsform, versteuerung: "soll" });
      await beleg("2026-01-05", 1_000, "Lagerbox");
      await wartung({ nextDate: "2027-02-20", servicePeriod: "vorher" });
      return (await vorschlag()).find((z) => z.herkunft === "wiederkehrend")!.betraege.flatMap((b, i) => (b ? [i + 1] : []));
    };
    expect(await jeMonat("gmbh")).toEqual([1, 4, 7, 10]);
    expect(await jeMonat("einzelunternehmen")).toEqual([3, 6, 9, 12]);
  });

  it("Aufwand wie gebucht: ohne Vorsteuerabzug brutto, Privatanteil und Umsatzsteuer nicht, eigenes Konto nach seiner Kategorie", async () => {
    const jahreswerte = async (kleinunternehmer: boolean, extra: Partial<DauerbelegInput>) => {
      await reset({ kleinunternehmer });
      await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
      await vertrag({ nextDate: "2027-05-03", recurrence: "P1Y", ...extra });
      return kurz((await vorschlag()).filter((z) => z.herkunft === "dauerbeleg"));
    };
    expect(await jahreswerte(true, {})).toEqual(["raum dauerbeleg Büromiete 97640"]);
    expect(await jahreswerte(false, { taxShown: false, amounts: [{ taxRate: 0, net: 97_640, tax: 0, category: "miete" }] })).toEqual([
      "raum dauerbeleg Büromiete 97640",
    ]);
    const key = crypto.randomUUID();
    const geteilt: DauerbelegInput["amounts"] = [
      { taxRate: 1900, net: 6_000, tax: 1_140, category: "miete", key },
      { taxRate: 1900, net: 4_000, tax: 760, category: "privatentnahme", parentKey: key },
      { taxRate: 0, net: 1_500, tax: 0, category: "hardware" },
      { taxRate: 0, net: 700, tax: 0, category: "bewirtung" },
    ];
    expect(await jahreswerte(false, { amounts: geteilt })).toEqual([
      "raum dauerbeleg Büromiete 6000",
      "werbeReise dauerbeleg Büromiete 700",
      "abschreibungen dauerbeleg Büromiete 1500",
    ]);

    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { createOwnAccount } = await import("../eigene-konten/index.ts");
    const ownAccountId = await createOwnAccount(actor, { account: "4999", name: "Lagerfläche", parentCategory: "miete" });
    await vertrag({ nextDate: "2027-05-03", recurrence: "P1Y", amounts: [{ taxRate: 0, net: 9_000, tax: 0, category: "miete", ownAccountId }] });
    expect(kurz((await vorschlag()).filter((z) => z.herkunft === "dauerbeleg"))).toEqual(["raum dauerbeleg Büromiete 9000"]);
  }, 60_000);

  it("ein Storno gehört zur Vorlage seiner Rechnung und bleibt nicht als negativer Rest stehen", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await wartung({ nextDate: "2026-02-10", recurrence: "P1M" });
    await recurring.runDueRecurring("2026-03-20", kleinunternehmerStand);
    const entwuerfe = await sql`select id from invoices order by issue_date`;
    for (const { id } of entwuerfe) await rechnungen.finalizeInvoice(actor, id as string, kleinunternehmerStand);
    await rechnungen.cancelInvoice(actor, entwuerfe[0]!.id as string, "2026-03-20");
    await sql`update recurring_invoices set next_date = '2027-02-10'`;
    expect((await vorschlag()).filter((z) => z.kostenart === "erloese").map((z) => z.herkunft)).toEqual(["wiederkehrend"]);
  });

  it("abweichendes Wirtschaftsjahr: Der Vertrag zählt in seinen Monaten des Wirtschaftsjahres", async () => {
    await reset({ rechtsform: "gmbh", beginn: 7 });
    uhr.heute = "2026-08-10";
    for (const monat of ["2025-07", "2025-10", "2026-01", "2026-04"]) await beleg(`${monat}-05`, 1_000, "Lagerbox");
    await vertrag({ nextDate: "2027-01-03", recurrence: "P3M" });
    const zeile = (await vorschlag()).find((z) => z.herkunft === "dauerbeleg")!;
    // Juli 2026 bis Juni 2027: Januar ist der siebte Monat
    expect(zeile.betraege).toEqual([0, 0, 0, 0, 0, 0, 82_050, 0, 0, 82_050, 0, 0]);
  });

  const zaehlt = (zeilen: readonly PlanZeile[], art: string) => zeilen.filter((z) => z.kostenart === art && !z.ausgenommen);

  it("stornierte und von Hand ersetzte Rechnung einer Vorlage zählt nicht doppelt", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    const v = await wartung({ nextDate: "2026-01-10", recurrence: "P1M" });
    uhr.heute = "2026-12-28";
    await recurring.runDueRecurring(uhr.heute, kleinunternehmerStand);
    for (const { id } of await sql`select id from invoices where status = 'draft' order by issue_date`)
      await rechnungen.finalizeInvoice(actor, id as string, kleinunternehmerStand);
    const [letzte] = await sql`select id from invoices where issue_date = '2026-12-10'`;
    await rechnungen.cancelInvoice(actor, letzte!.id as string, "2026-12-28");
    const [c] = await sql`select contact_id from recurring_invoices where id = ${v.id}`;
    const neu = await rechnungen.createDraft(actor, {
      ...{ contactId: c!.contact_id as string, issueDate: "2026-12-28", serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "" },
      lines: [{ description: "Wartung", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }],
    });
    await rechnungen.finalizeInvoice(actor, neu.id, kleinunternehmerStand);
    uhr.heute = "2027-01-05";
    expect(kurz(zaehlt(await vorschlag(), "erloese"))).toEqual(["erloese wiederkehrend Wartung 600000"]);
  });

  it("pausiert und fortgesetzt: Monate der Pause im laufenden Jahr kosten nichts", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox");
    const { id } = await vertrag({ nextDate: "2027-01-03" });
    uhr.heute = "2027-02-20";
    await laufUndBuchen();
    await dauer.setDauerbelegStatus(actor, id, "pausieren", "2027-02-20");
    uhr.heute = "2027-07-20";
    await dauer.setDauerbelegStatus(actor, id, "fortsetzen", "2027-07-20");
    // Ein anderer Vermieter und ein ganz anderer Betrag sind kein Ersatz
    await beleg("2027-04-05", 82_050, "Lagerhaus Süd");
    await beleg("2027-05-05", 20_000, "Hafen Immobilien");
    const zeile = (await vorschlag()).find((z) => z.herkunft === "dauerbeleg")!;
    expect(zeile.betraege).toEqual([82_050, 82_050, 0, 0, 0, 0, 0, 82_050, 82_050, 82_050, 82_050, 82_050]);
  });

  it("Vorlage alle zwei Jahre ohne Termin im Planjahr: der Betrag des Vorjahres zählt nicht", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    const { id: alt } = await wartung({ nextDate: "2026-03-10", recurrence: "P2Y" });
    await wartung({
      name: "Betreuung",
      nextDate: "2026-01-10",
      recurrence: "P1M",
      lines: [{ description: "B", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }] as never,
    });
    await recurring.runDueRecurring("2027-01-20", kleinunternehmerStand);
    for (const { id } of await sql`select id from invoices where status = 'draft' order by issue_date`)
      await rechnungen.finalizeInvoice(actor, id as string, kleinunternehmerStand);
    expect((await sql`select next_date::text as d from recurring_invoices where id = ${alt}`)[0]!.d).toBe("2028-03-10");
    expect(kurz(zaehlt(await vorschlag(), "erloese"))).toEqual(["erloese wiederkehrend Betreuung 600000"]);
  });

  it("Bilanz, zwei Jahre im Voraus: die Rechnung zählt am Ende der Leistung wie gebucht", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox");
    await wartung({ nextDate: "2025-04-10", recurrence: "P2Y", servicePeriod: "laufend" });
    await recurring.runDueRecurring("2026-12-01", kleinunternehmerStand);
    for (const { id } of await sql`select id from invoices where status = 'draft'`)
      await rechnungen.finalizeInvoice(actor, id as string, kleinunternehmerStand);
    expect((await vorschlag()).find((z) => z.herkunft === "wiederkehrend")?.betraege.flatMap((b, i) => (b ? [i + 1] : []))).toEqual([3]);
  });

  it("stornierter und von Hand ersetzter Beleg eines Dauerbelegs zählt nicht doppelt", async () => {
    await reset();
    await vertrag({ nextDate: "2026-01-03" });
    uhr.heute = "2026-12-20";
    await laufUndBuchen();
    const [d] = await sql`select id from documents where document_date = '2026-12-03'`;
    const { cancelDocument } = await import("../belege/cancellation.ts");
    await cancelDocument(actor, d!.id as string, { reason: "falsche Datei", allocationIds: [] } as never, "2026-12-20");
    await beleg("2026-12-03", 82_050, "Hafen Immobilien");
    uhr.heute = "2027-01-02";
    expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual(["raum dauerbeleg Büromiete 984600"]);
  });

  it("beendet, mit älteren Belegen von vor der Vorlage: der Vertrag zählt nicht weiter", async () => {
    await reset();
    for (const monat of MONATE.slice(0, 9)) await beleg(`2026-${monat}-03`, 82_050, "Hafen Immobilien");
    await vertrag({ endDate: "2026-12-31" });
    await laufUndBuchen();
    expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual([]);
  }, 60_000);

  it("laufendes Jahr: schon angelegte Belege der Vorlage zählen mit ihren Terminen", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    uhr.heute = "2027-04-20";
    await vertrag({ nextDate: "2027-02-03" });
    await laufUndBuchen();
    await sql`update recurring_documents set start_date = null`;
    expect(kurz((await vorschlag()).filter((z) => z.herkunft === "dauerbeleg"))).toEqual([`raum dauerbeleg Büromiete ${11 * 82_050}`]);
  }, 60_000);

  it("laufendes Jahr: Termine seit Vertragsbeginn zählen auch vor dem ersten angelegten Beleg und ganz ohne Beleg", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    uhr.heute = "2027-04-20";
    await vertrag({ nextDate: "2027-03-03" });
    const { id } = await vertrag({ name: "Lager", nextDate: "2027-05-03" });
    await laufUndBuchen();
    await sql`update recurring_documents set start_date = '2027-01-03'`;
    expect((await sql`select count(*)::int as n from documents where recurring_document_id = ${id}`)[0]!.n).toBe(0);
    const zeilen = (await vorschlag()).filter((z) => z.herkunft === "dauerbeleg");
    expect(kurz(zeilen)).toEqual([`raum dauerbeleg Büromiete ${12 * 82_050}`, `raum dauerbeleg Lager ${12 * 82_050}`]);
  }, 60_000);

  it("laufendes Jahr: schon gestellte Rechnungen der Vorlage zählen mit", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    uhr.heute = "2027-07-20";
    await wartung({ nextDate: "2027-02-10" });
    await rechnungslauf();
    expect(kurz((await vorschlag()).filter((z) => z.herkunft === "wiederkehrend"))).toEqual(["erloese wiederkehrend Wartung 200000"]);
  }, 60_000);

  it("Kleinbetragsrechnung: die Vorsteuer ist kein Aufwand", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({
      nextDate: "2027-05-03",
      recurrence: "P1Y",
      taxShown: false,
      kleinbetrag: true,
      amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900, category: "miete" }],
    });
    expect(kurz((await vorschlag()).filter((z) => z.herkunft === "dauerbeleg"))).toEqual(["raum dauerbeleg Büromiete 10000"]);
  }, 60_000);

  it("ohne Vorsteuerabzug zählt der Dauerbeleg brutto", async () => {
    await reset();
    await sql`update company set ohne_vorsteuerabzug = true`;
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-05-03", recurrence: "P1Y" });
    expect(kurz((await vorschlag()).filter((z) => z.herkunft === "dauerbeleg"))).toEqual(["raum dauerbeleg Büromiete 97640"]);
  }, 60_000);

  it("Vorlage mit Bruttopreisen: der Erlös ist netto", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await wartung({
      nextDate: "2027-02-10",
      recurrence: "P1Y",
      priceMode: "brutto",
      lines: [{ description: "W", quantity: 1000, unit: "Psch.", unitPrice: 119_00, taxRate: 1900 }] as never,
    });
    expect(kurz((await vorschlag()).filter((z) => z.herkunft === "wiederkehrend"))).toEqual(["erloese wiederkehrend Wartung 10000"]);
  }, 60_000);

  it("nicht steuerbarer Schadenersatz plant in der Zeile, in der die BWA ihn zeigt", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await wartung({
      nextDate: "2027-02-10",
      recurrence: "P1Y",
      taxTreatment: "nicht_steuerbar",
      exemptionReason: "Schadenersatz",
      lines: [{ description: "W", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 0 }] as never,
    });
    const plan = (await vorschlag()).filter((z) => z.herkunft === "wiederkehrend").map((z) => z.kostenart);
    uhr.heute = "2027-02-28";
    await recurring.runDueRecurring(uhr.heute, kleinunternehmerStand);
    for (const { id } of await sql`select id from invoices where status = 'draft'`)
      await rechnungen.finalizeInvoice(actor, id as string, kleinunternehmerStand);
    const { zeilen } = await auswertungen.bwaBericht(bwaZeitraum("monat", 2027, 2, WIRTSCHAFTSJAHR_KALENDERJAHR), "keiner");
    expect(plan.map((k) => form01KostenartZeile(k))).toEqual(zeilen.filter((z) => z.art === "zeile" && z.betrag !== 0).map((z) => z.key));
  }, 60_000);

  it("Ende mitten im Planjahr: danach kommt nichts mehr", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-02-03", endDate: "2027-05-31" });
    await wartung({ nextDate: "2027-02-10", endDate: "2027-06-30" });
    expect(kurz((await vorschlag()).filter((z) => z.herkunft !== "vorjahr"))).toEqual([
      "erloese wiederkehrend Wartung 100000",
      `raum dauerbeleg Büromiete ${4 * 82_050}`,
    ]);
  }, 60_000);

  it("Vorlage mit Ende vor dem Planjahr, aber noch aktiv: beendet, nicht nur ohne Termin", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await wartung({ endDate: "2026-12-31" });
    await rechnungslauf();
    await sql`update recurring_invoices set active = true, next_date = '2027-03-10'`;
    expect(kurz(await vorschlag())).toEqual(["erloese wiederkehrend Wartung Wiederkehrende Rechnung beendet oder pausiert 200000"]);
  });

  const dauerzeile = async () => (await vorschlag()).find((z) => z.herkunft === "dauerbeleg" && !z.ausgenommen);
  const eingabe = (extra: Partial<DauerbelegInput>) =>
    ({
      ...{ name: "Büromiete", supplierName: "Hafen Immobilien", payment: "privat", taxShown: true, recurrence: "P1M", nextDate: "2027-01-04", endDate: null },
      amounts: [{ taxRate: 1900, net: 82_050, tax: 15_590, category: "miete" }],
      ...extra,
    }) as DauerbelegInput;

  it("Entwurf des Dauerbelegs gelöscht und durch die echte Rechnung ersetzt (jährlich): der Betrag bleibt im Plan", async () => {
    await reset();
    uhr.heute = "2026-01-20";
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2026-01-10", recurrence: "P1Y" });
    await laufUndBuchen();
    uhr.heute = "2027-02-01";
    await lauf.runDueDauerbelege(uhr.heute);
    const [d] = await sql`select id from documents where status = 'neu'`;
    await documents.deleteDocument(actor, d!.id as string);
    await beleg("2027-01-12", 82_050, "Hafen Immobilien");
    expect(kurz((await vorschlag()).filter((z) => z.kostenart === "raum" && !z.ausgenommen))).toEqual(["raum dauerbeleg Büromiete 82050"]);
  }, 60_000);

  it("monatlich, ein Entwurf gelöscht und von Hand ersetzt: zwölf Mieten", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-01-03" });
    uhr.heute = "2027-03-20";
    await lauf.runDueDauerbelege(uhr.heute);
    const [d] = await sql`select id from documents where document_date = '2027-02-03'`;
    await documents.deleteDocument(actor, d!.id as string);
    await laufUndBuchen();
    await beleg("2027-02-05", 82_050, "Hafen Immobilien");
    expect(summe((await dauerzeile())!.betraege)).toBe(12 * 82_050);
  }, 60_000);

  it("alle zwei Wochen, nächster Termin um zwei Tage verschoben: schon angelegte Belege zählen weiter", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await vertrag({ nextDate: "2027-01-04", recurrence: "P2W" });
    uhr.heute = "2027-06-15";
    await laufUndBuchen();
    const vorher = summe((await dauerzeile())!.betraege);
    expect(vorher).toBe(26 * 82_050);
    // Nächster Termin wäre Montag, der 21. Juni; künftig mittwochs
    await dauer.updateDauerbeleg(actor, id, eingabe({ recurrence: "P2W", nextDate: "2027-06-23" }), null);
    expect(summe((await dauerzeile())!.betraege)).toBe(vorher);
  }, 60_000);

  it("nächster Termin im Monat eines angelegten Belegs: der Monat zählt einmal", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await vertrag({ nextDate: "2027-01-04" });
    uhr.heute = "2027-03-10";
    await laufUndBuchen();
    await dauer.updateDauerbeleg(actor, id, eingabe({ nextDate: "2027-03-20" }), null);
    expect(summe((await dauerzeile())!.betraege)).toBe(12 * 82_050);
  }, 60_000);

  it("gelöschter Entwurf, echte Rechnung vom selben Kontakt mit anders geschriebenem Namen: der Betrag bleibt im Plan", async () => {
    await reset();
    uhr.heute = "2026-01-20";
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id: kontakt } = await contacts.createContact(actor, {
      ...{ kundennummer: "", name: "Hafen Immobilien", strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE", email: "a@b.example" },
      ...{ ustId: "", iban: "", leitwegId: "", defaultFormat: null },
    });
    await sql`update contacts set is_supplier = true where id = ${kontakt}`;
    await vertrag({ nextDate: "2026-01-10", recurrence: "P1Y", supplierContactId: kontakt });
    await laufUndBuchen();
    uhr.heute = "2027-02-01";
    await lauf.runDueDauerbelege(uhr.heute);
    const [d] = await sql`select id from documents where status = 'neu'`;
    await documents.deleteDocument(actor, d!.id as string);
    const { id } = await documents.uploadDocument(actor, datei("Echte Rechnung"));
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        ...{
          supplierName: "Hafen Immobilien GmbH",
          supplierUstId: "",
          supplierContactId: kontakt,
          invoiceNumber: "R1",
          documentDate: "2027-01-12",
          dueDate: null,
        },
        ...{ category: "miete", payment: "privat", note: "", privateShare: 0, reverseCharge: null },
        amounts: [{ taxRate: 1900, net: 82_050, tax: 15_590 }],
      }),
    );
    await documents.bookDocument(actor, id);
    expect(kurz((await vorschlag()).filter((z) => z.kostenart === "raum"))).toEqual(["raum dauerbeleg Büromiete 82050"]);
  }, 60_000);

  it("Datum eines angelegten Belegs geändert: er zählt in dessen Monat, wie gebucht", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-01-04" });
    uhr.heute = "2027-03-10";
    await lauf.runDueDauerbelege(uhr.heute);
    await sql`update documents set document_date = '2027-04-01' where document_date = '2027-03-04'`;
    await laufUndBuchen();
    expect((await dauerzeile())!.betraege.map((b) => b! / 82_050)).toEqual([1, 1, 0, 2, 1, 1, 1, 1, 1, 1, 1, 1]);
  }, 60_000);

  it("Rhythmus im laufenden Jahr geändert: angelegte Belege und künftige Termine zählen", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await vertrag({ nextDate: "2027-01-04" });
    uhr.heute = "2027-06-15";
    await laufUndBuchen();
    await dauer.updateDauerbeleg(actor, id, eingabe({ recurrence: "P3M", nextDate: "2027-09-04" }), null);
    expect((await dauerzeile())!.betraege.map((b) => (b ? 1 : 0))).toEqual([1, 1, 1, 1, 1, 1, 0, 0, 1, 0, 0, 1]);
  }, 60_000);

  it("Pause bei zwei Wochen: aus der Pause kommt nichts", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await vertrag({ nextDate: "2027-01-04", recurrence: "P2W" });
    uhr.heute = "2027-02-20";
    await laufUndBuchen();
    await dauer.setDauerbelegStatus(actor, id, "pausieren", uhr.heute);
    uhr.heute = "2027-07-20";
    await dauer.setDauerbelegStatus(actor, id, "fortsetzen", uhr.heute);
    expect((await dauerzeile())!.betraege.slice(0, 8).map((b) => b! / 82_050)).toEqual([2, 2, 0, 0, 0, 0, 0, 3]);
  }, 60_000);

  it("Korrektur, dann Storno der Rechnung und Ersatz von Hand: nichts doppelt", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    const v = await wartung({
      nextDate: "2026-01-10",
      recurrence: "P1M",
      lines: [
        { description: "A", quantity: 1000, unit: "Psch.", unitPrice: 40_000, taxRate: 1900 },
        { description: "B", quantity: 1000, unit: "Psch.", unitPrice: 10_000, taxRate: 1900 },
      ] as never,
    });
    uhr.heute = "2026-12-28";
    await recurring.runDueRecurring(uhr.heute, kleinunternehmerStand);
    for (const { id } of await sql`select id from invoices where status = 'draft' order by issue_date`)
      await rechnungen.finalizeInvoice(actor, id as string, kleinunternehmerStand);
    const [letzte] = await sql`select id from invoices where issue_date = '2026-12-10'`;
    const [zeile] = await sql`select id from invoice_lines where invoice_id = ${letzte!.id} order by position desc limit 1`;
    const korrektur = await rechnungen.createCorrection(actor, letzte!.id as string, uhr.heute, { kind: "zeilen", lineIds: [zeile!.id as string] } as never);
    await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    uhr.heute = "2027-01-05";
    const nurKorrektur = kurz((await vorschlag()).filter((z) => !z.ausgenommen));
    expect(nurKorrektur).toEqual(["erloese wiederkehrend Wartung 600000"]);
    uhr.heute = "2026-12-28";
    await rechnungen.cancelInvoice(actor, letzte!.id as string, uhr.heute);
    const [c] = await sql`select contact_id from recurring_invoices where id = ${v.id}`;
    const neu = await rechnungen.createDraft(actor, {
      ...{ contactId: c!.contact_id as string, issueDate: "2026-12-28", serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "" },
      lines: [{ description: "Wartung", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }],
    });
    await rechnungen.finalizeInvoice(actor, neu.id, kleinunternehmerStand);
    uhr.heute = "2027-01-05";
    expect(kurz((await vorschlag()).filter((z) => !z.ausgenommen))).toEqual(["erloese wiederkehrend Wartung 600000"]);
  }, 60_000);

  it("letztes Jahr als Planjahr, Vorlage beginnt erst danach: von Hand gebuchtes Vorjahr bleibt", async () => {
    await reset();
    for (const m of MONATE) await beleg(`2025-${m}-03`, 82_050, "Hafen Immobilien");
    await vertrag({ nextDate: "2027-01-03" });
    await laufUndBuchen();
    expect(kurz((await vorschlag(2026)).filter((z) => !z.ausgenommen))).toEqual([`raum vorjahr ${12 * 82_050}`]);
  }, 60_000);

  it("Vorlage beginnt erst nach dem nächsten Planjahr: das Vorjahr bleibt", async () => {
    await reset();
    uhr.heute = "2026-12-30";
    for (const m of MONATE) await beleg(`2026-${m}-03`, 82_000, "Hafen Immobilien");
    await vertrag({ nextDate: "2028-01-03" });
    uhr.heute = "2027-01-20";
    expect(kurz((await vorschlag()).filter((z) => !z.ausgenommen))).toEqual([`raum vorjahr ${12 * 82_000}`]);
  }, 60_000);

  /** „Direkt buchen“ auf eine Kategorie, ohne Beleg; Ausgaben gibt es dort nur brutto, ohne Vorsteuer */
  async function direkt(datum: string, brutto: number, gegenpartei: string, kategorie: "miete" | "werbung" | "erloese" = "miete", iban: string | null = null) {
    const transactionId = await umsatz(datum, brutto, gegenpartei, iban);
    await bank.allocate(actor, { kind: "kategorie", transactionId, amount: brutto, kategorie: { kategorie, steuersatz: brutto < 0 ? 0 : 1900 } } as never);
    const [z] = await sql`select id from allocations where transaction_id = ${transactionId}`;
    return z!.id as string;
  }

  for (const [kontenrahmen, rechtsform] of [
    ["SKR03", "einzelunternehmen"],
    ["SKR04", "gmbh"],
  ] as const)
    it(`direkt vom Bankkonto gebucht, danach ein Dauerbeleg: der Vertrag zählt einmal (${rechtsform}, ${kontenrahmen})`, async () => {
      await reset({ rechtsform, kontenrahmen });
      for (const monat of MONATE) await direkt(`2026-${monat}-03`, -82_050, "HAFEN IMMOBILIEN");
      for (const monat of MONATE) await direkt(`2026-${monat}-20`, -10_000, "Lagerbox");
      await vertrag({ nextDate: "2027-01-03" });
      expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual(["raum vorjahr 120000", "raum dauerbeleg Büromiete 984600"]);
    }, 60_000);

  it.each(["bevorzugt", "weitere (#915)"])(
    "direkt gebucht unter anderem Namen: Die IBAN des Kontakts zeigt den Lieferanten, %s",
    async (rang) => {
      await reset();
      const iban = "DE02120300000000202051";
      const bevorzugt = rang === "bevorzugt";
      const bankverbindungen = [{ iban, bevorzugt }, ...(bevorzugt ? [] : [{ iban: "DE75512108001245126199", bevorzugt: true }])];
      const { id: kontakt } = await contacts.createContact(actor, {
        ...{ kundennummer: "", name: "Hafen Immobilien", strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE", email: "a@b.example" },
        ...{ ustId: "", bankverbindungen, leitwegId: "", defaultFormat: null },
      });
      await sql`update contacts set is_supplier = true where id = ${kontakt}`;
      for (const monat of MONATE) await direkt(`2026-${monat}-03`, -97_640, "Hausverwaltung Nord", "miete", "DE02 1203 0000 0000 2020 51");
      await vertrag({ nextDate: "2027-01-03", supplierContactId: kontakt });
      expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual(["raum dauerbeleg Büromiete 984600"]);
    },
    60_000,
  );

  it("aufgehobene Direktbuchung belegt keinen Termin, die neue zählt", async () => {
    await reset();
    for (const monat of MONATE.slice(0, 11)) await direkt(`2026-${monat}-03`, -97_640, "Hafen Immobilien");
    const falsch = await direkt("2026-12-03", -97_640, "Hafen Immobilien");
    uhr.heute = "2026-12-20";
    await bank.reverseAllocation(actor, falsch);
    uhr.heute = "2027-01-20";
    await direkt("2026-12-04", -97_640, "Hafen Immobilien");
    await vertrag({ nextDate: "2027-01-03" });
    expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual(["raum dauerbeleg Büromiete 984600"]);
  }, 60_000);

  it("Einnahmen direkt gebucht, danach eine wiederkehrende Rechnung: der Vertrag zählt einmal", async () => {
    await reset();
    for (const monat of MONATE) await direkt(`2026-${monat}-10`, 59_500, "Nordwerk", "erloese");
    await wartung({ nextDate: "2027-01-10", recurrence: "P1M", paymentTermDays: 0 });
    expect(kurz(zaehlt(await vorschlag(), "erloese"))).toEqual(["erloese wiederkehrend Wartung 600000"]);
  }, 60_000);

  it("ruhendes Darlehen: Fehlen im laufenden Jahr die Raten, bleibt es beim Vorjahr", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const loanId = await darlehen();
    await bank.allocate(actor, {
      kind: "darlehen",
      transactionId: await umsatz("2027-01-15", -8_000),
      amount: -8_000,
      darlehen: { loanId, part: "zins" },
    } as never);
    const zinsen = async () => kurz(zaehlt(await vorschlag(), "zinsaufwand"));
    uhr.heute = "2027-03-20";
    expect(await zinsen()).toEqual(["zinsaufwand darlehen Hausbank 96000"]);
    uhr.heute = "2027-08-01";
    expect(await zinsen()).toEqual(["zinsaufwand vorjahr 25000"]);
  }, 60_000);

  for (const status of ["gebucht", "offen"] as const)
    it(`Preis im laufenden Jahr geändert: Angelegte Belege behalten ihren Betrag (${status})`, async () => {
      await reset();
      await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
      const { id } = await vertrag({ nextDate: "2027-01-04" });
      uhr.heute = "2027-03-10";
      if (status === "gebucht") await laufUndBuchen();
      else await lauf.runDueDauerbelege(uhr.heute);
      const teurer = { nextDate: "2027-04-04", amounts: [{ taxRate: 1900, net: 90_000, tax: 17_100, category: "miete" }] };
      await dauer.updateDauerbeleg(actor, id, eingabe(teurer as Partial<DauerbelegInput>), null);
      expect((await dauerzeile())!.betraege).toEqual(MONATE.map((_, i) => (i < 3 ? 82_050 : 90_000)));
    }, 60_000);

  it("Preis einer wiederkehrenden Rechnung im laufenden Jahr geändert: Gestellte Rechnungen behalten ihren Betrag", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await wartung({ nextDate: "2027-01-10", recurrence: "P1M" });
    uhr.heute = "2027-03-20";
    await rechnungslauf();
    await sql`update recurring_invoices set lines = jsonb_set(lines, '{0,unitPrice}', '60000') where id = ${id}`;
    expect((await vorschlag()).find((z) => z.herkunft === "wiederkehrend")!.betraege).toEqual(MONATE.map((_, i) => (i < 3 ? 50_000 : 60_000)));
  }, 60_000);

  it("angelegter Beleg mit anderer Kategorie, Privatanteil und ohne Vorsteuerabzug zählt wie gebucht", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-01-04" });
    uhr.heute = "2027-01-20";
    await lauf.runDueDauerbelege(uhr.heute);
    const [d] = await sql`select id from documents where status = 'neu'`;
    await documents.updateDocument(
      actor,
      d!.id as string,
      mitKontierung({
        ...{ supplierName: "Hafen Immobilien", supplierUstId: "", supplierContactId: null, invoiceNumber: "R1", documentDate: "2027-01-04", dueDate: null },
        ...{ category: "werbung", payment: "privat", note: "", privateShare: 20, reverseCharge: null, vorsteuerAnteil: 0 },
        amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
      } as never),
    );
    await documents.bookDocument(actor, d!.id as string);
    const bekannt = (await vorschlag()).filter((z) => z.herkunft === "dauerbeleg");
    expect(kurz(bekannt)).toEqual([`raum dauerbeleg Büromiete ${11 * 82_050}`, "werbeReise dauerbeleg Büromiete 9520"]);
  }, 60_000);

  const hafenbeleg = (extra = {}) =>
    mitKontierung({
      ...{ supplierName: "Hafen Immobilien", supplierUstId: "", supplierContactId: null, invoiceNumber: "R1", documentDate: "2027-01-04", dueDate: null },
      ...{ category: "miete", payment: "privat", note: "", privateShare: 0, reverseCharge: null },
      amounts: [{ taxRate: 1900, net: 90_000, tax: 17_100 }],
      ...extra,
    } as never);

  it("stornierter Beleg, zu neuem Preis neu erfasst: Es zählt nicht der Betrag des stornierten", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await vertrag({ nextDate: "2027-01-04" });
    await laufUndBuchen();
    const [d] = await sql`select id from documents where recurring_document_id is not null`;
    const c = await import("../belege/cancellation.ts");
    await c.cancelDocument(actor, d!.id as string, { reason: "falscher Preis", allocationIds: [] } as never, "2027-01-20");
    const neu = await c.reenterDocument(actor, d!.id as string);
    await documents.updateDocument(actor, neu, hafenbeleg());
    await documents.bookDocument(actor, neu);
    const teurer = { nextDate: "2027-02-04", amounts: [{ taxRate: 1900, net: 90_000, tax: 17_100, category: "miete" }] };
    await dauer.updateDauerbeleg(actor, id, eingabe(teurer as Partial<DauerbelegInput>), null);
    expect((await dauerzeile())!.betraege).toEqual(MONATE.map(() => 90_000));
  }, 60_000);

  const position = (d: string, p: number) => ({ description: d, quantity: 1000, unit: "Psch.", unitPrice: p, taxRate: 1900 });
  it("stornierte Rechnung mit Ersatz zu neuem Preis: Es zählt nicht der Betrag der stornierten", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await wartung({ nextDate: "2027-01-10", recurrence: "P1M" });
    await recurring.runDueRecurring(uhr.heute, kleinunternehmerStand);
    const [r] = await sql`select id, contact_id from invoices`;
    await rechnungen.finalizeInvoice(actor, r!.id as string, kleinunternehmerStand);
    await rechnungen.cancelInvoice(actor, r!.id as string, uhr.heute);
    const neu = await rechnungen.createDraft(actor, {
      ...{ contactId: r!.contact_id as string, issueDate: uhr.heute, serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "" },
      ...{ lines: [position("Wartung", 60_000)] },
    } as never);
    await rechnungen.finalizeInvoice(actor, neu.id, kleinunternehmerStand);
    await sql`update recurring_invoices set lines = jsonb_set(lines, '{0,unitPrice}', '60000') where id = ${id}`;
    expect((await vorschlag()).find((z) => z.herkunft === "wiederkehrend")!.betraege).toEqual(MONATE.map(() => 60_000));
  }, 60_000);

  it("Teilkorrektur einer Serienrechnung mindert ihren Betrag, wie gebucht", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await wartung({ nextDate: "2027-01-10", recurrence: "P1M", lines: [position("Wartung", 30_000), position("Hosting", 20_000)] as never });
    await recurring.runDueRecurring(uhr.heute, kleinunternehmerStand);
    const [r] = await sql`select id from invoices`;
    await rechnungen.finalizeInvoice(actor, r!.id as string, kleinunternehmerStand);
    const [l] = await sql`select id from invoice_lines where invoice_id = ${r!.id} and description = 'Hosting'`;
    const k = await rechnungen.createCorrection(actor, r!.id as string, uhr.heute, { kind: "lines", lineIds: [l!.id as string] } as never);
    await rechnungen.finalizeInvoice(actor, k.id, kleinunternehmerStand);
    await sql`update recurring_invoices set lines = lines - 1 where id = ${id}`;
    const [ist] = await sql`select sum(l.credit - l.debit)::int as s from journal_lines l where l.account = '8400'`;
    expect(ist!.s).toBe(30_000);
    expect((await vorschlag()).find((z) => z.herkunft === "wiederkehrend")!.betraege).toEqual(MONATE.map(() => 30_000));
  }, 60_000);

  it("Beleg in Fremdwährung ohne Kurs: Bis dahin gilt der Betrag der Vorlage", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-01-04" });
    await lauf.runDueDauerbelege(uhr.heute);
    const [d] = await sql`select id from documents where status = 'neu'`;
    await documents.updateDocument(
      actor,
      d!.id as string,
      hafenbeleg({ currency: "USD", exchangeRate: null, amounts: [{ taxRate: 1900, net: 0, tax: 0, originalNet: 90_000, originalTax: 17_100 }] }),
    );
    expect((await dauerzeile())!.betraege[0]).toBe(82_050);
  }, 60_000);

  for (const klein of [true, false])
    it(`§ 13b zählt in der EÜR wie in der BWA (${klein ? "Kleinunternehmer" : "mit Vorsteuerabzug"})`, async () => {
      await reset({ kleinunternehmer: klein });
      await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
      await vertrag({ nextDate: "2027-01-04" });
      await lauf.runDueDauerbelege(uhr.heute);
      const [d] = await sql`select id from documents where status = 'neu'`;
      await documents.updateDocument(
        actor,
        d!.id as string,
        hafenbeleg({ reverseCharge: "drittland", supplierName: "Example Inc.", amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }] }),
      );
      await documents.bookDocument(actor, d!.id as string);
      const { zeilen } = await auswertungen.bwaBericht(bwaZeitraum("monat", 2027, 1, WIRTSCHAFTSJAHR_KALENDERJAHR), "keiner");
      expect((await dauerzeile())!.betraege[0]).toBe(zeilen.find((z) => z.key === "raum")!.betrag);
    }, 60_000);

  it("alle zwei Jahre, Leistung nach dem Termin, Preis danach erhöht: Die gestellte Rechnung behält ihren Betrag", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox");
    const { id } = await wartung({ nextDate: "2025-04-10", recurrence: "P2Y", servicePeriod: "laufend" });
    await recurring.runDueRecurring("2026-12-01", kleinunternehmerStand);
    for (const r of await sql`select id from invoices where status = 'draft'`) await rechnungen.finalizeInvoice(actor, r.id as string, kleinunternehmerStand);
    await sql`update recurring_invoices set lines = jsonb_set(lines, '{0,unitPrice}', '60000') where id = ${id}`;
    expect((await vorschlag()).find((z) => z.herkunft === "wiederkehrend")?.betraege.filter(Boolean)).toEqual([50_000]);
  }, 60_000);

  it("Rechnungsentwurf in Fremdwährung ohne Kurs: Bis dahin gilt der Betrag der Vorlage", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await wartung({ nextDate: "2027-01-10", recurrence: "P1M" });
    await recurring.runDueRecurring(uhr.heute, kleinunternehmerStand);
    const [r] = await sql`select id, contact_id from invoices`;
    await rechnungen.updateDraft(
      actor,
      r!.id as string,
      {
        ...{
          contactId: r!.contact_id as string,
          issueDate: "2027-01-10",
          serviceFrom: null,
          serviceTo: null,
          paymentTermDays: 14,
          format: "zugferd",
          note: "",
        },
        ...{ currency: "USD", lines: [position("Wartung", 60_000)] },
      } as never,
    );
    expect((await vorschlag()).find((z) => z.herkunft === "wiederkehrend")!.betraege[0]).toBe(50_000);
  }, 60_000);

  const teurerAb = async (id: string, nextDate: string) =>
    dauer.updateDauerbeleg(
      actor,
      id,
      eingabe({ nextDate, amounts: [{ taxRate: 1900, net: 90_000, tax: 17_100, category: "miete" }] } as Partial<DauerbelegInput>),
      null,
    );

  it("stornierter Beleg, zum alten Preis neu erfasst, neuer Preis erst danach: Es zählt der neu erfasste", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await vertrag({ nextDate: "2027-01-04" });
    await laufUndBuchen();
    const [d] = await sql`select id from documents where recurring_document_id is not null`;
    const c = await import("../belege/cancellation.ts");
    await c.cancelDocument(actor, d!.id as string, { reason: "falsche Nummer", allocationIds: [] } as never, "2027-01-20");
    const neu = await c.reenterDocument(actor, d!.id as string);
    await documents.bookDocument(actor, neu);
    await teurerAb(id, "2027-02-04");
    expect((await dauerzeile())!.betraege).toEqual(MONATE.map((_, i) => (i < 1 ? 82_050 : 90_000)));
  }, 60_000);

  async function serie() {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await wartung({ nextDate: "2027-01-10", recurrence: "P1M", lines: [position("Wartung", 30_000), position("Hosting", 20_000)] as never });
    await recurring.runDueRecurring(uhr.heute, kleinunternehmerStand);
    const [r] = await sql`select id, contact_id from invoices`;
    await rechnungen.finalizeInvoice(actor, r!.id as string, kleinunternehmerStand);
    const korrektur = async (fest: boolean) => {
      const [l] = await sql`select id from invoice_lines where invoice_id = ${r!.id} and description = 'Hosting'`;
      const k = await rechnungen.createCorrection(actor, r!.id as string, uhr.heute, { kind: "lines", lineIds: [l!.id as string] } as never);
      if (fest) await rechnungen.finalizeInvoice(actor, k.id, kleinunternehmerStand);
      return k.id;
    };
    const januar = async () => (await vorschlag()).find((z) => z.herkunft === "wiederkehrend")!.betraege[0];
    const teurer = () => sql`update recurring_invoices set lines = jsonb_set(lines, '{0,unitPrice}', '60000') where id = ${id}`;
    return { r: r!, korrektur, januar, teurer };
  }

  it("Rechnungsaustausch zum alten Preis, neuer Preis erst danach: Es zählt die neue Rechnung", async () => {
    const s = await serie();
    await rechnungen.cancelInvoice(actor, s.r.id as string, uhr.heute);
    const neu = await rechnungen.createDraft(actor, {
      ...{ contactId: s.r.contact_id as string, issueDate: uhr.heute, serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "" },
      ...{ replacesInvoiceId: s.r.id as string, lines: [position("Wartung", 30_000), position("Hosting", 20_000)] },
    } as never);
    await rechnungen.finalizeInvoice(actor, neu.id, kleinunternehmerStand);
    await s.teurer();
    expect(await s.januar()).toBe(50_000);
  }, 60_000);

  it("Korrektur nur im Entwurf mindert nicht", async () => {
    const s = await serie();
    await s.korrektur(false);
    await s.teurer();
    expect(await s.januar()).toBe(50_000);
  }, 60_000);

  it("Korrektur, danach Storno der Rechnung: Vorlage gilt", async () => {
    const s = await serie();
    await s.korrektur(true);
    await rechnungen.cancelInvoice(actor, s.r.id as string, uhr.heute);
    expect((await sql`select count(*)::int as n from invoices`)[0]!.n).toBe(4);
    await s.teurer();
    expect(await s.januar()).toBe(80_000);
  }, 60_000);
});
