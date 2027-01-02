import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { kleinunternehmerGespeichertAm } from "../../db/test-protokoll.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today as heute } from "../../today.ts";

/*
 * #4621: Einfuhrumsatzsteuer auf einem offenen Beleg aus Lexware Office ist mit der Zahlung gezahlte Vorsteuer (§ 9b Abs. 1 EStG,
 * § 15 Abs. 1 Satz 1 Nr. 2 UStG), ohne Vorsteuerabzug bleibt sie Betriebsausgabe. Beträge erfunden, von Hand gerechnet.
 */

const ACTOR = "test-user";
const CUTOFF = "2025-12-31";
const HEADER = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;

type Position = { name: string; rate: number; net: number; tax: number };
const EINFUHR: Position = { name: "Einfuhrumsatzsteuer", rate: 0, net: 20_000, tax: 0 };
const ZOLL: Position = { name: "Zölle und Einfuhrabgaben", rate: 0, net: 4_500, tax: 0 };
const PORTO: Position = { name: "Porto", rate: 1900, net: 1_000, tax: 190 };

describe.skipIf(!testDatabaseUrl)("Übernahme offener Belege mit Einfuhrumsatzsteuer (Postgres)", { timeout: 60_000 }, () => {
  let sql: postgres.Sql;
  let legacy: typeof import("./legacy-open.ts");
  let bank: typeof import("../bank/index.ts");
  let figures: typeof import("../umsatzsteuer/vat-figures.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let abgleich: typeof import("../auswertungen/abgleich.ts");
  let storage: typeof import("../../storage.ts");
  let importId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    legacy = await import("./legacy-open.ts");
    bank = await import("../bank/index.ts");
    figures = await import("../umsatzsteuer/vat-figures.ts");
    reports = await import("../auswertungen/reports.ts");
    abgleich = await import("../auswertungen/abgleich.ts");
    storage = await import("../../storage.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate write_offs, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, document_amounts, documents,
      legacy_voucher_payments, lexoffice_voucher_files, lexoffice_vouchers, lexoffice_imports, contact_versions, contacts, company,
      seals, audit_log, audit_chain cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, kontenrahmen, versteuerung, rechtsform)
      values (1, 'Nordlicht', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'DE89370400440532013000', 'SKR03', 'ist',
        'einzelunternehmen')`;
    const [run] = await sql`insert into lexoffice_imports (status, progress, source) values ('fertig', '{}'::jsonb, 'lexoffice') returning id`;
    importId = run!.id as string;
  });

  /** Offener Beleg aus Lexware Office vom 10.12.2025, übernommen; `serviceDate` weicht nur beim Wechsel des Kleinunternehmers ab */
  async function uebernommen(positionen: Position[], serviceDate: string | null = null) {
    const saetze = [...new Set(positionen.map((p) => p.rate))];
    const summe = (key: "net" | "tax", rate?: number) => positionen.filter((p) => rate === undefined || p.rate === rate).reduce((s, p) => s + p[key], 0);
    const gross = summe("net") + summe("tax");
    const [voucher] =
      await sql`insert into lexoffice_vouchers (lexoffice_id, source, import_id, type, direction, number, date, due_date, service_from, service_to,
        status, contact_name, net, tax, gross, taxes, categories, payment, raw)
      values (${crypto.randomUUID()}, 'lexoffice', ${importId}, 'purchaseinvoice', 'ausgabe', 'ZOLL-1', '2025-12-10', '2026-01-15', ${serviceDate}, ${serviceDate},
        'open', 'Hauptzollamt Beispiel', ${summe("net")}, ${summe("tax")}, ${gross},
        ${JSON.stringify(saetze.map((rate) => ({ rate, net: summe("net", rate), tax: summe("tax", rate) })))}::jsonb,
        ${JSON.stringify(positionen.map((p) => ({ categoryId: `cat-${p.name}`, ...p })))}::jsonb,
        ${JSON.stringify({ status: "open", openAmount: Math.abs(gross), paidDate: null, items: [] })}::jsonb, '{"taxType":"net"}'::jsonb)
      returning id`;
    const sha = await storage.storeFile(new TextEncoder().encode("%PDF-1.4\n% ZOLL-1\n%%EOF\n"));
    await sql`insert into lexoffice_voucher_files (voucher_id, role, filename, mime_type, sha256, size)
      values (${voucher!.id}, 'pdf', 'ZOLL-1.pdf', 'application/pdf', ${sha}, 20)`;
    const [result] = await legacy.takeOverAll(ACTOR, CUTOFF);
    expect(result).toEqual({ number: "ZOLL-1" });
    const [doc] = await sql`select id, note from documents where lexoffice_voucher_id = ${voucher!.id}`;
    const kategorien = (await sql`select category, tax_rate, net, tax from document_splits where document_id = ${doc!.id} order by position`).map((s) => [
      s.category,
      s.tax_rate,
      Number(s.net),
      Number(s.tax),
    ]);
    return { id: doc!.id as string, note: doc!.note as string, kategorien };
  }

  async function bezahlt(documentId: string, cents: number) {
    const betrag = (-cents / 100).toFixed(2).replace(".", ",");
    const row = [
      "15.01.26",
      "15.01.26",
      "Gebucht",
      "Nordlicht",
      "Hauptzollamt Beispiel",
      "ZOLL-1",
      cents < 0 ? "Eingang" : "Ausgang",
      "DE02100100100006820101",
      betrag,
      "",
      "",
      "",
    ];
    const bytes = new TextEncoder().encode(`${HEADER}${row.map((c) => `"${c}"`).join(";")}\n`);
    await bank.importStatement(ACTOR, { bytes, filename: "januar.csv" }, null);
    const [tx] = await sql`select id from bank_transactions`;
    await bank.allocate(ACTOR, { kind: "document", transactionId: tx!.id as string, documentId, amount: -cents });
  }

  /** Zeilen der EÜR mit Betrag und der Gewinn; EÜR aus Zahlungen und aus dem Journal müssen übereinstimmen */
  async function euer() {
    const e = await abgleich.euerAbgleich(2026);
    expect(e.hinweise).toEqual([]);
    expect(abgleich.abweichungen(e.zeilen)).toEqual([]);
    expect(abgleich.abweichungen((await abgleich.abgleichJahr(2026, heute())).zeilen)).toEqual([]);
    const zeilen = await reports.euerForYear(2026);
    return { ...Object.fromEntries(zeilen.ausgaben.filter((l) => l.amount !== 0).map((l) => [l.key, l.amount])), gewinn: zeilen.gewinn };
  }

  /** Kz 62 im Monat des Belegs, der Übernahme und der Zahlung: Lexware Office hat sie schon gemeldet */
  const kz62 = async () => [
    (await figures.computeVatFigures({ year: 2025, month: 12 })).kz62,
    (await figures.computeVatFigures({ year: 2026, month: 1 })).kz62,
  ];

  describe.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s, %s", (kontenrahmen, versteuerung) => {
    beforeEach(async () => {
      await sql`update company set kontenrahmen = ${kontenrahmen}, versteuerung = ${versteuerung}`;
    });

    it("nur Einfuhrumsatzsteuer: mit der Zahlung gezahlte Vorsteuer, nicht noch einmal in Kz 62", async () => {
      const beleg = await uebernommen([EINFUHR]);
      expect(beleg.kategorien).toEqual([["einfuhrumsatzsteuer", 0, 20_000, 0]]);
      expect(beleg.note).toBe("Aus Lexware Office übernommen; die Vorsteuer ist dort schon angemeldet.");
      await bezahlt(beleg.id, 20_000);
      expect(await euer()).toEqual({ vorsteuer: 20_000, gewinn: -20_000 });
      expect(await kz62()).toEqual([0, 0]);
    });

    it("mit Zoll und Porto: nur ihre Position ist Vorsteuer, die übrigen behalten ihre Kategorie", async () => {
      const beleg = await uebernommen([EINFUHR, ZOLL, PORTO]);
      expect(beleg.kategorien).toEqual([
        ["porto", 1900, 1_000, 190],
        ["einfuhrumsatzsteuer", 0, 20_000, 0],
        ["sonstiges", 0, 4_500, 0],
      ]);
      await bezahlt(beleg.id, 25_690);
      expect(await euer()).toEqual({ vorsteuer: 20_190, "ausgabe:porto": 1_000, "ausgabe:sonstiges": 4_500, gewinn: -25_690 });
      expect(await kz62()).toEqual([0, 0]);
    });

    it.each(["kleinunternehmer", "ohne_vorsteuerabzug"])("ohne Vorsteuerabzug (%s) bleibt der Betrag Betriebsausgabe", async (spalte) => {
      await sql`update company set ${sql(spalte)} = true`;
      const beleg = await uebernommen([EINFUHR, PORTO]);
      expect(beleg.kategorien).toEqual([
        ["porto", 1900, 1_000, 190],
        ["sonstiges", 0, 20_000, 0],
      ]);
      await bezahlt(beleg.id, 21_190);
      expect(await euer()).toEqual({ "ausgabe:porto": 1_190, "ausgabe:sonstiges": 20_000, gewinn: -21_190 });
      expect(await kz62()).toEqual([0, 0]);
    });
  });

  it("Leistung erst nach dem Wechsel zur Regelbesteuerung: Vorsteuer, und die Notiz nennt die fehlende Anmeldung", async () => {
    await sql`update company set regelbesteuerung_ab = '2026-01-01'`;
    const beleg = await uebernommen([EINFUHR], "2026-01-10");
    expect(beleg.kategorien).toEqual([["einfuhrumsatzsteuer", 0, 20_000, 0]]);
    // § 15 Abs. 1 Satz 1 Nr. 2 UStG verlangt anders als Nr. 1 weder Rechnung noch Zahlung
    expect(beleg.note).toBe(
      "Aus Lexware Office übernommen; die Vorsteuer ist dort nicht angemeldet (Kleinunternehmer am Belegdatum), trage sie für die Zeit der Einfuhr nach (Kz 62).",
    );
  });

  it("dasselbe mit Porto: die Notiz nennt beide Zeiträume", async () => {
    await sql`update company set regelbesteuerung_ab = '2026-01-01'`;
    const { note } = await uebernommen([EINFUHR, PORTO], "2026-01-10");
    expect(note).toContain("trage sie für die Zeit nach, in der du Leistung und Rechnung beide hattest");
    expect(note).toMatch(/für die Zeit der Zahlung; die Einfuhrumsatzsteuer für die Zeit der Einfuhr \(Kz 62\)\.$/);
  });

  it.each(["kleinunternehmer", "ohne_vorsteuerabzug"])("ohne Vorsteuerabzug (%s) mit Zoll: eine Position „Sonstiges“", async (spalte) => {
    await sql`update company set ${sql(spalte)} = true`;
    const beleg = await uebernommen([EINFUHR, ZOLL]);
    expect(beleg.kategorien).toEqual([["sonstiges", 0, 24_500, 0]]);
    expect(beleg.note).toBe("Aus Lexware Office übernommen.");
  });

  it("Gutschrift nach dem Wechsel zur Regelbesteuerung: nachtragen für die Zeit der Gutschrift", async () => {
    await sql`update company set regelbesteuerung_ab = '2026-01-01'`;
    const { note } = await uebernommen([{ ...EINFUHR, net: -20_000 }], "2026-01-10");
    expect(note).toContain("trage sie für die Zeit der Gutschrift nach");
    expect(note).not.toContain("Einfuhr");
  });

  it("Gutschrift: die Erstattung mindert die gezahlte Vorsteuer, Kz 62 bleibt 0", async () => {
    const beleg = await uebernommen([{ ...EINFUHR, net: -20_000 }]);
    expect(beleg.kategorien).toEqual([["einfuhrumsatzsteuer", 0, -20_000, 0]]);
    await bezahlt(beleg.id, -20_000);
    expect(await euer()).toEqual({ vorsteuer: -20_000, gewinn: 20_000 });
    expect(await kz62()).toEqual([0, 0]);
  });

  it("GmbH: passen die Kategorien nicht zu den Beträgen, nennt die Notiz keine falsche Kategorie", async () => {
    await sql`update company set rechtsform = 'gmbh'`;
    const beleg = await uebernommen([EINFUHR, { ...ZOLL, name: "Porto", net: -500 }]);
    expect(beleg.kategorien).toEqual([["sonstiges", 0, 19_500, 0]]);
    expect(beleg.note).toMatch(/passen nicht zu den Beträgen, deshalb steht alles in einer Kategorie\.$/);
  });

  it("Leistung erst nach dem Wechsel zum Kleinunternehmer: Betriebsausgabe, und die Notiz nennt die zu berichtigende Anmeldung", async () => {
    await sql`update company set firmendaten_gespeichert_at = now()`;
    await kleinunternehmerGespeichertAm(sql, "2026-01-10");
    const beleg = await uebernommen([EINFUHR], "2026-01-10");
    expect(beleg.kategorien).toEqual([["sonstiges", 0, 20_000, 0]]);
    expect(beleg.note).toContain("nimm sie mit einer berichtigten Voranmeldung zurück");
  });
});
