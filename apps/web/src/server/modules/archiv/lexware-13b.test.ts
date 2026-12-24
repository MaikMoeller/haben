import { LexofficeClient } from "@haben/import";
import { zipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Eingangsbelege nach § 13b UStG aus Lexware Office (#2706). Dort trägt man den Nettobetrag ein und wählt eine
 * § 13b-Kategorie; die Steuer rechnet Lexware dazu (https://help.lexware.de/de-form/articles/548215). In der Sicherung sieht
 * die Position aus wie jede andere mit 19 %. Der innergemeinschaftliche Erwerb (§ 1a UStG) wird genauso erfasst
 * (https://help.lexware.de/de-form/articles/548213). Der ganze Weg: ZIP der Web-Oberfläche → Archiv → Abgleich. Beträge erfunden.
 */

const ERWERB = "Innergemeinschaftlicher Erwerb";

interface Position {
  category: string;
  amount: number;
  /** Satz, mit dem Lexware rechnet; fehlt = 19 % */
  calcPercent?: number;
  /** Merkmal der Kategorie in Lexware */
  reverseCharge?: boolean;
  /** Kategorie in correctedPostingCategory; sie geht vor (convert.ts) */
  corrected?: { category: string; reverseCharge?: boolean };
}

interface Beleg {
  id: number;
  date: string;
  positions: Position[];
  taxType?: "gross" | "net";
  /** Zahlbetrag laut Lexware; bei § 13b ohne Steuer */
  total: number;
  creditNote?: boolean;
  income?: boolean;
  open?: boolean;
}

const encode = (value: unknown) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
const uuid = (id: number) => `40000000-0000-4000-8000-${String(id).padStart(12, "0")}`;

/** Ein Beleg der Sicherung, Felder wie packages/import/test-fixtures/lexoffice-web/purchase-gross.json */
function eintrag(b: Beleg) {
  const type = `${b.income ? "Sales" : "Purchase"}${b.creditNote ? "CreditNote" : "Invoice"}`;
  const status = b.open ? "open" : "paidoff";
  const file = `dateien/${uuid(b.id)}/1-beleg.pdf`;
  return {
    list: {
      entityId: uuid(b.id),
      entityType: "bookkeepingvoucher",
      entitySubType: type,
      identificationNumber: `B-${b.id}`,
      openAmount: b.open ? -b.total : 0,
      totalGrossAmount: b.total,
      billingStatus: status,
      voucherDate: `${b.date}T00:00:00.000+01:00`,
      contactId: null,
      contactName: "Muster Cloud Ltd.",
    },
    details: {
      identificationNumber: `B-${b.id}`,
      voucherType: type,
      billingStatus: status,
      contactName: "Muster Cloud Ltd.",
      voucherDate: `${b.date}T00:00:00.000+01:00`,
      totalGrossAmount: b.total,
      paymentListItems: b.open ? [{ paymentItemType: "openExpense", amount: b.total }] : [{ paymentItemType: "balanced", amount: 0 }],
      bookkeepingVoucherItems: b.positions.map((p) => ({
        taxRate: { percent: 19, calcPercent: p.calcPercent ?? 19 },
        amount: p.amount,
        postingCategory: {
          postingCategoryId: `cat-${p.category}`,
          name: p.category,
          type: b.income ? "income" : "outgo",
          reverseCharge: p.reverseCharge ?? false,
        },
        correctedPostingCategory: p.corrected
          ? { postingCategoryId: `cat-${p.corrected.category}`, name: p.corrected.category, type: "outgo", reverseCharge: p.corrected.reverseCharge ?? false }
          : null,
      })),
    },
    capsa: { voucherType: type, identificationNumber: `B-${b.id}`, voucherDate: b.date, taxType: b.taxType ?? "gross", totalGrossAmount: b.total },
    files: [{ path: file, filename: "beleg.pdf", mimeType: "application/pdf", role: "anhang" }],
  };
}

/** Buchung ohne Beleg, Felder wie packages/import/test-fixtures/lexoffice-web/financial-purchase.json */
function buchungOhneBeleg(b: Beleg) {
  const { details } = eintrag(b);
  const voucherDate = `${b.date}T00:00:00.000+01:00`;
  const type = "FinancialPurchaseInvoice";
  return {
    list: {
      entityId: uuid(b.id),
      entityType: "financialvoucher",
      entitySubType: type,
      billingStatus: "paid",
      totalGrossAmount: b.total,
      openAmount: 0,
      voucherDate,
    },
    details: {
      type,
      taxType: "gross",
      billingStatus: "paid",
      voucherDate,
      totalGrossAmount: b.total,
      bookkeepingVoucherItems: details.bookkeepingVoucherItems,
    },
    financial: {
      payments: [{ paymentAmount: -b.total, paymentDate: voucherDate, paymentId: "t-1", paymentSource: "FINANCIAL_TRANSACTION" }],
      transactions: [
        {
          financialTransactionId: "t-1",
          amount: -b.total,
          openAmount: 0,
          transactionDate: voucherDate,
          purpose: "Gebühren",
          recipientOrSenderName: "Zahlungsdienst",
        },
      ],
    },
    files: [],
  };
}

function sicherung(belege: Beleg[], ohneBeleg: Beleg[] = []) {
  const files = Object.fromEntries([
    ...belege.flatMap((b) => [
      [`belege/${uuid(b.id)}.json`, encode(eintrag(b))],
      [`dateien/${uuid(b.id)}/1-beleg.pdf`, encode(`%PDF-1.4\n% Beleg ${b.id}\n%%EOF\n`)],
    ]),
    ...ohneBeleg.map((b) => [`belege/${uuid(b.id)}.json`, encode(buchungOhneBeleg(b))]),
  ]);
  const manifest = encode({ format: "haben-lexware-web", version: 1, part: 1, createdAt: "2026-11-02T10:00:00.000Z" });
  return [{ name: "teil-01.zip", bytes: zipSync({ "manifest.json": manifest, "kontakte.json": encode([]), ...files }) }];
}

/** Nachgebaute Public API mit einem Beleg: Die Position nennt nur die Kennung der Kategorie, den Namen /posting-categories */
function api(b: Beleg): typeof fetch {
  const id = uuid(b.id);
  const voucherDate = `${b.date}T00:00:00.000+01:00`;
  const page = (content: unknown[]) => ({ content, first: true, last: true, totalPages: 1, totalElements: content.length, number: 0, size: 250 });
  const antworten: Record<string, unknown> = {
    "/profile": { organizationId: uuid(900), companyName: "Nordlicht" },
    "/articles": { content: [], last: true },
    "/posting-categories": b.positions.map((p) => ({ id: `cat-${p.category}`, name: p.category, type: "outgo" })),
    "/contacts": page([]),
    "/voucherlist": page([
      {
        id,
        voucherType: "purchaseinvoice",
        voucherStatus: "paid",
        voucherNumber: `B-${b.id}`,
        voucherDate,
        contactName: "Muster Cloud Ltd.",
        totalAmount: b.total,
        openAmount: 0,
        currency: "EUR",
        archived: false,
      },
    ]),
    [`/vouchers/${id}`]: {
      id,
      type: "purchaseinvoice",
      voucherStatus: "paid",
      voucherNumber: `B-${b.id}`,
      voucherDate,
      totalGrossAmount: b.total,
      totalTaxAmount: 23.95,
      taxType: "gross",
      voucherItems: b.positions.map((p) => ({ amount: p.amount, taxAmount: 23.95, taxRatePercent: 19, categoryId: `cat-${p.category}` })),
      files: [],
    },
  };
  return (async (input: RequestInfo | URL) => {
    const { pathname, searchParams } = new URL(String(input));
    const body = searchParams.get("archived") === "true" ? page([]) : antworten[pathname.replace(/^\/v1/, "")];
    return Response.json(body ?? { message: "not found" }, { status: body ? 200 : 404 });
  }) as typeof fetch;
}

describe.skipIf(!testDatabaseUrl)("Eingangsbelege nach § 13b und Erwerbe aus Lexware Office (Postgres)", () => {
  let lexoffice: typeof import("./lexoffice.ts") &
    typeof import("./umzug-abgleich.ts") &
    typeof import("./umzug-umsatzsteuer.ts") &
    typeof import("./umzug-belege.ts");
  let legacyOpen: typeof import("./legacy-open.ts");
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
    lexoffice = {
      ...(await import("./lexoffice.ts")),
      ...(await import("./umzug-abgleich.ts")),
      ...(await import("./umzug-umsatzsteuer.ts")),
      ...(await import("./umzug-belege.ts")),
    };
    legacyOpen = await import("./legacy-open.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function neu(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate journal_lines, journal_entries, document_amounts, documents, legacy_file_states, lexoffice_voucher_files, lexoffice_vouchers,
      lexoffice_imports, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform)
      values (1, 'Nordlicht', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', ${kontenrahmen}, ${versteuerung}, 'einzelunternehmen')`;
  }

  async function umzug(belege: Beleg[], kontenrahmen: "SKR03" | "SKR04" = "SKR03", versteuerung: "ist" | "soll" = "ist") {
    await neu(kontenrahmen, versteuerung);
    await lexoffice.startWebImport("test-user", sicherung(belege), { wait: true });
    expect((await lexoffice.latestImport())?.progress).toMatchObject({ imported: belege.length, failed: [] });
  }

  const jahr = async (year = 2026) => (await lexoffice.reconciliation()).years.find((y) => y.year === year)!;
  const kategorieCheck = (checks: { label: string }[]) => checks.find((c) => c.label.includes("§ 13b"));

  describe.each(["SKR03", "SKR04"] as const)("%s", (kontenrahmen) => {
    it.each(["ist", "soll"] as const)("EU: Betrag in Kz 46, Steuer in Kz 47 und 67, nichts in Kz 66 (%s)", async (versteuerung) => {
      await umzug([{ id: 1, date: "2026-02-10", total: 150, positions: [{ category: "Fremdleistungen §13b", amount: 150 }] }], kontenrahmen, versteuerung);
      const year = await jahr();
      expect(year.vat).toHaveLength(1);
      expect(year.vat[0]).toMatchObject({ month: "2026-02", kz46: 15_000, kz47: 2_850, kz67: 2_850, kz84: 0, kz85: 0, kz66: 0, otherPurchases: 0 });
      // Die Steuer schuldest du selbst: Der Lieferant hat den Nettobetrag berechnet, mehr ist nicht zu zahlen
      expect(year.ausgaben).toEqual({ count: 1, net: 15_000, tax: 0, gross: 15_000 });
      expect(kategorieCheck(year.checks)).toBeUndefined();
    });

    it("Drittland und Bauleistungen: Betrag in Kz 84, Steuer in Kz 85 und 67", async () => {
      await umzug(
        [
          { id: 1, date: "2026-02-10", total: 80, positions: [{ category: "Lizenzen und Konzessionen §13b Drittland", amount: 80 }] },
          { id: 2, date: "2026-02-20", total: 1_000, positions: [{ category: "Bauleistungen §13b", amount: 1_000 }] },
        ],
        kontenrahmen,
      );
      const year = await jahr();
      expect(year.vat[0]).toMatchObject({ kz84: 108_000, kz85: 20_520, kz67: 20_520, kz46: 0, kz47: 0, kz66: 0, otherPurchases: 0 });
      expect(year.ausgaben).toEqual({ count: 2, net: 108_000, tax: 0, gross: 108_000 });
    });

    it.each(["ist", "soll"] as const)("Erwerb: Betrag in Kz 89 (19 %) und 93 (7 %), Vorsteuer in Kz 61, nichts in Kz 66 (%s)", async (versteuerung) => {
      await umzug(
        [
          { id: 1, date: "2026-02-10", total: 150, positions: [{ category: ERWERB, amount: 150, reverseCharge: true }] },
          { id: 2, date: "2026-03-20", total: 80, positions: [{ category: ERWERB, amount: 80, calcPercent: 7 }] },
        ],
        kontenrahmen,
        versteuerung,
      );
      const year = await jahr();
      const rest = { kz46: 0, kz47: 0, kz67: 0, kz66: 0, otherPurchases: 0 };
      expect(year.vat).toHaveLength(2);
      expect(year.vat[0]).toMatchObject({ month: "2026-02", kz89: 15_000, kz93: 0, kz61: 2_850, ...rest });
      expect(year.vat[1]).toMatchObject({ month: "2026-03", kz89: 0, kz93: 8_000, kz61: 560, ...rest });
      expect(year.ausgaben).toEqual({ count: 2, net: 23_000, tax: 0, gross: 23_000 });
      expect(kategorieCheck(year.checks)).toBeUndefined();
    });
  });

  it("Beleg mit normaler und § 13b-Position: nur die normale zählt in Kz 66", async () => {
    await umzug([
      {
        id: 1,
        date: "2026-03-05",
        total: 319,
        positions: [
          { category: "Bürobedarf", amount: 119 },
          { category: "Beratung §13b", amount: 200 },
        ],
      },
    ]);
    const year = await jahr();
    expect(year.vat[0]).toMatchObject({ kz66: 1_900, kz46: 20_000, kz47: 3_800, kz67: 3_800 });
    expect(year.ausgaben).toEqual({ count: 1, net: 30_000, tax: 1_900, gross: 31_900 });

    // Belegliste, Belegansicht und die Belege zum Monat (MCP) zeigen dieselben Beträge
    const [row] = await lexoffice.listLegacyVouchers({ year: 2026, direction: "alle", search: "", ohneDatei: false });
    expect(row).toMatchObject({ net: 30_000, tax: 1_900, gross: 31_900 });
    const detail = (await lexoffice.legacyVoucherDetail(row!.id))!.voucher;
    expect(detail).toMatchObject({ net: 30_000, tax: 1_900, gross: 31_900 });
    expect(detail.taxes).toEqual([
      { rate: 1900, net: 10_000, tax: 1_900 },
      { rate: 0, net: 20_000, tax: 0 },
    ]);
    expect(detail.categories.map((c) => [c.name, c.rate, c.net, c.tax])).toEqual([
      ["Bürobedarf", 1900, 10_000, 1_900],
      ["Beratung §13b", 1900, 20_000, 0],
    ]);
    const { vouchers } = await lexoffice.legacyVouchersForPeriod({ period: "2026-03", direction: "alle", search: "", withPayments: true, limit: 50 });
    expect(vouchers.map((v) => [v.net, v.tax, v.gross])).toEqual([[30_000, 1_900, 31_900]]);

    // Jahresexport: Steuersätze und Kategorien in belege.csv passen zu Netto und Steuer derselben Zeile
    const { legacyFiles } = await import("./export-legacy.ts");
    const files = new Map<string, unknown>();
    for await (const file of legacyFiles(2026, [])) files.set(file.path, file.content);
    const csv = new TextDecoder().decode(files.get("lexoffice/belege.csv") as Uint8Array).replaceAll('""', '"');
    expect(csv).toContain(";300,00;19,00;319,00;EUR;");
    const lists = [...csv.matchAll(/\[\{.*?\}\]/g)].map(([text]) => JSON.parse(text) as { rate: number; net: number; tax: number }[]);
    expect(lists.map((rows) => rows.map((r) => [r.rate, r.net, r.tax]))).toEqual([
      [
        [1900, 10_000, 1_900],
        [0, 20_000, 0],
      ],
      [
        [1900, 10_000, 1_900],
        [1900, 20_000, 0],
      ],
    ]);
  });

  it("Beleg mit normaler, § 13b- und Erwerbsposition: jede zählt in ihrer Kennzahl", async () => {
    await umzug([
      {
        id: 1,
        date: "2026-03-05",
        total: 569,
        positions: [
          { category: "Bürobedarf", amount: 119 },
          { category: ERWERB, amount: 200 },
          { category: ERWERB, amount: 100, calcPercent: 7 },
          { category: "Beratung §13b", amount: 150 },
        ],
      },
    ]);
    const year = await jahr();
    expect(year.vat[0]).toMatchObject({ kz66: 1_900, kz89: 20_000, kz93: 10_000, kz61: 4_500, kz46: 15_000, kz47: 2_850, kz67: 2_850 });
    expect(year.ausgaben).toEqual({ count: 1, net: 55_000, tax: 1_900, gross: 56_900 });

    const [row] = await lexoffice.listLegacyVouchers({ year: 2026, direction: "alle", search: "", ohneDatei: false });
    const detail = (await lexoffice.legacyVoucherDetail(row!.id))!.voucher;
    expect(detail.taxes).toEqual([
      { rate: 1900, net: 10_000, tax: 1_900 },
      { rate: 0, net: 45_000, tax: 0 },
    ]);
    expect(detail.categories.map((c) => [c.name, c.rate, c.net, c.tax])).toEqual([
      ["Bürobedarf", 1900, 10_000, 1_900],
      [ERWERB, 1900, 20_000, 0],
      [ERWERB, 700, 10_000, 0],
      ["Beratung §13b", 1900, 15_000, 0],
    ]);
  });

  it("Gutschrift des Lieferanten mindert dieselben Kennzahlen", async () => {
    await umzug([
      { id: 1, date: "2026-04-02", total: 150, positions: [{ category: "Werbung §13b", amount: 150 }] },
      { id: 2, date: "2026-04-20", total: 50, creditNote: true, positions: [{ category: "Werbung §13b", amount: 50 }] },
    ]);
    const year = await jahr();
    expect(year.vat[0]).toMatchObject({ kz46: 10_000, kz47: 1_900, kz67: 1_900, kz66: 0 });
    expect(year.ausgaben).toEqual({ count: 2, net: 10_000, tax: 0, gross: 10_000 });
  });

  it("Gutschrift zu einem Erwerb mindert Kz 89 und 61", async () => {
    await umzug([
      { id: 1, date: "2026-04-02", total: 150, positions: [{ category: ERWERB, amount: 150 }] },
      { id: 2, date: "2026-04-20", total: 50, creditNote: true, positions: [{ category: ERWERB, amount: 50 }] },
    ]);
    const year = await jahr();
    expect(year.vat[0]).toMatchObject({ kz89: 10_000, kz61: 1_900, kz66: 0 });
    expect(year.ausgaben).toEqual({ count: 2, net: 10_000, tax: 0, gross: 10_000 });
  });

  it("Erwerb zu einem anderen Satz: nicht in Kz 66, sondern unter „Andere Bezüge“, und der Abgleich nennt Kategorie und Satz", async () => {
    await umzug([
      { id: 1, date: "2020-08-05", total: 100, positions: [{ category: ERWERB, amount: 100, calcPercent: 16 }] },
      { id: 2, date: "2020-08-06", total: 60, positions: [{ category: ERWERB, amount: 60, calcPercent: 5 }] },
      { id: 3, date: "2020-08-07", total: 40, positions: [{ category: ERWERB, amount: 40, calcPercent: 0 }] },
    ]);
    const year = await jahr(2020);
    expect(year.vat[0]).toMatchObject({ otherPurchases: 20_000, kz66: 0, kz89: 0, kz93: 0, kz61: 0 });
    expect(year.ausgaben).toEqual({ count: 3, net: 20_000, tax: 0, gross: 20_000 });
    const check = kategorieCheck(year.checks);
    expect(check).toMatchObject({ ok: false, detail: expect.stringMatching(/^3 Ausgaben unter „Andere Bezüge“: /) });
    for (const rate of ["16", "5", "0"]) expect(check).toMatchObject({ detail: expect.stringContaining(`„${ERWERB}, ${rate}\u00a0%“`) });
  });

  it("netto erfasster Beleg: der Betrag ist auch dort die Bemessungsgrundlage", async () => {
    await umzug([
      {
        id: 1,
        date: "2026-05-05",
        taxType: "net",
        total: 179,
        positions: [
          { category: "Bürobedarf", amount: 100 },
          { category: "Werbung §13b Drittland", amount: 60 },
        ],
      },
    ]);
    const year = await jahr();
    expect(year.vat[0]).toMatchObject({ kz66: 1_900, kz84: 6_000, kz85: 1_140, kz67: 1_140 });
    expect(year.ausgaben).toEqual({ count: 1, net: 16_000, tax: 1_900, gross: 17_900 });
  });

  it("Datenbank und Nachrechnung erkennen dieselben Schreibweisen", async () => {
    const names = ["Beratung § 13b", "Beratung §\u00a013b", "Beratung §\u202f13b", "BERATUNG §13B", "Beratung § 13\u00a0b", "Beratung § 13\u2009b"];
    await umzug(names.map((category, i) => ({ id: i + 1, date: "2026-05-20", total: 10, positions: [{ category, amount: 10 }] })));
    const year = await jahr();
    expect(year.vat[0]).toMatchObject({ kz46: 6_000, kz66: 0, otherPurchases: 0 });
    expect(year.ausgaben).toMatchObject({ net: 6_000, tax: 0 });

    const erwerb = [ERWERB, "INNERGEMEINSCHAFTLICHER ERWERB", "Innergemeinschaftlicher\u00a0Erwerb", "innergemeinschaftlicher\u202fErwerb"];
    await umzug(erwerb.map((category, i) => ({ id: i + 1, date: "2026-05-20", total: 10, positions: [{ category, amount: 10 }] })));
    expect((await jahr()).vat[0]).toMatchObject({ kz89: 4_000, kz66: 0, otherPurchases: 0 });
  });

  it("Position mit Satz 0: die Steuer nach dem Regelsatz des Belegdatums", async () => {
    await umzug([{ id: 1, date: "2026-06-05", total: 40, positions: [{ category: "Fortbildung §13b", amount: 40, calcPercent: 0 }] }]);
    expect((await jahr()).vat[0]).toMatchObject({ kz46: 4_000, kz47: 760, kz67: 760, kz66: 0 });
  });

  it("unbekannte § 13b-Kategorie: nicht in Kz 66, sondern unter „Andere Bezüge“, und das Jahr ist nicht vollständig", async () => {
    await umzug([{ id: 1, date: "2026-07-05", total: 70, positions: [{ category: "Schrottlieferungen § 13b", amount: 70 }] }]);
    const year = await jahr();
    expect(year.vat[0]).toMatchObject({ otherPurchases: 7_000, kz66: 0, kz46: 0, kz84: 0, kz67: 0 });
    expect(kategorieCheck(year.checks)).toMatchObject({ ok: false, detail: expect.stringContaining("Schrottlieferungen § 13b") });
  });

  it("Kategorie ohne „13b“ im Namen, die Lexware als Reverse Charge führt: der Abgleich nennt sie", async () => {
    await umzug([
      { id: 1, date: "2026-07-05", total: 70, positions: [{ category: "Goldankauf", amount: 70, reverseCharge: true }] },
      { id: 2, date: "2026-07-06", total: 150, positions: [{ category: "Fremdleistungen §13b", amount: 150, reverseCharge: true }] },
      { id: 3, date: "2026-07-07", total: 119, positions: [{ category: "Bürobedarf", amount: 119 }] },
    ]);
    const check = kategorieCheck((await jahr()).checks);
    expect(check).toMatchObject({ ok: false, detail: expect.stringMatching(/^1 Ausgabe wie .*: „Goldankauf“$/) });
  });

  it("Reverse-Charge-Merkmal: zählt bei Ausgaben und an der geänderten Kategorie, nicht bei Einnahmen", async () => {
    await umzug([
      { id: 1, date: "2026-07-05", total: 500, income: true, positions: [{ category: "Goldverkauf", amount: 500, calcPercent: 0, reverseCharge: true }] },
      { id: 2, date: "2026-07-06", total: 70, positions: [{ category: "Bürobedarf", amount: 70, corrected: { category: "Goldankauf", reverseCharge: true } }] },
      {
        id: 3,
        date: "2026-07-07",
        total: 119,
        positions: [{ category: "Schrottankauf", amount: 119, reverseCharge: true, corrected: { category: "Bürobedarf" } }],
      },
    ]);
    const check = kategorieCheck((await jahr()).checks);
    expect(check).toMatchObject({ ok: false, detail: expect.stringMatching(/^1 Ausgabe wie .*: „Goldankauf“$/) });
  });

  it("Einnahme mit gleichnamiger Kategorie bleibt, wie sie ist", async () => {
    await umzug([{ id: 1, date: "2026-07-05", total: 150, income: true, positions: [{ category: "Fremdleistungen §13b", amount: 150 }] }]);
    const year = await jahr();
    expect(year.einnahmen).toEqual({ count: 1, net: 12_605, tax: 2_395, gross: 15_000 });
    expect(year.vat.every((m) => m.kz46 === 0 && m.kz47 === 0 && m.kz67 === 0)).toBe(true);
  });

  it("gleichnamige Kategorie aus einer anderen Quelle bleibt, wie sie ist", async () => {
    await umzug([{ id: 1, date: "2026-02-10", total: 119, positions: [{ category: "Bürobedarf", amount: 119 }] }]);
    // FastBill nennt nur den Namen der Kategorie, die Steuer ist dort schon getrennt (fastbill.ts)
    await sql`insert into lexoffice_vouchers (lexoffice_id, source, import_id, type, direction, number, date, status, net, tax, gross, taxes, categories, raw)
      select 'fastbill/1', 'fastbill', import_id, type, direction, 'F-1', date, 'paid', 20000, 3800, 23800, '[{"rate":1900,"net":20000,"tax":3800}]'::jsonb,
        '[{"categoryId":"Beratung §13b","name":"Beratung §13b","rate":1900,"net":20000,"tax":3800}]'::jsonb, '{}'::jsonb
      from lexoffice_vouchers`;
    const year = await jahr();
    expect(year.ausgaben).toEqual({ count: 2, net: 30_000, tax: 5_700, gross: 35_700 });
    expect(year.vat[0]).toMatchObject({ kz66: 5_700, kz46: 0, kz47: 0, kz67: 0, otherPurchases: 0 });
  });

  it("Buchung ohne Beleg mit § 13b-Kategorie zählt wie ein Beleg", async () => {
    await neu("SKR03", "ist");
    const gebuehr = { id: 1, date: "2026-07-15", total: 30, positions: [{ category: "Fremdleistungen §13b", amount: 30 }] };
    await lexoffice.startWebImport("test-user", sicherung([], [gebuehr]), { wait: true });
    const year = await jahr();
    expect(year.vat[0]).toMatchObject({ kz46: 3_000, kz47: 570, kz67: 570, kz66: 0 });
    expect(year.ausgaben).toMatchObject({ net: 3_000, tax: 0, gross: 3_000 });
  });

  it.each([
    ["Fremdleistungen §13b", { kz46: 15_000, kz47: 2_850, kz67: 2_850, kz66: 0 }],
    [ERWERB, { kz89: 15_000, kz61: 2_850, kz66: 0 }],
  ])("Abruf über die Public API: dieselbe Einordnung über den Namen der Kategorie (%s)", async (category, kennzahlen) => {
    await neu("SKR03", "ist");
    const beleg = { id: 1, date: "2026-02-10", total: 150, positions: [{ category, amount: 150 }] };
    lexoffice.setLexofficeClientFactory((o) => new LexofficeClient({ ...o, fetch: api(beleg), minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
    await lexoffice.saveApiKey("test-user", "schluessel-1234567890-abcdefghij");
    await lexoffice.startImport("test-user", { wait: true });
    expect((await lexoffice.latestImport())?.progress).toMatchObject({ imported: 1, failed: [] });
    const year = await jahr();
    expect(year.vat[0]).toMatchObject(kennzahlen);
    expect(year.ausgaben).toEqual({ count: 1, net: 15_000, tax: 0, gross: 15_000 });
  });

  it("normale Eingangsbelege bleiben, wie sie sind, die Archivkopie auch bei § 13b und Erwerb", async () => {
    await umzug([
      { id: 1, date: "2026-08-05", total: 238, positions: [{ category: "Fremdleistungen", amount: 238 }] },
      { id: 2, date: "2026-08-06", total: 150, positions: [{ category: "Fremdleistungen §13b", amount: 150 }] },
      { id: 3, date: "2026-08-07", total: 150, positions: [{ category: ERWERB, amount: 150 }] },
      { id: 4, date: "2026-08-08", total: 107, positions: [{ category: "Wareneinkauf", amount: 107, calcPercent: 7 }] },
    ]);
    expect((await jahr()).vat[0]).toMatchObject({ kz66: 4_500, kz46: 15_000, kz89: 15_000, kz93: 0 });
    // Gespeichert ist weiter, was die Sicherung nennt; eingeordnet wird beim Lesen, auch bei schon importierten Belegen
    const stored = await sql`select net, tax, gross from lexoffice_vouchers order by number`;
    expect(stored.map((v) => [v.net, v.tax, v.gross])).toEqual([
      [20_000, 3_800, 23_800],
      [12_605, 2_395, 15_000],
      [12_605, 2_395, 15_000],
      [10_000, 700, 10_700],
    ]);
  });

  it.each(["Fremdleistungen §13b", ERWERB])("offener Posten: der übernommene Beleg trägt den vollen Betrag und keine Vorsteuer (%s)", async (category) => {
    await umzug([{ id: 1, date: "2026-02-10", total: 150, open: true, positions: [{ category, amount: 150 }] }]);
    const [item] = await legacyOpen.openLegacyItems("2026-06-30");
    expect(item).toMatchObject({ number: "B-1", open: 15_000, blocker: null });
    const { id } = await legacyOpen.takeOverLegacyItem("test-user", item!.id, "2026-06-30");
    const [document] = await sql`select net, tax, gross from documents where id = ${id}`;
    expect([document!.net, document!.tax, document!.gross]).toEqual([15_000, 0, 15_000]);
    const amounts = await sql`select tax_rate, net, tax from document_amounts where document_id = ${id}`;
    expect(amounts.map((a) => [a.tax_rate, a.net, a.tax])).toEqual([[0, 15_000, 0]]);
  });
});
