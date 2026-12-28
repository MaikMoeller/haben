import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { ACTOR, dkbCsv, firma, kunde } from "./test-liquiditaet.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * Kontostände und offene Posten in der Liquiditätsvorschau (#1381) gegen Postgres: welche Konten zählen, Forderungen mit
 * Teilzahlung und Storno, Steuer zum Zahlungseingang nur bei Istversteuerung, überfällige Forderungen, Verbindlichkeiten
 * nur mit Zahlung „Bank“. SKR03 mit Ist, SKR04 mit Soll.
 */

describe.skipIf(!testDatabaseUrl)("Liquiditätsvorschau: Konten und offene Posten (Postgres)", () => {
  let sql: postgres.Sql;
  let bank: typeof import("../bank/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let documents: typeof import("../belege/documents.ts");
  let konten: typeof import("./konten.ts");
  let offene: typeof import("./offene-posten.ts");
  let kontext: typeof import("./kontext.ts");
  let mandates: typeof import("../stammdaten/sepa-mandate.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("../bank/index.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    documents = await import("../belege/documents.ts");
    konten = await import("./konten.ts");
    offene = await import("./offene-posten.ts");
    kontext = await import("./kontext.ts");
    mandates = await import("../stammdaten/sepa-mandate.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("Bestand aus Geschäfts-, Steuer- und Dienstleisterkonten, Rücklage daneben, private, ausgeschlossene und stillgelegte Konten nicht", async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const konto = async (name: string, purpose: string, iban: string | null, stand: number | null, bis: string | null, ausgeschlossen = false) => {
      const [row] = await sql<{ id: string }[]>`insert into bank_accounts (name, purpose, iban, provider, ledger_index, excluded_at)
        values (${name}, ${purpose}, ${iban}, ${purpose === "zahlungsdienstleister" ? "paypal" : null}, ${purpose === "zahlungsdienstleister" ? 1 : null},
                ${ausgeschlossen ? "2026-11-01T00:00:00Z" : null}) returning id`;
      if (bis)
        await sql`insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, closing_balance, added, skipped)
          values (${row!.id}, 'a.csv', ${name.padEnd(64, "0")}, 'camt', '2026-11-01', ${bis}, ${stand}, 1, 0)`;
    };
    await konto("Giro", "geschaeft", "DE02100100100006820101", 1_200_000, "2026-11-19");
    // Älter als drei Tage: Hinweis mit Datum
    await konto("Steuer", "steuer", "DE02120300000000202051", 300_000, "2026-11-10");
    await konto("Rücklage", "ruecklage", "DE02500105170137075030", 500_000, "2026-11-19");
    await konto("Privat", "privat", "DE02370501980001802057", 9_000_000, "2026-11-19");
    await konto("Fremd", "geschaeft", "DE02300209000106531065", null, null, true);
    // Datei ohne Saldo: Stand fehlt
    await konto("N26", "geschaeft", "DE02100110012620392050", null, "2026-11-19");
    await konto("PayPal", "zahlungsdienstleister", null, null, null);
    // Aufgelöst (#2899): Sein letzter Stand ist alt und bleibt es, also weder Zeile noch Hinweis
    await konto("Altes Giro", "geschaeft", "DE02200505501015871393", 0, "2026-09-30");
    await sql`update bank_accounts set closed_on = '2026-09-30' where name = 'Altes Giro'`;

    const stand = await konten.kontostaende("2026-11-20");
    expect(stand.konten.map((k) => [k.name, k.zweck, k.stand, k.alt])).toEqual([
      ["Giro", "geschaeft", 1_200_000, false],
      ["N26", "geschaeft", null, false],
      ["PayPal", "zahlungsdienstleister", 0, false],
      ["Rücklage", "ruecklage", 500_000, false],
      ["Steuer", "steuer", 300_000, true],
    ]);
    expect(stand).toMatchObject({ bestand: 1_500_000, ruecklage: 500_000 });
  });

  async function rechnung(contactId: string, net: number, issueDate: string, extra: { paymentMethod?: "lastschrift"; sepaMandateId?: string } = {}) {
    const draft = await invoices.createDraft(ACTOR, {
      contactId,
      issueDate,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std." as const, unitPrice: net, taxRate: 1900 as const }],
      ...extra,
    });
    return invoices.finalizeInvoice(ACTOR, draft.id, kleinunternehmerStand);
  }

  async function beleg(marker: number, payment: "bank" | "privat", dueDate: string) {
    const { id } = await documents.uploadDocument(ACTOR, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, marker]), filename: `beleg-${marker}.jpg` });
    await documents.updateDocument(
      ACTOR,
      id,
      mitKontierung({
        supplierName: "Telekom",
        supplierUstId: "",
        invoiceNumber: `B-${marker}`,
        documentDate: "2026-11-02",
        dueDate,
        category: "telefon",
        payment,
        note: "",
        amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
      }),
    );
    await documents.bookDocument(ACTOR, id);
    return id;
  }

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "Forderungen, Verbindlichkeiten und überfällige Forderungen (%s, %s)",
    async (kontenrahmen, versteuerung) => {
      await firma(sql, { kontenrahmen, versteuerung });
      const contactId = await kunde(contacts);
      // 1.190 €, fällig 16.11. (02.11. + 14 Tage): überfällig
      const ueberfaellig = await rechnung(contactId, 100_000, "2026-11-02");
      // 2.380 €, zur Hälfte bezahlt, fällig 30.11. (16.11. + 14)
      const teilweise = await rechnung(contactId, 200_000, "2026-11-16");
      await bank.importStatement(ACTOR, dkbCsv([["18.11.26", "Nordwerk", "Abschlag", "1.190,00"]]), null);
      const [tx] = await sql<{ id: string }[]>`select id from bank_transactions`;
      await bank.allocate(ACTOR, { kind: "invoice", transactionId: tx!.id, invoiceId: teilweise.id, amount: 119_000 });
      // Storniert: nichts mehr offen
      const storniert = await rechnung(contactId, 50_000, "2026-11-16");
      await invoices.cancelInvoice(ACTOR, storniert.id, "2026-11-17");
      const telekom = await beleg(1, "bank", "2026-11-25");
      await beleg(2, "privat", "2026-11-25");

      const k = await kontext.ladeKontext("2026-11-20", "13w");
      const posten = await offene.offenePostenPosten(k, { ueberfaellige: true });
      const ist = versteuerung === "ist";
      expect(posten).toEqual([
        {
          // Freitag, 20.11.: nächster Werktag ist Montag, der 23.
          datum: "2026-11-23",
          betrag: 119_000,
          richtung: "ein",
          text: `${ueberfaellig.number} · Nordwerk Software GmbH`,
          quelle: { art: "rechnung", id: ueberfaellig.id },
          sicherheit: "geschaetzt",
          ueberfaellig: true,
          faellig: "2026-11-16",
          ...(ist ? { steuer: { betrag: 19_000, datum: "2026-11-23", mitZahlung: true } } : {}),
          kunde: { id: contactId, name: "Nordwerk Software GmbH" },
        },
        {
          datum: "2026-11-30",
          betrag: 119_000,
          richtung: "ein",
          text: `${teilweise.number} · Nordwerk Software GmbH`,
          quelle: { art: "rechnung", id: teilweise.id },
          sicherheit: "erwartet",
          ...(ist ? { steuer: { betrag: 19_000, datum: "2026-11-30", mitZahlung: true } } : {}),
          kunde: { id: contactId, name: "Nordwerk Software GmbH" },
        },
        { datum: "2026-11-25", betrag: 11_900, richtung: "aus", text: "B-1 · Telekom", quelle: { art: "beleg", id: telekom }, sicherheit: "fest" },
      ]);

      const ohne = await offene.offenePostenPosten(k, { ueberfaellige: false });
      expect(ohne.map((p) => p.quelle.id)).toEqual([teilweise.id, telekom]);
    },
    30_000,
  );

  it("eine Erstattung an den Kunden nach dem Storno einer bezahlten Rechnung bleibt ohne überfällige Forderungen ein Ausgang", async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const contactId = await kunde(contacts);
    const bezahlt = await rechnung(contactId, 100_000, "2026-10-01");
    await bank.importStatement(ACTOR, dkbCsv([["05.10.26", "Nordwerk", "Rechnung", "1.190,00"]]), null);
    const [tx] = await sql<{ id: string }[]>`select id from bank_transactions`;
    await bank.allocate(ACTOR, { kind: "invoice", transactionId: tx!.id, invoiceId: bezahlt.id, amount: 119_000 });
    await invoices.cancelInvoice(ACTOR, bezahlt.id, "2026-10-20");
    const k = await kontext.ladeKontext("2026-11-20", "13w");
    for (const ueberfaellige of [true, false]) {
      const posten = await offene.offenePostenPosten(k, { ueberfaellige });
      expect(posten.map((p) => [p.betrag, p.richtung])).toEqual([[119_000, "aus"]]);
      // Ein Szenario verschiebt Zahlungen des Kunden, nicht die Erstattung an ihn (#2539)
      expect(posten[0]).not.toHaveProperty("kunde");
    }
  }, 30_000);

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "Zahlungsverhalten: Forderung steht beim Median der Tage über Fälligkeit, ab drei bezahlten Rechnungen, nur mit Schalter; Lastschrift bleibt bei der Fälligkeit (%s, %s)",
    async (kontenrahmen, versteuerung) => {
      await firma(sql, { kontenrahmen, versteuerung });
      await sql`update company set glaeubiger_id = 'DE98ZZZ09999999999', bic = 'COBADEFFXXX', bank = 'Commerzbank'`;
      const contactId = await kunde(contacts);
      // Drei bezahlte Rechnungen, fällig 14 Tage nach Rechnungsdatum, bezahlt 5, 12 und 20 Tage danach
      const bezahlte: [string, string][] = [
        ["2026-01-02", "2026-01-21"],
        ["2026-01-05", "2026-01-31"],
        ["2026-01-09", "2026-02-12"],
      ];
      for (const [i, [datum, zahltagIso]] of bezahlte.entries()) {
        const r = await rechnung(contactId, 100_000, datum);
        const dkbDatum = `${zahltagIso.slice(8, 10)}.${zahltagIso.slice(5, 7)}.${zahltagIso.slice(2, 4)}`;
        await bank.importStatement(ACTOR, dkbCsv([[dkbDatum, "Nordwerk", `Zahlung ${i}`, "1.190,00"]]), null);
        const [tx] = await sql<{ id: string }[]>`select id from bank_transactions where purpose = ${`Zahlung ${i}`}`;
        await bank.allocate(ACTOR, { kind: "invoice", transactionId: tx!.id, invoiceId: r.id, amount: 119_000 });
      }
      // Neu: fällig Freitag, 27.02.; dazu eine Rechnung per Lastschrift mit demselben Fälligkeitstag
      const neu = await rechnung(contactId, 100_000, "2026-02-13");
      const mandateId = await mandates.createMandate(
        ACTOR,
        contactId,
        {
          reference: "KD-1042-01",
          signedOn: "2026-01-02",
          scheme: "CORE",
          firstSequence: "FRST",
          debtorName: "Nordwerk Software GmbH",
          debtorIban: "DE02120300000000202051",
        },
        "2026-02-16",
      );
      const lastschrift = await rechnung(contactId, 100_000, "2026-02-13", { paymentMethod: "lastschrift", sepaMandateId: mandateId });

      const k = await kontext.ladeKontext("2026-02-16", "13w");
      const posten = await offene.offenePostenPosten(k, { ueberfaellige: true });
      const mit = posten.find((p) => p.quelle.id === neu.id)!;
      expect(mit).toMatchObject({ datum: "2026-03-11", zahlungsverhalten: { faellig: "2026-02-27", tage: 12 } });
      if (versteuerung === "ist") expect(mit.steuer).toEqual({ betrag: 19_000, datum: "2026-03-11", mitZahlung: true });
      else expect(mit.steuer).toBeUndefined();
      // Ein Szenario verschiebt, was der Kunde überweist, nicht was man selbst einzieht (#2539)
      expect(mit.kunde).toEqual({ id: contactId, name: "Nordwerk Software GmbH" });
      expect(posten.find((p) => p.quelle.id === lastschrift.id)!.kunde).toBeUndefined();

      const ls = posten.find((p) => p.quelle.id === lastschrift.id)!;
      expect(ls).toMatchObject({ datum: "2026-02-27" });
      expect(ls).not.toHaveProperty("zahlungsverhalten");

      // Ohne den Schalter die heutige Vorschau
      const [aus] = await offene.offenePostenPosten({ ...k, zahlungsverhalten: false }, { ueberfaellige: true });
      expect(aus).toMatchObject({ datum: "2026-02-27" });
      expect(aus).not.toHaveProperty("zahlungsverhalten");

      // Ein Kunde mit nur zwei bezahlten Rechnungen bleibt bei der Fälligkeit
      const wenig = await kunde(contacts);
      for (const [i, [datum, zahltagIso]] of bezahlte.slice(0, 2).entries()) {
        const r = await rechnung(wenig, 100_000, datum);
        const dkbDatum = `${zahltagIso.slice(8, 10)}.${zahltagIso.slice(5, 7)}.${zahltagIso.slice(2, 4)}`;
        await bank.importStatement(ACTOR, dkbCsv([[dkbDatum, "Wenig", `Wenig ${i}`, "1.190,00"]]), null);
        const [tx] = await sql<{ id: string }[]>`select id from bank_transactions where purpose = ${`Wenig ${i}`}`;
        await bank.allocate(ACTOR, { kind: "invoice", transactionId: tx!.id, invoiceId: r.id, amount: 119_000 });
      }
      const wenigNeu = await rechnung(wenig, 100_000, "2026-02-13");
      const alle = await offene.offenePostenPosten(await kontext.ladeKontext("2026-02-16", "13w"), { ueberfaellige: true });
      expect(alle.find((p) => p.quelle.id === wenigNeu.id)).toMatchObject({ datum: "2026-02-27" });

      // Eine Erstattung nach dem Storno einer bezahlten Rechnung bleibt bei der Fälligkeit, auch wenn der Kunde
      // inzwischen drei bezahlte Rechnungen hat.
      const storniert = await rechnung(contactId, 100_000, "2026-02-13");
      await bank.createCashInvoiceEntry(ACTOR, { invoiceId: storniert.id, date: "2026-02-14", amount: 119_000 }, "2026-02-14");
      const storno = await invoices.cancelInvoice(ACTOR, storniert.id, "2026-02-15");
      const mitErstattung = await offene.offenePostenPosten(k, { ueberfaellige: true });
      const erstattung = mitErstattung.find((p) => p.quelle.id === storno.id)!;
      // Der Storno ist am 15.02. fällig; überfällig steht er am nächsten Werktag, nicht am Median 12 Tage später.
      expect(erstattung).toMatchObject({ datum: "2026-02-17", richtung: "aus" });
      expect(erstattung).not.toHaveProperty("zahlungsverhalten");
    },
    60_000,
  );

  it("Ratenzahlung: jede offene Rate zu ihrem Termin, ohne den Aufschlag aus dem Zahlungsverhalten (#4065)", async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const contactId = await kunde(contacts);
    const r = await rechnung(contactId, 100_000, "2026-01-02");
    const installments = [
      { dueDate: "2026-02-10", amount: 59_500 },
      { dueDate: "2026-03-10", amount: 59_500 },
    ];
    await invoices.ratenzahlungVereinbaren(ACTOR, { invoiceId: r.id, installments }, "2026-01-20");

    // Der Kunde zahlt sonst 12 Tage zu spät; vereinbart sind die Raten trotzdem zum Termin
    const k = await kontext.ladeKontext("2026-02-02", "13w");
    const posten = await offene.offenePostenPosten(k, { ueberfaellige: true });
    expect(posten.map((p) => [p.datum, p.betrag, p.steuer?.betrag, p.sicherheit])).toEqual([
      ["2026-02-10", 59_500, 9_500, "erwartet"],
      ["2026-03-10", 59_500, 9_500, "erwartet"],
    ]);
    expect(posten[0]!.text).toContain("Rate 1 von 2");
    expect(offene.zahltErfahrungsgemaess({ open: 59_500, rate: { nr: 1, von: 2 } }, 12)).toBeUndefined();
    expect(offene.zahltErfahrungsgemaess({ open: 59_500 }, 12)).toBe(12);
  });

  it("Zahlungsverhalten: länger als 12 Monate zurückliegende Zahlungen zählen nicht für den Median (#2759)", async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const contactId = await kunde(contacts);
    // Bezahlt nach 5, 12 und 20 Tagen, aber alle drei Zahlungen liegen vor dem 16.02.2025, also älter als 12 Monate
    for (const [datum, zahltag] of [
      ["2024-01-02", "2024-01-21"],
      ["2025-01-05", "2025-01-31"],
      ["2023-01-09", "2023-02-12"],
    ] as const) {
      const r = await rechnung(contactId, 100_000, datum);
      await bank.createCashInvoiceEntry(ACTOR, { invoiceId: r.id, date: zahltag, amount: 119_000 }, zahltag);
    }
    const neu = await rechnung(contactId, 100_000, "2026-02-13");
    const posten = await offene.offenePostenPosten(await kontext.ladeKontext("2026-02-16", "13w"), { ueberfaellige: true });
    const offen = posten.find((p) => p.quelle.id === neu.id)!;
    expect(offen).toMatchObject({ datum: "2026-02-27" });
    expect(offen).not.toHaveProperty("zahlungsverhalten");
  }, 60_000);
});
