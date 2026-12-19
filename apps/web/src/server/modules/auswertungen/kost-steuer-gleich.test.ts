import { writeFileSync } from "node:fs";
import { istSteuerkonto } from "@haben/core";
import { parseDatevBuchungsstapel } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { dkbCsv } from "../bank/test-kontoauszug.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import golden from "./kost-steuer-gleich-datev.json" with { type: "json" };
import goldenAuswertung from "./kost-steuer-gleich-auswertung.json" with { type: "json" };
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/*
 * KOST1 an Umsatz- und Vorsteuerzeilen (#484, 2a-1) ändert keine Summe und keinen DATEV-Satz. Dasselbe Szenario läuft
 * einmal mit KOST1 an den Positionen und Kontierungen, einmal ganz ohne Kostenstellen.
 * 1. Voranmeldung (Kennzahlen je Zeitraum) und Anlage EÜR (alle Zeilen) sind in beiden Läufen gleich dem festen Ergebnis
 *    aus `upstream/main` vor 2a-1 (kost-steuer-gleich-auswertung.json, Stand 5d215b224).
 * 2. Der DATEV-Stapel mit KOST1 ist der, den `upstream/main` vor 2a-1 für dasselbe Szenario erzeugt hat
 *    (kost-steuer-gleich-datev.json, je Buchungssatz die nicht leeren Felder der Datei). Ein Stapel nur ohne KOST zu
 *    vergleichen reicht nicht: Erlös- und Aufwandszeilen mit verschiedener KOST1 teilen den Stapel auch ohne Steuer in
 *    mehr Buchungssätze. Der Test fällt um, sobald `datevZeilen` Steuerzeilen nicht mehr zusammenfasst oder die
 *    Kostenstelle nicht mehr weglässt.
 *
 * Die beiden Dateien sind feste Ergebnisse, keine Vorlagen: Sie ändern sich nur, wenn sich Voranmeldung, EÜR oder
 * DATEV-Stapel bewusst ändern. Dann mit `GOLDEN_SCHREIBEN=1 bun --bun vitest run <diese Datei>` neu schreiben, mit `bun --bun biome format --write` auf den
 * beiden JSON-Dateien formatieren und ihre Änderung im Diff Zeile für Zeile prüfen und im Pull Request begründen. Vor 2a-1 liefen sie von
 * `upstream/main` (5d215b224); dort gibt es keine KOST1 an Steuerzeilen.
 */

/** Die Ids der beiden Durchläufe unterscheiden sich; alles andere muss gleich sein */
const schreiben = process.env.GOLDEN_SCHREIBEN === "1";
const neu = { auswertung: {} as Record<string, unknown>, datev: {} as Record<string, unknown> };
const schreibe = (datei: string, inhalt: unknown) => writeFileSync(new URL(datei, import.meta.url), `${JSON.stringify(inhalt, null, 2)}\n`);

const ohneIds = (wert: unknown) => JSON.parse(JSON.stringify(wert).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>"));

describe.skipIf(!testDatabaseUrl)("Voranmeldung, EÜR und DATEV-Stapel mit und ohne KOST1 an den Steuerzeilen (Postgres, #484)", () => {
  let datev: typeof import("./datev-export.ts");
  let reports: typeof import("./reports.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let documents: typeof import("../belege/documents.ts");
  let bank: typeof import("../bank/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let kostenstellen: typeof import("../kostenstellen/index.ts");
  let sql: postgres.Sql;
  const actor = "kost-steuer-gleich";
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
    if (schreiben) {
      schreibe("./kost-steuer-gleich-auswertung.json", neu.auswertung);
      schreibe("./kost-steuer-gleich-datev.json", neu.datev);
    }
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

  /** Beleg mit Positionen auf `positionen` (ohne Kostenstellen, wenn `kost` fehlt); Beträge stehen im Szenario fest */
  async function beleg(kost: { a: string; b: string; standort: string } | null, felder: Record<string, unknown> = {}) {
    lauf++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, lauf % 256, 7, 84]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `kost-gleich-${lauf}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Muster-Tankstelle",
        supplierUstId: "",
        invoiceNumber: `T-${lauf}`,
        documentDate: "2026-09-15",
        dueDate: null,
        payment: "bank",
        note: "",
        amounts: [
          { taxRate: 1900, net: 10_000, tax: 1_900 },
          { taxRate: 700, net: 2_000, tax: 140 },
        ],
        positions: [
          { category: "kfzBetrieb", taxRate: 1900, net: 6_000, ...(kost && { kost1Id: kost.a, kost2Id: kost.standort }) },
          { category: "kfzBetrieb", taxRate: 1900, net: 4_000, ...(kost && { kost1Id: kost.b }) },
          { category: "kfzBetrieb", taxRate: 700, net: 2_000, ...(kost && { kost1Id: kost.a }) },
        ],
        ...felder,
      } as never),
    );
    await documents.bookDocument(actor, id);
    return id;
  }

  /**
   * Das Szenario: Rechnung mit zwei KOST1, zwei Sätzen und Nachlass (Position und Rabatt), aufgeteilter Beleg, Beleg nach § 13b,
   * Direktbuchung. Die Rechnung wird bezahlt, damit bei Ist Kennzahlen entstehen.
   */
  async function szenario(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll", mitKost: boolean) {
    lauf = 0;
    await reset(kontenrahmen, versteuerung);
    const kost = {
      a: await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "PROJEKT_A", name: "A" }),
      b: await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "PROJEKT_B", name: "B" }),
      standort: await kostenstellen.createCostCenter(actor, { dimension: "kost2", code: "STANDORT", name: "Standort" }),
    };
    const k = mitKost ? kost : null;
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
    const zeile = (beschreibung: string, unitPrice: number, taxRate: 1900 | 700, kost1Id?: string) => ({
      description: beschreibung,
      quantity: 1000,
      unit: "Psch.",
      unitPrice,
      taxRate,
      ...(k && kost1Id && { kost1Id }),
    });
    const draft = await invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-10-05",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      discount: { kind: "betrag", value: 100 },
      lines: [
        zeile("Beratung", 60_000, 1900, kost.a),
        zeile("Einrichtung", 40_000, 1900, kost.b),
        zeile("Handbuch", 30_000, 700, kost.a),
        zeile("Nachlass Einrichtung", -10_000, 1900, kost.b),
      ],
    } as never);
    const rechnung = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    const [summe] = await sql<{ brutto: number }[]>`select sum(base + tax)::int as brutto from invoice_taxes where invoice_id = ${rechnung.id}`;
    const brutto = summe!.brutto;
    await bank.importStatement(
      actor,
      dkbCsv([["20.10.26", "Nordwerk Software GmbH", `Rechnung ${rechnung.number}`, (brutto / 100).toFixed(2).replace(".", ",")]]),
      null,
    );
    const [zahlung] = await sql<{ id: string }[]>`select id from bank_transactions where amount = ${brutto}`;
    await bank.allocate(actor, { kind: "invoice", transactionId: zahlung!.id, invoiceId: rechnung.id, amount: brutto });

    // Beide Belege werden bezahlt: Erst die Zahlung bringt Ausgaben in die EÜR (Zufluss/Abfluss)
    const belege = [
      { id: await beleg(k), betrag: 14_040 },
      { id: await beleg(k, { reverseCharge: "eu", supplierUstId: "ATU12345678" }), betrag: 12_000 },
    ];
    for (const { id, betrag } of belege) {
      await bank.importStatement(
        actor,
        dkbCsv([["25.10.26", "Muster-Tankstelle", `Beleg ${betrag}`, `-${(betrag / 100).toFixed(2).replace(".", ",")}`]]),
        null,
      );
      const [abgang] = await sql<{ id: string }[]>`select id from bank_transactions where amount = ${-betrag}`;
      await bank.allocate(actor, { kind: "document", transactionId: abgang!.id, documentId: id, amount: -betrag });
    }

    await bank.importStatement(actor, dkbCsv([["15.10.26", "Erika Beispiel", "Reparatur", "119,00"]]), null);
    const [umsatz] = await sql<{ id: string }[]>`select id from bank_transactions where amount = ${119_00}`;
    await bank.allocate(
      actor,
      bank.allocationSchema.parse({
        kind: "kategorie",
        transactionId: umsatz!.id,
        amount: 119_00,
        kategorie: { kategorie: "erloese", steuersatz: 1900 },
        ...(k && { kost1Id: k.a }),
      }),
    );

    const zeitraeume = [
      { year: 2026, month: 9 },
      { year: 2026, month: 10 },
      { year: 2026, month: 43 },
      { year: 2026, month: 44 },
    ];
    return {
      kennzahlen: await Promise.all(zeitraeume.map((zeitraum) => vat.computeVatFigures(zeitraum))),
      euer: await reports.euerForYear(2026),
      stapel: parseDatevBuchungsstapel((await datev.datevExport(2026)).bytes).bookings,
    };
  }

  it.each([
    ["SKR03", "ist"],
    ["SKR03", "soll"],
    ["SKR04", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: Voranmeldung und EÜR sind mit und ohne KOST1 an den Steuerzeilen die von vor 2a-1",
    async (kr, versteuerung) => {
      const ohne = await szenario(kr, versteuerung, false);
      const mit = await szenario(kr, versteuerung, true);
      const erwartet = { kennzahlen: ohneIds(ohne.kennzahlen), euer: ohneIds(ohne.euer) };
      if (schreiben) {
        neu.auswertung[`${kr} ${versteuerung}`] = erwartet;
        return;
      }
      // Ohne Vergleichswerte wäre die Gleichheit leer
      expect(ohne.kennzahlen.some((k) => k.tax81 !== 0 || k.tax86 !== 0)).toBe(true);
      expect(ohne.euer.totalEinnahmen).toBeGreaterThan(0);
      expect(ohne.euer.totalAusgaben).toBeGreaterThan(0);
      const fest = goldenAuswertung[`${kr} ${versteuerung}`];
      expect(erwartet).toEqual(fest);
      expect({ kennzahlen: ohneIds(mit.kennzahlen), euer: ohneIds(mit.euer) }).toEqual(fest);
    },
    120_000,
  );

  it.each([
    ["SKR03", "ist"],
    ["SKR03", "soll"],
    ["SKR04", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: der DATEV-Stapel ist Zeile für Zeile der von vor 2a-1, Steuerzeilen ohne Kostenstelle",
    async (kr, versteuerung) => {
      const { stapel } = await szenario(kr, versteuerung, true);
      if (schreiben) {
        neu.datev[`${kr} ${versteuerung}`] = stapel.map((b) => b.raw);
        return;
      }
      expect(stapel.map((b) => b.raw)).toEqual(golden[`${kr} ${versteuerung}`]);

      const steuerzeilen = stapel.filter((b) => istSteuerkonto(kr, b.account) || istSteuerkonto(kr, b.contraAccount));
      expect(steuerzeilen.length).toBeGreaterThan(0);
      expect(steuerzeilen.filter((b) => b.costCenter1 || b.costCenter2)).toEqual([]);
      expect(stapel.filter((b) => b.costCenter1 === "PROJEKT_A").length).toBeGreaterThan(0);
      expect(stapel.filter((b) => b.costCenter1 === "PROJEKT_B").length).toBeGreaterThan(0);
    },
    120_000,
  );
});
