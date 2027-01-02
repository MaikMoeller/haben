import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import {
  fetchFn,
  id,
  KEY,
  kontoLeeren,
  listItem,
  type Obj,
  open,
  paid,
  PAID,
  PDF,
  purchase,
  sales,
  state,
  webEntry,
  webItem,
  webZip,
} from "./test-lexware-konto.ts";

/** Randfälle zum weiteren Lauf aus Lexware Office (#4516): gleichzeitige Übernahme, Schlussrechnung, Wechsel zwischen API und Sicherung */
describe.skipIf(!testDatabaseUrl)("Lexware Office: weiterer Lauf, Randfälle (#4516, Postgres)", () => {
  let lex: typeof import("./lexoffice.ts") & typeof import("./umzug-abgleich.ts") & typeof import("./umzug-belege.ts");
  let offen: typeof import("./legacy-open.ts");
  let sql: postgres.Sql;
  const run = async () => {
    await lex.startImport("test-user", { wait: true });
    return (await lex.latestImport())!;
  };
  const web = async (createdAt: string, entries: Obj[]) => {
    await lex.startWebImport("test-user", [{ name: "teil-01.zip", bytes: webZip(createdAt, entries) }], { wait: true });
    return (await lex.latestImport())!;
  };
  const posten = async (number: string) =>
    (await offen.openLegacyItems("2025-12-31")).filter((i) => i.number === number).map((i) => ({ open: i.open, takenOver: i.takenOver !== null }));
  const jahr = async () => (await lex.reconciliation()).years.find((y) => y.year === 2025)!;

  beforeAll(async () => {
    sql = await setupTestDb();
    lex = { ...(await import("./lexoffice.ts")), ...(await import("./umzug-abgleich.ts")), ...(await import("./umzug-belege.ts")) };
    offen = await import("./legacy-open.ts");
    const { LexofficeClient } = await import("@haben/import");
    lex.setLexofficeClientFactory((o) => new LexofficeClient({ ...o, fetch: fetchFn, minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
    await lex.saveApiKey("test-user", KEY);
  }, 60_000);
  beforeEach(() => {
    kontoLeeren();
  });
  afterAll(async () => {
    await sql?.end();
  });

  const firma = async (versteuerung: "ist" | "soll" = "ist", kontenrahmen: "SKR03" | "SKR04" = "SKR03") => {
    await sql`delete from company`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
      'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen})`;
  };
  const alsUebernommen = (n: number) =>
    sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test-user', true)`;
      await tx`insert into documents (sha256, filename, mime_type, size, lexoffice_voucher_id) select lexoffice_id, 'beleg.pdf', 'application/pdf', 1, id from lexoffice_vouchers where lexoffice_id = ${id(n)}`;
    });

  it("Schlussrechnung: Abschläge sind kein geänderter Betrag, die Zahlung kommt an", async () => {
    // Belegliste: „Total amount of the voucher“; claimedGrossAmount ist „total gross amount minus … down payments“ (developers.lexware.io)
    const schluss = sales(101, {
      closingInvoice: true,
      claimedGrossAmount: 595,
      downPaymentDeductions: [{ receivedGrossAmount: 595, receivedNetAmount: 500, receivedTaxAmount: 95, taxRatePercentage: 19 }],
    });
    state.list = [listItem(101, "invoice", "open", { totalAmount: 1190, openAmount: 595 })];
    state.docs.set(id(101), schluss);
    state.payments.set(id(101), open(595));
    expect((await run()).progress).toMatchObject({ imported: 1, failed: [] });
    expect(await posten("B101")).toEqual([{ open: 59_500, takenOver: false }]);
    state.list = [listItem(101, "invoice", "paid", { ...PAID, totalAmount: 1190 })];
    state.payments.set(id(101), paid(595, "2025-06-02"));
    expect((await run()).progress).toMatchObject({ nachgezogen: 1, failed: [] });
    expect(await posten("B101")).toEqual([]);
  });

  const webOffen = (n: number) => webEntry(n, "open", { items: [webItem], openAmount: -119, payments: [{ paymentItemType: "openExpense" }] });
  it("API, dann Sicherung ohne Änderung: nichts nachgezogen", async () => {
    state.list = [listItem(102, "purchaseinvoice", "open", { openAmount: 119, totalAmount: 119 })];
    state.docs.set(id(102), purchase(102));
    state.payments.set(id(102), open(119, "openExpense"));
    await run();
    const { progress } = await web("2098-01-01T00:00:00.000Z", [webOffen(102)]);
    expect(progress.failed).toEqual([]);
    expect(progress.nachgezogen).toBeUndefined();
  });

  it("API, übernommen, dann Sicherung ohne Änderung: nichts zu nennen", async () => {
    state.list = [listItem(103, "purchaseinvoice", "open", { openAmount: 119, totalAmount: 119 })];
    state.docs.set(id(103), purchase(103));
    state.payments.set(id(103), open(119, "openExpense"));
    await run();
    await alsUebernommen(103);
    const { progress } = await web("2098-01-01T00:00:00.000Z", [webOffen(103)]);
    expect(progress.nurGenannt).toBeUndefined();
  });

  it("übernommener Beleg mit geändertem Betrag steht in der eigenen Liste, nicht bei den offenen Punkten", async () => {
    state.list = [listItem(104, "purchaseinvoice", "open", { openAmount: 119, totalAmount: 119 })];
    state.docs.set(id(104), purchase(104));
    state.payments.set(id(104), open(119, "openExpense"));
    await run();
    await alsUebernommen(104);
    state.list = [listItem(104, "purchaseinvoice", "open", { openAmount: 238, totalAmount: 238, updatedDate: PAID.updatedDate })];
    state.payments.set(id(104), open(238, "openExpense"));
    const { progress } = await run();
    expect(progress.failed).toEqual([]);
    expect(progress.nurGenannt).toMatchObject([{ number: "B104" }]);
  });

  it("sucht nur für die gültige Fassung nach später angehängten Dateien, nicht für die abgelöste", async () => {
    state.list = [listItem(130, "purchaseinvoice", "unchecked")];
    state.docs.set(id(130), purchase(130, { voucherStatus: "unchecked", totalGrossAmount: 0, totalTaxAmount: 0, voucherItems: [] }));
    await run();
    state.list = [listItem(130, "purchaseinvoice", "open", { openAmount: 119, totalAmount: 119, updatedDate: PAID.updatedDate })];
    state.docs.set(id(130), purchase(130, { files: ["datei-130"] }));
    state.payments.set(id(130), open(119, "openExpense"));
    state.files.set("datei-130", () => new Response(PDF, { headers: { "content-type": "application/pdf" } }));
    expect((await run()).progress).toMatchObject({ nachgezogen: 1, files: 1, failed: [] });
    expect((await run()).progress).toMatchObject({ skipped: 1, files: 0, failed: [] });
    expect(
      await sql`select replaces_id is not null as neu, (select count(*)::int from lexoffice_voucher_files f where f.voucher_id = v.id) as dateien
        from lexoffice_vouchers v where lexoffice_id = ${id(130)} order by neu`,
    ).toEqual([
      { neu: false, dateien: 0 },
      { neu: true, dateien: 1 },
    ]);
  });

  it("zieht eine Zahlung nach, deren Antwort ein Zeichen trägt, das Postgres nicht speichert", async () => {
    state.list = [listItem(131, "purchaseinvoice", "open", { openAmount: 119, totalAmount: 119 })];
    state.docs.set(id(131), purchase(131));
    state.payments.set(id(131), open(119, "openExpense"));
    await run();
    state.list = [listItem(131, "purchaseinvoice", "paid", { ...PAID, totalAmount: 119, contactName: "Muster\u0000 GmbH" })];
    state.payments.set(id(131), { ...paid(119, "2025-06-02"), paymentStatus: "balanced\u0000" });
    expect((await run()).progress).toMatchObject({ nachgezogen: 1, failed: [] });
  });

  it("Übernahme mit veralteter Liste bucht keinen inzwischen bezahlten Posten", async () => {
    await firma();
    const n = 105;
    state.list = [listItem(n, "invoice", "open", { openAmount: 1190, totalAmount: 1190 })];
    state.docs.set(id(n), sales(n));
    state.payments.set(id(n), open(1190));
    await run();
    // takeOverPass liest die Liste einmal und übernimmt dann Posten für Posten; dazwischen läuft der Abruf
    const { legacyTakeoverCutoff } = await import("../auswertungen/index.ts");
    const { takeOver } = await import("./legacy-open-uebernahme.ts");
    const cutoff = await legacyTakeoverCutoff("2025-12-31");
    const item = (await offen.openLegacyItems("2025-12-31")).find((i) => i.number === `B${n}`)!;
    expect(item.blocker).toBeNull();
    state.list = [listItem(n, "invoice", "paid", { ...PAID, totalAmount: 1190 })];
    state.payments.set(id(n), paid(1190, "2025-06-02"));
    expect((await run()).progress).toMatchObject({ nachgezogen: 1 });
    await expect(takeOver("test-user", item, cutoff)).rejects.toThrow("Der Stand dieses Postens hat sich inzwischen geändert");
    expect(await sql`select 1 from invoices i join lexoffice_vouchers v on v.id = i.lexoffice_voucher_id where v.number = ${`B${n}`}`).toHaveLength(0);
  });

  it("während des Laufs übernommen: kein Nachtrag, der Lauf nennt ihn", async () => {
    state.list = [listItem(111, "purchaseinvoice", "open", { openAmount: 119, totalAmount: 119 })];
    state.docs.set(id(111), purchase(111));
    state.payments.set(id(111), open(119, "openExpense"));
    await run();
    state.list = [listItem(111, "purchaseinvoice", "paid", { ...PAID, totalAmount: 119 })];
    state.payments.set(id(111), paid(119, "2025-04-01"));
    const echt = lex.setLexofficeClientFactory;
    const { LexofficeClient } = await import("@haben/import");
    echt(
      (o) =>
        new LexofficeClient({
          ...o,
          minIntervalMs: 0,
          maxRetries: 0,
          sleep: async () => {},
          fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input).includes("/payments/")) await alsUebernommen(111);
            return fetchFn(input, init);
          }) as typeof fetch,
        }),
    );
    const { progress } = await run();
    echt((o) => new LexofficeClient({ ...o, fetch: fetchFn, minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
    expect([...progress.failed, ...(progress.nurGenannt ?? [])]).toMatchObject([{ number: "B111" }]);
    expect(await sql`select 1 from legacy_payment_states s join lexoffice_vouchers v on v.id = s.voucher_id where v.number = 'B111'`).toHaveLength(0);
  });

  it("dieselben Beispieldateien der Sicherung zweimal: kein Fehlalarm", async () => {
    const eintraege = ["sales-invoice", "purchase-gross", "purchase-creditnote-net", "financial-private", "financial-purchase"].map((name) => ({
      ...(JSON.parse(readFileSync(new URL(`../../../../../../packages/import/test-fixtures/lexoffice-web/${name}.json`, import.meta.url), "utf8")) as Obj),
      files: [],
    }));
    const erster = await web("2026-07-01T10:00:00.000Z", eintraege);
    expect(erster.progress).toMatchObject({ imported: 5, failed: [] });
    const zweiter = await web("2026-07-02T10:00:00.000Z", eintraege);
    expect(zweiter.progress.failed).toEqual([]);
    expect(zweiter.progress.nachgezogen).toBeUndefined();
  });

  it("die Nummer der abgelösten Fassung deckt keine DATEV-Buchung mehr", async () => {
    state.list = [listItem(107, "purchaseinvoice", "unchecked", { voucherNumber: "OCR-4711" })];
    state.docs.set(id(107), purchase(107, { voucherStatus: "unchecked", voucherNumber: "OCR-4711" }));
    await run();
    state.list = [listItem(107, "purchaseinvoice", "open", { openAmount: 119, voucherNumber: "R-1" })];
    state.docs.set(id(107), purchase(107, { voucherNumber: "R-1" }));
    state.payments.set(id(107), open(119, "openExpense"));
    await run();
    const { datevBelegnummern, datevVoucherFound } = await import("./datev-belegnummer.ts");
    const { db } = await import("../../db/index.ts");
    const { sql: q } = await import("drizzle-orm");
    const nummern = [...(await db.execute<{ schluessel: string }>(datevBelegnummern()))].map((r) => r.schluessel);
    expect(nummern).toContain("r-1");
    const [fund] = await db.execute<{ f: boolean }>(q`select ${datevVoucherFound("b.nummer")} as f from (values ('OCR-4711')) as b(nummer)`);
    expect({ liste: nummern.includes("ocr-4711"), fund: fund!.f }).toEqual({ liste: false, fund: false });
  });

  it("Gutschrift vom Lieferanten: Teilzahlung und Ausgleich mit Vorzeichen (API positiv, Brutto negativ)", async () => {
    state.list = [listItem(108, "purchasecreditnote", "open", { openAmount: 119, totalAmount: 119 })];
    state.docs.set(id(108), purchase(108, { type: "purchasecreditnote" }));
    state.payments.set(id(108), open(119, "openExpense"));
    await run();
    expect(await posten("B108")).toEqual([{ open: 11_900, takenOver: false }]);
    state.list = [listItem(108, "purchasecreditnote", "open", { openAmount: 69, totalAmount: 119, updatedDate: PAID.updatedDate })];
    state.payments.set(id(108), { ...paid(50, "2025-07-01"), openAmount: 69, paymentStatus: "openExpense", voucherStatus: "open", paidDate: null });
    expect((await run()).progress).toMatchObject({ nachgezogen: 1, failed: [] });
    expect(await posten("B108")).toEqual([{ open: 6_900, takenOver: false }]);
    state.list = [listItem(108, "purchasecreditnote", "paidoff", { ...PAID, totalAmount: 119 })];
    state.payments.set(id(108), { ...paid(119, "2025-08-01"), voucherStatus: "paidoff" });
    expect((await run()).progress).toMatchObject({ nachgezogen: 1, failed: [] });
    expect(await posten("B108")).toEqual([]);
  });

  it("gebucht, zurück auf ungeprüft, neu gebucht mit anderem Betrag: zählt einmal mit dem neuen", async () => {
    const vorher = await jahr();
    state.list = [listItem(109, "purchaseinvoice", "open", { openAmount: 119, totalAmount: 119 })];
    state.docs.set(id(109), purchase(109));
    state.payments.set(id(109), open(119, "openExpense"));
    await run();
    state.payments.delete(id(109));
    state.list = [listItem(109, "purchaseinvoice", "unchecked", { updatedDate: PAID.updatedDate })];
    expect((await run()).progress.failed).toEqual([]);
    state.list = [listItem(109, "purchaseinvoice", "open", { openAmount: 238, totalAmount: 238, updatedDate: PAID.updatedDate })];
    state.docs.set(
      id(109),
      purchase(109, { totalGrossAmount: 238, totalTaxAmount: 38, voucherItems: [{ amount: 238, taxAmount: 38, taxRatePercent: 19, categoryId: "k1" }] }),
    );
    state.payments.set(id(109), open(238, "openExpense"));
    expect((await run()).progress.failed).toEqual([]);
    expect((await jahr()).ausgaben.gross - vorher.ausgaben.gross).toBe(23_800);
    expect(await posten("B109")).toEqual([{ open: 23_800, takenOver: false }]);
  });

  it("Archiv bleibt nur anhängbar, die Prüfung der Änderungen findet nichts", async () => {
    await expect(sql`update lexoffice_vouchers set replaces_id = null where replaces_id is not null`).rejects.toThrow();
    await expect(sql`delete from lexoffice_vouchers`).rejects.toThrow();
    await expect(sql`delete from legacy_payment_states`).rejects.toThrow();
    const [fehlt] =
      await sql`select count(*)::int as n from lexoffice_vouchers v where not exists (select 1 from audit_log a where a.table_name = 'lexoffice_vouchers' and a.row_id = v.id::text)`;
    expect(fehlt!.n).toBe(0);
  });
});
