import { mapSevVoucher, type SevVoucher, type SevVoucherPos } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today as heute } from "../../today.ts";

/*
 * #3629: Ein übernommener offener Ausgabebeleg trägt die Kategorie je Position des alten Belegs, nicht eine für alles.
 * Netto und Steuer je Satz bleiben die des Belegs. Erwartet ist alles von Hand gerechnet, die Beträge sind erfunden.
 */

const ACTOR = "test-user";
const CUTOFF = "2025-12-31";
const HEADER = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;

/** Nummer in SKR03 und SKR04 */
const KONTEN = {
  buero: ["4930", "6815"],
  literatur: ["4940", "6820"],
  bewirtung: ["4650", "6640"],
  bewirtungNicht: ["4654", "6644"],
  geschenkNicht: ["4635", "6620"],
} as const;
type Konto = keyof typeof KONTEN;
/** Konto, Satz in Prozent, Netto und Steuer in Cent */
type Position = [konto: Konto, rate: number, net: number, tax: number];

const euro = (cents: number) => (cents / 100).toFixed(2);

describe.skipIf(!testDatabaseUrl)("Übernahme offener Belege mit einer Kategorie je Position (Postgres)", { timeout: 60_000 }, () => {
  let sql: postgres.Sql;
  let legacy: typeof import("./legacy-open.ts");
  let bank: typeof import("../bank/index.ts");
  let figures: typeof import("../umsatzsteuer/vat-figures.ts");
  let journal: typeof import("../auswertungen/euer-journal.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let abgleich: typeof import("../auswertungen/abgleich.ts");
  let storage: typeof import("../../storage.ts");
  let importId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    legacy = await import("./legacy-open.ts");
    bank = await import("../bank/index.ts");
    figures = await import("../umsatzsteuer/vat-figures.ts");
    journal = await import("../auswertungen/euer-journal.ts");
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
      sevdesk_accounting_types, legacy_voucher_payments, lexoffice_voucher_files, lexoffice_vouchers, lexoffice_imports, contact_versions, contacts, company,
      seals, audit_log, audit_chain cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, kontenrahmen, versteuerung, rechtsform)
      values (1, 'Nordlicht', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'DE89370400440532013000', 'SKR03', 'ist',
        'einzelunternehmen')`;
    const [run] = await sql`insert into lexoffice_imports (status, progress, source) values ('fertig', '{}'::jsonb, 'sevdesk') returning id`;
    importId = run!.id as string;
    for (const [id, [skr03, skr04]] of Object.entries(KONTEN)) {
      const raw = { id, objectName: "AccountingType", skr03, skr04 };
      await sql`insert into sevdesk_accounting_types (import_id, accounting_type_id, raw) values (${importId}, ${id}, ${JSON.stringify(raw)}::jsonb)`;
    }
  });

  type Archiv = {
    source: "sevdesk" | "lexoffice";
    id: string;
    number: string;
    type: string;
    net: number;
    tax: number;
    gross: number;
    taxes: unknown;
    categories: unknown;
    raw: unknown;
  };

  async function store(v: Archiv) {
    const [row] = await sql`insert into lexoffice_vouchers (lexoffice_id, source, import_id, type, direction, number, date, due_date, status, contact_name,
        net, tax, gross, taxes, categories, payment, raw)
      values (${v.id}, ${v.source}, ${importId}, ${v.type}, 'ausgabe', ${v.number}, '2025-12-10', '2025-12-10', 'open', 'Kontor Süd', ${v.net}, ${v.tax}, ${v.gross},
        ${JSON.stringify(v.taxes)}::jsonb, ${JSON.stringify(v.categories)}::jsonb,
        ${JSON.stringify({ status: "open", openAmount: Math.abs(v.gross), paidDate: null, items: [] })}::jsonb, ${JSON.stringify(v.raw)}::jsonb)
      returning id`;
    const sha = await storage.storeFile(new TextEncoder().encode(`%PDF-1.4\n% ${v.number}\n%%EOF\n`));
    await sql`insert into lexoffice_voucher_files (voucher_id, role, filename, mime_type, sha256, size)
      values (${row!.id}, 'pdf', ${`${v.number}.pdf`}, 'application/pdf', ${sha}, 20)`;
    return row!.id as string;
  }

  /** Beleg aus sevDesk über den echten Abbilder; `alt` wie vor #3637 archiviert, das Trinkgeld nur in der Antwort */
  async function sevdesk(
    number: string,
    positions: Position[],
    { version = "1.0", tip = 0, alt = false, rest = 0 }: { version?: "1.0" | "2.0"; tip?: number; alt?: boolean; rest?: number } = {},
  ) {
    const tax = positions.reduce((s, p) => s + p[3], 0);
    const net = positions.reduce((s, p) => s + p[2], 0) + rest;
    const sign = net < 0 ? -1 : 1;
    const raw = {
      id: number,
      description: number,
      voucherDate: "2025-12-10",
      status: "100",
      creditDebit: "C",
      voucherType: "VOU",
      sumNet: euro(net),
      sumTax: euro(tax),
      sumGross: euro(net + tax + sign * tip),
      tip: tip ? euro(tip) : null,
    } as unknown as SevVoucher;
    const rows = positions.map(([konto, rate, posNet, posTax], i) => ({
      id: `${number}-${i}`,
      ...(version === "2.0"
        ? { accountDatev: { id: `d-${konto}`, objectName: "AccountDatev", number03: KONTEN[konto][0], number: KONTEN[konto][1] } }
        : { accountingType: { id: konto, objectName: "AccountingType" } }),
      taxRate: String(rate),
      sumNet: euro(posNet),
      sumTax: euro(posTax),
      sumGross: euro(posNet + posTax),
    })) as unknown as SevVoucherPos[];
    const { voucher: v } = mapSevVoucher(alt ? { ...raw, tip: null } : raw, rows);
    return store({
      ...v,
      source: "sevdesk",
      id: v.lexofficeId,
      categories: v.categories.map((c) => ({ ...c, name: "" })),
      raw: { ...raw, positions: rows },
    });
  }

  async function lexoffice(number: string, items: { name: string; rate: number; net: number; tax: number }[], taxes = items.map(({ name: _, ...t }) => t)) {
    const net = taxes.reduce((s, t) => s + t.net, 0);
    const tax = taxes.reduce((s, t) => s + t.tax, 0);
    return store({
      source: "lexoffice",
      id: crypto.randomUUID(),
      number,
      type: "purchaseinvoice",
      net,
      tax,
      gross: net + tax,
      taxes,
      categories: items.map((i) => ({ categoryId: i.name, ...i })),
      raw: { taxType: "net" },
    });
  }

  async function takeOver(voucherId: string) {
    const [result] = await legacy.takeOverAll(ACTOR, CUTOFF);
    expect(result).not.toHaveProperty("error");
    const [doc] = await sql`select id, net, tax, gross, note, vorsteuer_abzug, vorsteuer_anteil from documents where lexoffice_voucher_id = ${voucherId}`;
    return doc as unknown as { id: string; net: number; tax: number; gross: number; note: string; vorsteuer_abzug: boolean; vorsteuer_anteil: number | null };
  }

  const splits = async (id: string) =>
    (await sql`select category, tax_rate, net, tax from document_splits where document_id = ${id} order by position`).map((s) => [
      s.category,
      s.tax_rate,
      Number(s.net),
      Number(s.tax),
    ]);
  const amounts = async (id: string) =>
    (await sql`select tax_rate, net, tax, vorsteuer_anteil from document_amounts where document_id = ${id} order by tax_rate desc`).map((a) => [
      a.tax_rate,
      Number(a.net),
      Number(a.tax),
      a.vorsteuer_anteil,
    ]);

  async function pay(documentId: string, cents: number, date = "15.01.26") {
    const row = [
      date,
      date,
      "Gebucht",
      "Nordlicht",
      "Kontor Süd",
      `Zahlung ${date}`,
      "Ausgang",
      "DE02100100100006820101",
      euro(-cents).replace(".", ","),
      "",
      "",
      "",
    ];
    const bytes = new TextEncoder().encode(`${HEADER}${row.map((c) => `"${c}"`).join(";")}\n`);
    await bank.importStatement(ACTOR, { bytes, filename: `${date}-${cents}.csv` }, null);
    const [tx] = await sql`select id from bank_transactions order by created_at desc limit 1`;
    await bank.allocate(ACTOR, { kind: "document", transactionId: tx!.id as string, documentId, amount: -cents });
  }

  async function euer() {
    const zeilen = await reports.euerForYear(2026);
    const zeile = (key: string) => zeilen.ausgaben.find((l) => l.key === key)?.amount ?? 0;
    return {
      vorsteuer: zeile("vorsteuer"),
      buero: zeile("ausgabe:buero"),
      bewirtung: zeile("ausgabe:bewirtung"),
      bewirtungNicht: zeilen.bewirtungNichtAbziehbar,
      geschenkeNicht: zeilen.geschenkeNichtAbziehbar,
      gewinn: zeilen.gewinn,
    };
  }

  async function ohneAbweichung() {
    const e = await abgleich.euerAbgleich(2026);
    expect(e.hinweise).toEqual([]);
    expect(abgleich.abweichungen(e.zeilen)).toEqual([]);
    expect(abgleich.abweichungen((await abgleich.abgleichJahr(2026, heute())).zeilen)).toEqual([]);
  }

  describe.each([
    ["1.0", "SKR03", "ist"],
    ["2.0", "SKR04", "soll"],
  ] as const)("Buchhaltungsversion %s, %s, %s", (version, kontenrahmen, versteuerung) => {
    beforeEach(async () => {
      await sql`update company set kontenrahmen = ${kontenrahmen}, versteuerung = ${versteuerung}`;
    });

    it("Büro und Bewirtung im selben Satz: jede Position behält ihre Kategorie, die EÜR kürzt nur die Bewirtung", async () => {
      const positions: Position[] = [
        ["buero", 19, 10_000, 1_900],
        ["bewirtung", 19, 5_000, 950],
      ];
      const doc = await takeOver(await sevdesk("P-1", positions, { version }));
      expect(doc).toMatchObject({ net: 15_000, tax: 2_850, gross: 17_850 });
      expect(await amounts(doc.id)).toEqual([[1900, 15_000, 2_850, 10_000]]);
      expect(await splits(doc.id)).toEqual([
        ["buero", 1900, 10_000, 1_900],
        ["bewirtung", 1900, 5_000, 950],
      ]);
      await pay(doc.id, 17_850);
      expect(await euer()).toEqual({ vorsteuer: 2_850, buero: 10_000, bewirtung: 3_500, bewirtungNicht: 1_500, geschenkeNicht: 0, gewinn: -16_350 });
      await ohneAbweichung();
    });

    it("verschiedene Sätze: eine Position je Kategorie und Satz, gleiche zusammengefasst", async () => {
      const positions: Position[] = [
        ["literatur", 7, 2_000, 140],
        ["buero", 19, 3_000, 570],
        ["buero", 19, 1_000, 190],
      ];
      const doc = await takeOver(await sevdesk("P-2", positions, { version }));
      expect(await splits(doc.id)).toEqual([
        ["buero", 1900, 4_000, 760],
        ["literatur", 700, 2_000, 140],
      ]);
    });

    it("nicht abziehbare Geschenke verlieren nur ihre eigene Vorsteuer, auch in Teilzahlungen", async () => {
      const positions: Position[] = [
        ["buero", 19, 10_000, 1_900],
        ["geschenkNicht", 19, 8_000, 1_520],
      ];
      const doc = await takeOver(await sevdesk("P-3", positions, { version }));
      expect(doc).toMatchObject({ vorsteuer_abzug: true, vorsteuer_anteil: null });
      expect(await amounts(doc.id)).toEqual([[1900, 18_000, 3_420, null]]);
      const anteile = await sql`select category, vorsteuer_anteil from document_splits where document_id = ${doc.id} order by position`;
      expect([...anteile]).toEqual([
        { category: "buero", vorsteuer_anteil: 10_000 },
        { category: "geschenkeNichtAbziehbar", vorsteuer_anteil: 0 },
      ]);
      await pay(doc.id, 7_777, "15.01.26");
      await pay(doc.id, 21_420 - 7_777, "15.02.26");
      expect(await euer()).toEqual({ vorsteuer: 1_900, buero: 10_000, bewirtung: 0, bewirtungNicht: 0, geschenkeNicht: 9_520, gewinn: -11_900 });
      await ohneAbweichung();
    });

    it("Bewirtung 70 zu 30 neben Büro bleibt eine Bewirtung", async () => {
      const positions: Position[] = [
        ["bewirtung", 19, 7_000, 1_330],
        ["bewirtungNicht", 19, 3_000, 570],
        ["buero", 19, 2_000, 380],
      ];
      const doc = await takeOver(await sevdesk("P-4", positions, { version }));
      expect(await splits(doc.id)).toEqual([
        ["bewirtung", 1900, 10_000, 1_900],
        ["buero", 1900, 2_000, 380],
      ]);
      await pay(doc.id, 14_280);
      expect(await euer()).toMatchObject({ vorsteuer: 2_280, buero: 2_000, bewirtung: 7_000, bewirtungNicht: 3_000 });
    });

    it("nur nicht abzugsfähige Bewirtung neben Büro sperrt den Beleg", async () => {
      const positions: Position[] = [
        ["buero", 19, 10_000, 1_900],
        ["bewirtungNicht", 19, 3_000, 570],
      ];
      await sevdesk("P-5", positions, { version });
      const [item] = await legacy.openLegacyItems(CUTOFF);
      expect(item!.blocker).toMatch(/^Ganz nicht abzugsfähige Bewirtung/);
    });

    it.each([
      ["neuer Abruf", false],
      ["früherer Abruf", true],
    ])("Trinkgeld folgt der größten Position (%s)", async (_name, alt) => {
      const positions: Position[] = [
        ["buero", 19, 1_000, 190],
        ["bewirtung", 19, 6_000, 1_140],
      ];
      const doc = await takeOver(await sevdesk("P-6", positions, { version, tip: 500, alt }));
      expect(await splits(doc.id)).toEqual([
        ["buero", 1900, 1_000, 190],
        ["bewirtung", 1900, 6_000, 1_140],
        ["bewirtung", 0, 500, 0],
      ]);
      expect(doc).toMatchObject({ net: 7_500, tax: 1_330, gross: 8_830 });
      await pay(doc.id, 8_830);
      // Bewirtung 65,00 €: je Satz 70 %, 42,00 € und 3,50 €
      expect(await euer()).toMatchObject({ vorsteuer: 1_330, buero: 1_000, bewirtung: 4_550, bewirtungNicht: 1_950 });
      await ohneAbweichung();
    });

    it("Gutschrift vom Lieferanten: negative Positionen mit ihrer Kategorie", async () => {
      const positions: Position[] = [
        ["buero", 19, -2_000, -380],
        ["literatur", 7, -1_000, -70],
      ];
      const doc = await takeOver(await sevdesk("P-7", positions, { version }));
      expect(await splits(doc.id)).toEqual([
        ["buero", 1900, -2_000, -380],
        ["literatur", 700, -1_000, -70],
      ]);
    });

    it("Rundungscent zwischen Positionen und Beleg trägt die größte Position", async () => {
      const positions: Position[] = [
        ["buero", 19, 3_333, 633],
        ["bewirtung", 19, 1_111, 211],
      ];
      const doc = await takeOver(await sevdesk("P-8", positions, { version, rest: 1 }));
      expect(doc.net).toBe(4_445);
      expect(await splits(doc.id)).toEqual([
        ["buero", 1900, 3_334, 633],
        ["bewirtung", 1900, 1_111, 211],
      ]);
    });

    it("Kategorien, die nicht zu den Beträgen passen, sperren bei EÜR mit Grund", async () => {
      const positions: Position[] = [
        ["buero", 19, 10_000, 1_900],
        ["bewirtung", 19, 5_000, 950],
      ];
      await sevdesk("P-9", positions, { version, rest: 400 });
      expect((await legacy.openLegacyItems(CUTOFF))[0]!.blocker).toMatch(/^Kategorien der Positionen passen nicht/);
    });
  });

  it("Plus und Minus verschiedener Kategorien im selben Satz sperren, dieselbe Kategorie wird verrechnet", async () => {
    await sevdesk("P-13", [
      ["buero", 19, 10_000, 1_900],
      ["bewirtung", 19, -1_000, -190],
    ]);
    expect((await legacy.openLegacyItems(CUTOFF))[0]!.blocker).toMatch(/^Kategorien der Positionen passen nicht/);
    const positions: Position[] = [
      ["buero", 19, 10_000, 1_900],
      ["literatur", 19, 2_000, 380],
      ["buero", 19, -1_000, -190],
    ];
    const doc = await takeOver(await sevdesk("P-14", positions));
    expect(await splits(doc.id)).toEqual([
      ["buero", 1900, 9_000, 1_710],
      ["literatur", 1900, 2_000, 380],
    ]);
  });

  it("eine Kategorie, die sich aufhebt, fällt weg", async () => {
    const positions: Position[] = [
      ["buero", 19, 10_000, 1_900],
      ["bewirtung", 19, 1_000, 190],
      ["bewirtung", 19, -1_000, -190],
    ];
    const doc = await takeOver(await sevdesk("P-18", positions));
    expect(await splits(doc.id)).toEqual([["buero", 1900, 10_000, 1_900]]);
  });

  it("Steuer ohne Netto sperrt, eine Position ganz ohne Betrag nicht", async () => {
    await sevdesk("P-19", [
      ["buero", 19, 10_000, 1_900],
      ["bewirtung", 19, 0, 19],
    ]);
    await sevdesk("P-21", [
      ["buero", 19, 10_000, 1_900],
      ["bewirtungNicht", 19, 0, 0],
    ]);
    const blocker = new Map((await legacy.openLegacyItems(CUTOFF)).map((i) => [i.number, i.blocker]));
    expect(blocker.get("P-19")).toMatch(/^Kategorien der Positionen passen nicht/);
    expect(blocker.get("P-21")).toBeNull();
  });

  it("krumme Teilzahlungen: die Summe je Kategorie bleibt die des Belegs", async () => {
    const positions: Position[] = [
      ["buero", 19, 3_333, 633],
      ["literatur", 7, 2_221, 155],
      ["bewirtung", 19, 1_117, 212],
    ];
    const doc = await takeOver(await sevdesk("P-15", positions));
    await pay(doc.id, 2_501, "15.01.26");
    await pay(doc.id, 7_671 - 2_501, "16.02.26");
    // 11,17 € Bewirtung: 7,82 € abziehbar, 3,35 € nicht
    const e = await euer();
    expect(e.vorsteuer).toBe(1_000);
    expect(e.buero).toBe(3_333);
    expect(e.bewirtung + e.bewirtungNicht).toBe(1_117);
    await ohneAbweichung();
  });

  it("Verrechnung mit einer Gutschrift und Restzahlung: EÜR und Konten je Kategorie", async () => {
    const rechnung = await sevdesk("P-16", [
      ["buero", 19, 10_000, 1_900],
      ["bewirtung", 19, 5_000, 950],
    ]);
    const gutschrift = await sevdesk("P-17", [["buero", 19, -5_000, -950]]);
    await legacy.takeOverAll(ACTOR, CUTOFF);
    const id = async (voucher: string) => (await sql`select id from documents where lexoffice_voucher_id = ${voucher}`)[0]!.id as string;
    await bank.settleDocuments(ACTOR, {
      documentId: await id(rechnung),
      counterDocumentId: await id(gutschrift),
      amount: 5_950,
      date: "2026-01-10",
      note: "Gutschrift P-17",
    });
    await pay(await id(rechnung), 11_900);
    expect(await euer()).toEqual({ vorsteuer: 1_900, buero: 5_000, bewirtung: 3_500, bewirtungNicht: 1_500, geschenkeNicht: 0, gewinn: -10_400 });
    const konten: Record<string, number> = {};
    await journal.euerAusJournal(2026, undefined, false, (_, beitrag) => {
      for (const k of beitrag.konten ?? []) konten[k.konto] = (konten[k.konto] ?? 0) + k.betrag;
    });
    expect(konten).toEqual({ "1576": 1_900, "4930": 5_000, "4650": 5_000 });
  });

  it("Skonto berichtigt nur die Vorsteuer der abziehbaren Position", async () => {
    const positions: Position[] = [
      ["buero", 19, 10_000, 1_900],
      ["geschenkNicht", 19, 10_000, 1_900],
    ];
    const doc = await takeOver(await sevdesk("P-10", positions));
    await pay(doc.id, 23_324);
    await bank.writeOff(ACTOR, { kind: "skontoErhalten", documentId: doc.id, date: "2026-01-15" });
    // 2 % Skonto = 4,76 €, darin 0,76 € Steuer, die Hälfte davon war abziehbar
    expect((await figures.computeVatFigures({ year: 2026, month: 1 })).kz66).toBe(-38);
    await ohneAbweichung();
  });

  it("Kleinunternehmer: keine Position zieht Vorsteuer", async () => {
    await sql`update company set kleinunternehmer = true`;
    const positions: Position[] = [
      ["buero", 19, 10_000, 1_900],
      ["geschenkNicht", 19, 8_000, 1_520],
    ];
    const doc = await takeOver(await sevdesk("P-11", positions));
    expect(doc).toMatchObject({ vorsteuer_abzug: false, vorsteuer_anteil: 0 });
    expect(await amounts(doc.id)).toEqual([[1900, 18_000, 3_420, 0]]);
  });

  it("GmbH: passen die Kategorien nicht, gilt die der größten Position, und die Notiz sagt es", async () => {
    await sql`update company set rechtsform = 'gmbh'`;
    const positions: Position[] = [
      ["buero", 19, 10_000, 1_900],
      ["bewirtung", 19, 5_000, 950],
    ];
    const doc = await takeOver(await sevdesk("P-12", positions, { rest: 400 }));
    expect(await splits(doc.id)).toEqual([["buero", 1900, 15_400, 2_850]]);
    expect(doc.note).toContain("Die Kategorien der Positionen passen nicht zu den Beträgen");
  });

  it("Lexoffice: Kategorie je Position aus ihrem Namen", async () => {
    const id = await lexoffice(
      "L-1",
      [
        { name: "Bürobedarf", rate: 1900, net: 10_000, tax: 1_900 },
        { name: "Bewirtung", rate: 1900, net: 5_000, tax: 950 },
        { name: "Porto", rate: 0, net: 700, tax: 0 },
      ],
      [
        { rate: 1900, net: 15_000, tax: 2_850 },
        { rate: 0, net: 700, tax: 0 },
      ],
    );
    const doc = await takeOver(id);
    expect(await splits(doc.id)).toEqual([
      ["buero", 1900, 10_000, 1_900],
      ["bewirtung", 1900, 5_000, 950],
      ["porto", 0, 700, 0],
    ]);
  });

  it("ein übernommener Beleg ohne lesbare Kategorie steht mit Hinweis in der EÜR, statt still zu fehlen", async () => {
    const doc = await takeOver(await sevdesk("P-20", [["buero", 19, 10_000, 1_900]]));
    await pay(doc.id, 11_900);
    expect((await reports.euerForYear(2026)).importHinweise).toBeUndefined();
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update document_splits set category = null where document_id = ${doc.id}`;
    });
    const hinweis = expect.stringMatching(/P-20.*fehlt/);
    expect((await reports.euerForYear(2026)).importHinweise).toEqual([hinweis]);
    expect((await abgleich.euerAbgleich(2026)).hinweise).toContainEqual(hinweis);
  });

  it("derselbe Hinweis bei einer Verrechnung", async () => {
    const rechnung = await sevdesk("P-22", [["buero", 19, 10_000, 1_900]]);
    const gutschrift = await sevdesk("P-23", [["buero", 19, -1_000, -190]]);
    await legacy.takeOverAll(ACTOR, CUTOFF);
    const id = async (voucher: string) => (await sql`select id from documents where lexoffice_voucher_id = ${voucher}`)[0]!.id as string;
    const documentId = await id(rechnung);
    await bank.settleDocuments(ACTOR, { documentId, counterDocumentId: await id(gutschrift), amount: 1_190, date: "2026-01-20", note: "Gutschrift P-23" });
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update document_splits set category = null where document_id = ${documentId}`;
    });
    expect((await reports.euerForYear(2026)).importHinweise).toEqual([expect.stringMatching(/P-22.*fehlt/)]);
  });

  it("Lexoffice mit § 13b: die Position steht wie die Beträge beim Satz 0", async () => {
    const id = await lexoffice(
      "L-2",
      [
        { name: "Fremdleistungen §13b", rate: 1900, net: 8_000, tax: 0 },
        { name: "Bürobedarf", rate: 1900, net: 1_000, tax: 190 },
      ],
      [{ rate: 1900, net: 9_000, tax: 190 }],
    );
    const doc = await takeOver(id);
    expect(await splits(doc.id)).toEqual([
      ["buero", 1900, 1_000, 190],
      ["fremdleistung", 0, 8_000, 0],
    ]);
  });
});
