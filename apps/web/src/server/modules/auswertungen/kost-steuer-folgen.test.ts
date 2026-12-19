import { writeFileSync } from "node:fs";
import { parseDatevBuchungsstapel } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { dkbCsv } from "../bank/test-kontoauszug.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import golden from "./kost-steuer-folgen.json" with { type: "json" };
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/*
 * Folgebuchungen mit KOST1 gegen den Stand vor 2a-1: Wege, die kost-steuer-gleich.test.ts nicht abdeckt — Teilzahlung mit Skonto, Storno und Korrektur
 * einer Rechnung mit zwei KOST1, geparkte Vorsteuer, Gutschrift mit Aufteilung, Erwerb. Mit KOST1 an Positionen und
 * Kontierungen müssen Voranmeldung, EÜR und DATEV-Stapel die von `upstream/main` vor 2a-1 sein (5d215b224, dort
 * mit GOLDEN_SCHREIBEN=1 erzeugt: kost-steuer-folgen.json).
 */

const schreiben = process.env.GOLDEN_SCHREIBEN === "1";
const neu: Record<string, unknown> = {};
const ohneIds = (wert: unknown) => JSON.parse(JSON.stringify(wert).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>"));

describe.skipIf(!testDatabaseUrl)("Folgebuchungen mit KOST1 wie vor 2a-1 (Postgres, #484)", () => {
  let datev: typeof import("./datev-export.ts");
  let reports: typeof import("./reports.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let documents: typeof import("../belege/documents.ts");
  let bank: typeof import("../bank/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let kostenstellen: typeof import("../kostenstellen/index.ts");
  let sql: postgres.Sql;
  const actor = "kost-steuer-folgen";
  let lauf = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    datev = await import("./datev-export.ts");
    reports = await import("./reports.ts");
    vat = await import("../umsatzsteuer/index.ts");
    documents = await import("../belege/documents.ts");
    bank = await import("../bank/index.ts");
    invoices = await import("../rechnungen/index.ts");
    kostenstellen = await import("../kostenstellen/index.ts");
  }, 30_000);

  afterAll(async () => {
    if (schreiben) writeFileSync(new URL("./kost-steuer-folgen.json", import.meta.url), `${JSON.stringify(neu, null, 2)}\n`);
    await sql?.end();
  });

  async function reset(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate seals, audit_log, document_cancellations, vat_returns, write_offs, allocations, bank_transactions, bank_imports,
      bank_accounts, cash_entries, journal_lines, journal_entries, document_splits, document_amounts, documents, year_closings, cost_centers,
      invoices, invoice_number_counters, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, bundesland, iban, versteuerung, kontenrahmen, kleinunternehmer,
                                   datev_berater_nr, datev_mandant_nr)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '0941 1', '198/113/10010', 'BY',
              'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, false, '29098', '55003')`;
  }

  async function zahlen(datum: string, name: string, betrag: number) {
    const text = `Z-${++lauf}`;
    await bank.importStatement(actor, dkbCsv([[datum, name, text, (betrag / 100).toFixed(2).replace(".", ",")]]), null);
    const [t] = await sql<{ id: string }[]>`select id from bank_transactions where purpose like ${`%${text}%`}`;
    return t!.id;
  }

  async function szenario(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    lauf = 0;
    await reset(kontenrahmen, versteuerung);
    const a = await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "PROJEKT_A", name: "A" });
    const b = await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "PROJEKT_B", name: "B" });
    const contacts = await import("../stammdaten/index.ts");
    const { id: contactId } = await contacts.createContact(actor, {
      kundennummer: "",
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
    const zeile = (description: string, unitPrice: number, taxRate: 1900 | 700, kost1Id: string) => ({
      description,
      quantity: 1000,
      unit: "Psch.",
      unitPrice,
      taxRate,
      kost1Id,
    });
    const rechnung = async (issueDate: string, lines: ReturnType<typeof zeile>[]) => {
      const draft = await invoices.createDraft(actor, {
        contactId,
        issueDate,
        serviceFrom: null,
        serviceTo: null,
        paymentTermDays: 14,
        format: "zugferd",
        note: "",
        lines,
      } as never);
      const r = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
      const [summe] = await sql<{ brutto: number }[]>`select sum(base + tax)::int as brutto from invoice_taxes where invoice_id = ${r.id}`;
      return { ...r, brutto: summe!.brutto };
    };

    // 1. Teilzahlung, Rest als Skonto
    const r1 = await rechnung("2026-09-03", [zeile("Beratung", 33_333, 1900, a), zeile("Einrichtung", 21_111, 1900, b), zeile("Buch", 7_777, 700, b)]);
    const t1 = await zahlen("20.09.26", "Nordwerk Software GmbH", r1.brutto - 1_111);
    await bank.allocate(actor, { kind: "invoice", transactionId: t1, invoiceId: r1.id, amount: r1.brutto - 1_111 });
    await bank.writeOff(actor, { kind: "skonto", invoiceId: r1.id, date: "2026-09-21", amount: 1_111 });

    // 2. Storno einer Rechnung mit zwei KOST1
    const r2 = await rechnung("2026-09-10", [zeile("Beratung", 50_001, 1900, a), zeile("Einrichtung", 20_003, 1900, b), zeile("Buch", 3_333, 700, a)]);
    await invoices.cancelInvoice(actor, r2.id, "2026-10-02");

    // 3. Korrektur einer bezahlten Rechnung
    const r3 = await rechnung("2026-10-05", [zeile("Beratung", 12_345, 1900, a), zeile("Einrichtung", 6_789, 1900, b)]);
    const t3 = await zahlen("12.10.26", "Nordwerk Software GmbH", r3.brutto);
    await bank.allocate(actor, { kind: "invoice", transactionId: t3, invoiceId: r3.id, amount: r3.brutto });
    const k3 = await invoices.createCorrection(actor, r3.id, "2026-10-20");
    await invoices.finalizeInvoice(actor, k3.id, kleinunternehmerStand);

    // 4. Beleg mit Leistung im Folgemonat (geparkte Vorsteuer), zwei KOST1, später bezahlt
    const beleg = async (felder: Record<string, unknown>) => {
      const { id } = await documents.uploadDocument(actor, {
        bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, ++lauf % 256, 7, 85]),
        filename: `folgen-${lauf}.jpg`,
      });
      await documents.updateDocument(
        actor,
        id,
        mitKontierung({
          supplierName: "Muster-Lieferant",
          supplierUstId: "",
          invoiceNumber: `L-${lauf}`,
          documentDate: "2026-09-15",
          dueDate: null,
          payment: "bank",
          note: "",
          ...felder,
        } as never),
      );
      await documents.bookDocument(actor, id);
      return id;
    };
    const b4 = await beleg({
      serviceFrom: "2026-11-02",
      serviceTo: "2026-11-02",
      amounts: [{ taxRate: 1900, net: 10_001, tax: 1_900 }],
      positions: [
        { category: "software", taxRate: 1900, net: 6_667, kost1Id: a },
        { category: "software", taxRate: 1900, net: 3_334, kost1Id: b },
      ],
    });
    const t4 = await zahlen("28.10.26", "Muster-Lieferant", -11_901);
    await bank.allocate(actor, { kind: "document", transactionId: t4, documentId: b4, amount: -11_901 });

    // 5. Gutschrift mit Aufteilung auf zwei KOST1
    await beleg({
      amounts: [{ taxRate: 1900, net: -5_003, tax: -951 }],
      positions: [
        { category: "software", taxRate: 1900, net: -2_501, kost1Id: a },
        { category: "software", taxRate: 1900, net: -2_502, kost1Id: b },
      ],
    });

    // 6. Innergemeinschaftlicher Erwerb mit einer KOST1
    await beleg({
      reverseCharge: "ig_erwerb",
      supplierUstId: "ATU12345675",
      amounts: [{ taxRate: 1900, net: 7_777, tax: 1_478 }],
      category: "software",
      kost1Id: a,
    });

    const zeitraeume = [9, 10, 11, 43, 44].map((month) => ({ year: 2026, month }));
    return ohneIds({
      kennzahlen: await Promise.all(zeitraeume.map((zeitraum) => vat.computeVatFigures(zeitraum))),
      euer: await reports.euerForYear(2026),
      stapel: parseDatevBuchungsstapel((await datev.datevExport(2026)).bytes)
        .bookings.map((x) => x.raw)
        // Buchungen desselben Tages stehen im Stapel in keiner festen Reihenfolge (auch vor 2a-1)
        .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))),
    });
  }

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: Voranmeldung, EÜR und DATEV-Stapel wie vor 2a-1",
    async (kr, versteuerung) => {
      const ergebnis = await szenario(kr, versteuerung);
      if (schreiben) {
        neu[`${kr} ${versteuerung}`] = ergebnis;
        return;
      }
      const fest = (golden as Record<string, { kennzahlen: unknown; euer: unknown; stapel: unknown }>)[`${kr} ${versteuerung}`]!;
      expect(ergebnis.kennzahlen).toEqual(fest.kennzahlen);
      expect(ergebnis.euer).toEqual(fest.euer);
      expect(ergebnis.stapel).toEqual(fest.stapel);
    },
    120_000,
  );

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: Kostenstellen nach EÜR-Datum ergeben zusammen die EÜR",
    async (kr, versteuerung) => {
      await szenario(kr, versteuerung);
      const { kostenstellenBericht } = await import("./kostenstellen-bericht.ts");
      const { euerAusDemJournal } = await import("./euer-quelle.ts");
      const { db } = await import("../../db/index.ts");
      const euer = await kostenstellenBericht({ von: "2026-01-01", bis: "2026-12-31", seite: 1, modus: "euer" });
      const amtlich = await euerAusDemJournal(2026, db);
      expect(euer.gruppen.reduce((s, g) => s + g.ertrag, 0)).toBe(amtlich.einnahmen.reduce((s, z) => s + z.amount, 0));
      expect(euer.gruppen.reduce((s, g) => s + g.betrag, 0)).toBe(amtlich.ausgaben.reduce((s, z) => s + z.amount, 0));
    },
    120_000,
  );
});
