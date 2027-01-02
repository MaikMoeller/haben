import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import {
  fetchFn,
  id,
  json,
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

/** Weiterer Lauf des Umzugs aus Lexware Office (#4516): Zahlungsstand und bisher ungeprüfte Belege, über Public API und Sicherung */
describe.skipIf(!testDatabaseUrl)("Lexware Office: weiterer Lauf zieht nach (#4516, Postgres)", () => {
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
  const beleg = async (number: string) => {
    const found = await lex.findLegacyVouchers(number);
    return found.map(({ voucher: v }) => ({
      status: v.status,
      net: v.net,
      tax: v.tax,
      gross: v.gross,
      payment: v.payment?.status ?? null,
      open: v.payment?.openAmount ?? null,
    }));
  };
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

  it("API: eine inzwischen bezahlte Rechnung ist nicht mehr offen; die Archivkopie bleibt, der dritte Lauf trägt nichts nach", async () => {
    state.list = [listItem(1, "invoice", "open", { openAmount: 1190 })];
    state.docs.set(id(1), sales(1));
    state.payments.set(id(1), open(1190));
    expect((await run()).progress).toMatchObject({ imported: 1, failed: [] });
    expect(await posten("B1")).toEqual([{ open: 119_000, takenOver: false }]);
    state.list = [listItem(1, "invoice", "paid", PAID)];
    state.payments.set(id(1), paid(1190, "2025-06-02"));
    expect(await run()).toMatchObject({ status: "fertig", progress: { imported: 0, skipped: 1, nachgezogen: 1, failed: [] } });
    expect(await posten("B1")).toEqual([]);
    expect(await beleg("B1")).toMatchObject([{ status: "paid", gross: 119_000, payment: "balanced", open: 0 }]);
    expect((await lex.findLegacyVouchers("B1"))[0]!.voucher.payment!.items).toEqual([{ type: "manualPayment", date: "2025-06-02", amount: 119_000 }]);
    expect(await sql`select status, payment->>'status' as payment from lexoffice_vouchers where number = 'B1'`).toEqual([
      { status: "open", payment: "openRevenue" },
    ]);
    const { progress } = await run();
    expect(progress.nachgezogen).toBeUndefined();
    expect(await sql`select count(*)::int as n from legacy_payment_states`).toEqual([{ n: 1 }]);
  });

  it("API: eine Teilzahlung ändert den offenen Betrag, eine überfällige Rechnung ohne Zahlung nicht", async () => {
    state.list = [listItem(2, "invoice", "open", { openAmount: 1190 }), listItem(3, "invoice", "open", { openAmount: 1190 })];
    for (const n of [2, 3]) {
      state.docs.set(id(n), sales(n));
      state.payments.set(id(n), open(1190));
    }
    await run();
    state.list = [listItem(2, "invoice", "open", { openAmount: 690 }), listItem(3, "invoice", "overdue", { openAmount: 1190 })];
    state.payments.set(id(2), { ...paid(500, "2025-07-01"), openAmount: 690, paymentStatus: "openRevenue", voucherStatus: "open", paidDate: null });
    state.calls = [];
    expect((await run()).progress).toMatchObject({ nachgezogen: 1, failed: [] });
    expect(await posten("B2")).toEqual([{ open: 69_000, takenOver: false }]);
    expect(await posten("B3")).toEqual([{ open: 119_000, takenOver: false }]);
    // Unverändertes fragt der Lauf nicht einzeln ab: Die API erlaubt nur zwei Anfragen je Sekunde
    expect(state.calls).toEqual([`/payments/${id(2)}`]);
  });

  it("API: ohne Zahlungsdaten zählt der neue Status", async () => {
    state.list = [listItem(4, "invoice", "open")];
    state.docs.set(id(4), sales(4));
    await run();
    expect(await posten("B4")).toEqual([{ open: 119_000, takenOver: false }]);
    state.list = [listItem(4, "invoice", "paidoff", PAID)];
    await run();
    expect(await posten("B4")).toEqual([]);
  });

  it("API: hat sich in Lexware auch der Betrag geändert, wird der Beleg genannt statt falsch gerechnet", async () => {
    state.list = [listItem(5, "purchaseinvoice", "open", { openAmount: 119 })];
    state.docs.set(id(5), purchase(5));
    state.payments.set(id(5), open(119, "openExpense"));
    await run();
    state.list = [listItem(5, "purchaseinvoice", "open", { openAmount: 80 })];
    state.payments.set(id(5), open(80, "openExpense"));
    const { progress } = await run();
    expect(progress).toMatchObject({ failed: [], nurGenannt: [{ number: "B5", message: expect.stringContaining("passen nicht zum Betrag") }] });
    expect(await posten("B5")).toEqual([{ open: 11_900, takenOver: false }]);
  });

  it("API: lädt eine fehlende Datei auch dann nach, wenn der Betrag nicht mehr passt", async () => {
    state.list = [listItem(60, "purchaseinvoice", "open", { openAmount: 119 })];
    state.docs.set(id(60), purchase(60, { files: ["datei-60"] }));
    state.payments.set(id(60), open(119, "openExpense"));
    state.files.set("datei-60", () => json({}, 500));
    await run();
    const dateien = () => sql`select f.role from lexoffice_voucher_files f join lexoffice_vouchers v on v.id = f.voucher_id where v.number = 'B60'`;
    expect(await dateien()).toHaveLength(0);
    state.files.set("datei-60", () => new Response(PDF, { headers: { "content-type": "application/pdf" } }));
    state.list = [listItem(60, "purchaseinvoice", "open", { openAmount: 80 })];
    state.payments.set(id(60), open(80, "openExpense"));
    expect((await run()).progress).toMatchObject({ nachgeladen: 1, failed: [], nurGenannt: [{ number: "B60" }] });
    expect(await dateien()).toHaveLength(1);
  });

  it("API: ein inzwischen gebuchter Beleg bekommt Beträge und Steuer und zählt nur einmal", async () => {
    const vorher = await jahr();
    state.list = [listItem(6, "purchaseinvoice", "unchecked", { voucherNumber: "" })];
    state.docs.set(id(6), purchase(6, { voucherStatus: "unchecked", voucherNumber: "", voucherItems: [], totalGrossAmount: 50, totalTaxAmount: 0 }));
    expect((await run()).progress).toMatchObject({ imported: 1, failed: [] });
    expect((await jahr()).unchecked).toBe(1);
    state.list = [listItem(6, "purchaseinvoice", "open", { openAmount: 119 })];
    state.docs.set(id(6), purchase(6));
    state.payments.set(id(6), open(119, "openExpense"));
    expect((await run()).progress).toMatchObject({ imported: 0, nachgezogen: 1, failed: [] });
    const nachher = await jahr();
    expect({
      unchecked: nachher.unchecked,
      belege: nachher.belegzahl - vorher.belegzahl,
      brutto: nachher.ausgaben.gross - vorher.ausgaben.gross,
      steuer: nachher.ausgaben.tax - vorher.ausgaben.tax,
    }).toEqual({
      unchecked: 0,
      belege: 1,
      brutto: 11_900,
      steuer: 1_900,
    });
    expect(await beleg(id(6))).toEqual([{ status: "open", net: 10_000, tax: 1_900, gross: 11_900, payment: "openExpense", open: 11_900 }]);
    expect(await posten("B6")).toEqual([{ open: 11_900, takenOver: false }]);
    // Die erste Fassung bleibt im Archiv stehen; der nächste Lauf legt keine dritte an
    await run();
    expect(await sql`select status, replaces_id is not null as ersetzt from lexoffice_vouchers where lexoffice_id = ${id(6)} order by created_at`).toEqual([
      { status: "unchecked", ersetzt: false },
      { status: "open", ersetzt: true },
    ]);
  });

  it("API: ein schon übernommener Beleg ändert sich nicht, sondern wird genannt", async () => {
    state.list = [listItem(7, "purchaseinvoice", "unchecked")];
    state.docs.set(id(7), purchase(7, { voucherStatus: "unchecked" }));
    await run();
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test-user', true)`;
      await tx`insert into documents (sha256, filename, mime_type, size, lexoffice_voucher_id) select lexoffice_id, 'beleg.pdf', 'application/pdf', 1, id from lexoffice_vouchers where lexoffice_id = ${id(7)}`;
    });
    state.list = [listItem(7, "purchaseinvoice", "open", { openAmount: 238 })];
    state.docs.set(id(7), purchase(7, { totalGrossAmount: 238, totalTaxAmount: 38 }));
    const { progress } = await run();
    expect(progress).toMatchObject({ failed: [], nurGenannt: [{ number: "B7", message: expect.stringContaining("geprüft und gebucht") }] });
    expect(await sql`select count(*)::int as n from lexoffice_vouchers where lexoffice_id = ${id(7)}`).toEqual([{ n: 1 }]);
  });

  it("API: ein übernommener Posten bekommt keinen Zahlungsstand, sondern wird genannt", async () => {
    state.list = [listItem(8, "purchaseinvoice", "open", { openAmount: 119 })];
    state.docs.set(id(8), purchase(8));
    state.payments.set(id(8), open(119, "openExpense"));
    await run();
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test-user', true)`;
      await tx`insert into documents (sha256, filename, mime_type, size, lexoffice_voucher_id) select lexoffice_id, 'beleg.pdf', 'application/pdf', 1, id from lexoffice_vouchers where lexoffice_id = ${id(8)}`;
    });
    state.list = [listItem(8, "purchaseinvoice", "paid", PAID)];
    state.payments.set(id(8), paid(119, "2025-04-01"));
    const vorher = await beleg("B8");
    for (const lauf of ["zweiter", "dritter"])
      expect((await run()).progress, lauf).toMatchObject({ failed: [], nurGenannt: [{ number: "B8", message: expect.stringMatching(/0,00.€ offen/) }] });
    expect(await beleg("B8")).toEqual(vorher);
    expect(await sql`select 1 from legacy_payment_states s join lexoffice_vouchers v on v.id = s.voucher_id where v.number = 'B8'`).toHaveLength(0);
  });

  it("API: nennt einen geänderten Betrag auch, wenn der Beleg inzwischen bezahlt ist", async () => {
    state.list = [listItem(9, "purchaseinvoice", "open", { openAmount: 119, totalAmount: 119 })];
    state.docs.set(id(9), purchase(9));
    state.payments.set(id(9), open(119, "openExpense"));
    await run();
    state.list = [listItem(9, "purchaseinvoice", "paid", { ...PAID, totalAmount: 238 })];
    state.payments.set(id(9), paid(238, "2025-04-01"));
    expect((await run()).progress).toMatchObject({ failed: [], nurGenannt: [{ number: "B9", message: expect.stringMatching(/238,00.€ statt 119,00.€/) }] });
    expect(await posten("B9")).toEqual([{ open: 11_900, takenOver: false }]);
  });

  it.each([
    ["SKR03", 30],
    ["SKR04", 40],
  ] as const)("Umsatzsteuer bei %s: Ist folgt der nachgetragenen Zahlung, Soll bleibt beim Belegdatum", async (kontenrahmen, n) => {
    const firma = async (versteuerung: "ist" | "soll") => {
      await sql`delete from company`;
      await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
        values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
        'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen})`;
    };
    const steuer = async (monat: string) => (await jahr()).vat.find((v) => v.month === monat)?.tax81 ?? 0;
    // Je Kontenrahmen ein eigener Monat: Die Belege der übrigen Tests liegen im März
    const monat = n === 30 ? "09" : "10";
    state.list = [listItem(n, "invoice", "open", { openAmount: 1190 })];
    state.docs.set(id(n), sales(n));
    state.payments.set(id(n), open(1190));
    await run();
    await firma("soll");
    const soll = await steuer("2025-03");
    state.list = [listItem(n, "invoice", "paid", PAID)];
    state.payments.set(id(n), paid(1190, `2025-${monat}-15`));
    await run();
    expect({ maerz: await steuer("2025-03"), zahlung: await steuer(`2025-${monat}`) }).toEqual({ maerz: soll, zahlung: 0 });
    await firma("ist");
    expect(await steuer(`2025-${monat}`)).toBe(19_000);
  });

  it("Sicherung: zieht Zahlungsstand und ungeprüfte Belege genauso nach, eine ältere Sicherung nicht", async () => {
    const offenerStand = webEntry(20, "open", { items: [webItem], openAmount: -119, payments: [{ paymentItemType: "openExpense" }] });
    await web("2025-11-02T10:00:00.000Z", [offenerStand, webEntry(21, "unchecked", {})]);
    expect(await posten("W20")).toEqual([{ open: 11_900, takenOver: false }]);
    const bezahlt = [{ paymentItemType: "balanced" }, { paymentItemType: "partPaymentOther", postingDate: "2025-11-20", amount: 119 }];
    const neu = await web("2025-12-02T10:00:00.000Z", [
      webEntry(20, "paid", { items: [webItem], payments: bezahlt }),
      webEntry(21, "open", { items: [webItem], openAmount: -119, payments: [{ paymentItemType: "openExpense" }] }),
    ]);
    expect(neu.progress).toMatchObject({ imported: 0, nachgezogen: 2, failed: [] });
    expect(await posten("W20")).toEqual([]);
    expect(await beleg("W21")).toMatchObject([{ status: "open", net: 10_000, tax: 1_900, gross: 11_900 }]);
    const alt = await web("2025-11-02T10:00:00.000Z", [offenerStand]);
    expect(alt.progress.nachgezogen).toBeUndefined();
    expect(await posten("W20")).toEqual([]);
  });
});
