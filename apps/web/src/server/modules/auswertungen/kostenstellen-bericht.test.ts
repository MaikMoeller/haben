import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Gebuchte Kosten je Kostenstelle (Postgres)", () => {
  let sql: postgres.Sql;
  let bericht: typeof import("./kostenstellen-bericht.ts").kostenstellenBericht;

  beforeAll(async () => {
    sql = await setupTestDb();
    bericht = (await import("./kostenstellen-bericht.ts")).kostenstellenBericht;
    await leeren(sql)`truncate journal_lines, journal_entries, cost_centers, company cascade`;
    await sql`insert into company (id, name, kontenrahmen) values (1, 'Musterwerkstatt', 'SKR03')`;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function buchen(datum: string, text: string, zeilen: readonly { konto: string; saldo: number; kost?: string }[]) {
    return sql.begin(async (tx) => {
      const [e] = await tx<{ id: string }[]>`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values (${datum}, ${text}, 'manuell', gen_random_uuid(), 'SKR03') returning id`;
      for (const z of zeilen) {
        await tx`insert into journal_lines (entry_id, account, debit, credit, kost1) values
          (${e!.id}, ${z.konto}, ${Math.max(z.saldo, 0)}, ${Math.max(-z.saldo, 0)}, ${z.kost ?? null})`;
      }
      await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
      return e!.id;
    });
  }

  it("ordnet eine Belegteilzahlung am EÜR-Datum zu und hält die amtliche Jahressumme ein (#2521)", async () => {
    const bank = await import("../bank/index.ts");
    const belege = await import("../belege/documents.ts");
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const { euerAusDemJournal } = await import("./euer-quelle.ts");
    const { db } = await import("../../db/index.ts");
    const projekt = await createCostCenter("test", { dimension: "kost1", code: "ZAHLUNG", name: "Projekt" });
    const nord = await createCostCenter("test", { dimension: "kost2", code: "NORD", name: "Nord" });
    const konto = await bank.createAccount("test", { name: "Testkonto", iban: "DE89370400440532013000" });
    const { id } = await belege.uploadDocument("test", { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7]), filename: "kauf.jpg" });
    await belege.updateDocument("test", id, {
      supplierName: "Materialhandel Beispiel",
      supplierUstId: "",
      invoiceNumber: "2521",
      documentDate: "2025-12-31",
      dueDate: null,
      note: "",
      payment: "bank",
      amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
      positions: [{ category: "buero", taxRate: 1900, net: 10_000, kost1Id: projekt, kost2Id: nord }],
    });
    await belege.bookDocument("test", id);
    const { transactionId } = await bank.umsatzEintragen("test", {
      id: crypto.randomUUID(),
      bankAccountId: konto.id,
      bookingDate: "2026-01-20",
      counterpartyName: "Materialhandel Beispiel",
      amount: -5_950,
    });
    await bank.allocate("test", { kind: "document", transactionId, documentId: id, amount: -5_950 });

    const januar = { von: "2026-01-01", bis: "2026-01-31", seite: 1 };
    const dezember = { von: "2025-12-01", bis: "2025-12-31", seite: 1 };
    expect((await bericht({ ...dezember, kostenstelle: "ZAHLUNG" })).gruppen).toContainEqual(expect.objectContaining({ code: "ZAHLUNG", betrag: 10_000 }));
    expect((await bericht({ ...dezember, modus: "euer" })).gruppen).toContainEqual(expect.objectContaining({ code: "ZAHLUNG", betrag: 0 }));
    const zahlung = await bericht({ ...januar, kostenstelle: "NORD", dimension: "kost2", modus: "euer" });
    expect(zahlung.gruppen).toEqual([
      { code: null, name: "Ohne Kostenstelle", betrag: 950, ertrag: 0 },
      { code: "NORD", name: "Nord", betrag: 5_000, ertrag: 0 },
    ]);
    expect(zahlung.buchungen).toMatchObject([{ datum: "2026-01-20", soll: 5_000 }]);
    await buchen("2026-01-28", "Direkte Betriebseinnahme", [
      { konto: "1200", saldo: 11_900 },
      { konto: "8400", saldo: -10_000, kost: "ZAHLUNG" },
      { konto: "1776", saldo: -1_900 },
    ]);
    const amtlich = await euerAusDemJournal(2026, db);
    const jahresbericht = await bericht({ ...januar, bis: "2026-12-31", modus: "euer" });
    expect(jahresbericht.gruppen.reduce((s, z) => s + z.betrag, 0)).toBe(amtlich.ausgaben.reduce((s, z) => s + z.amount, 0));
    expect(jahresbericht.gruppen.reduce((s, z) => s + z.ertrag, 0)).toBe(amtlich.einnahmen.reduce((s, z) => s + z.amount, 0));
    expect(jahresbericht.gruppen.find((g) => g.code === "ZAHLUNG")?.ertrag).toBe(10_000);
    const [allocation] = await sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId}`;
    await bank.reverseAllocation("test", allocation!.id, "2026-02-20");
    const februar = await bericht({ von: "2026-02-01", bis: "2026-02-28", seite: 1, modus: "euer" });
    // Die Vorsteuer der Teilzahlung gehört zur KOST1 des Belegs (#484): 5 000 netto und 950 Vorsteuer wandern zurück
    expect(februar.gruppen.find((g) => g.code === "ZAHLUNG")?.betrag).toBe(-5_950);
    await leeren(sql)`truncate journal_lines, journal_entries, allocations, bank_transactions, bank_imports, bank_accounts, documents, cost_centers cascade`;
  });

  it("ordnet die Vorsteuer eines Belegs je Position ihrer KOST1 zu, ohne die EÜR-Summen zu ändern (#484)", async () => {
    const bank = await import("../bank/index.ts");
    const belege = await import("../belege/documents.ts");
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const { euerAusDemJournal } = await import("./euer-quelle.ts");
    const { db } = await import("../../db/index.ts");
    const a = await createCostCenter("test", { dimension: "kost1", code: "VST_A", name: "Fahrzeug A" });
    const b = await createCostCenter("test", { dimension: "kost1", code: "VST_B", name: "Fahrzeug B" });
    const konto = await bank.createAccount("test", { name: "Testkonto", iban: "DE02100100100006820101" });
    const { id } = await belege.uploadDocument("test", { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]), filename: "tanken.jpg" });
    await belege.updateDocument("test", id, {
      supplierName: "Muster-Tankstelle",
      supplierUstId: "",
      invoiceNumber: "484",
      documentDate: "2026-03-10",
      dueDate: null,
      note: "",
      payment: "bank",
      amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
      positions: [
        { category: "kfzBetrieb", taxRate: 1900, net: 6_000, kost1Id: a },
        { category: "kfzBetrieb", taxRate: 1900, net: 4_000, kost1Id: b },
      ],
    });
    await belege.bookDocument("test", id);
    for (const [tag, betrag] of [
      ["2026-03-12", -3_000],
      ["2026-03-20", -8_900],
    ] as const) {
      const { transactionId } = await bank.umsatzEintragen("test", {
        id: crypto.randomUUID(),
        bankAccountId: konto.id,
        bookingDate: tag,
        counterpartyName: "Muster-Tankstelle",
        amount: betrag,
      });
      await bank.allocate("test", { kind: "document", transactionId, documentId: id, amount: betrag });
    }
    // Nach Buchungsdatum steht nur die GuV: Vorsteuer ist Bilanz und fehlt, wie ohne KOST1 an der Steuer
    const gebucht = await bericht({ von: "2026-03-01", bis: "2026-03-31", seite: 1 });
    expect(gebucht.gruppen.filter((g) => g.code?.startsWith("VST_")).map((g) => [g.code, g.betrag])).toEqual([
      ["VST_A", 6_000],
      ["VST_B", 4_000],
    ]);
    // Nach EÜR-Datum gehört die Vorsteuer der Zahlungen zur KOST1 ihrer Position; die Summe bleibt die der EÜR
    const euer = await bericht({ von: "2026-03-01", bis: "2026-03-31", seite: 1, modus: "euer" });
    expect(euer.gruppen.filter((g) => g.code?.startsWith("VST_")).map((g) => [g.code, g.betrag])).toEqual([
      ["VST_A", 7_140],
      ["VST_B", 4_760],
    ]);
    expect(euer.gruppen.find((g) => g.code === null)?.betrag).toBe(0);
    const amtlich = await euerAusDemJournal(2026, db);
    expect(euer.gruppen.reduce((s, g) => s + g.betrag, 0)).toBe(amtlich.ausgaben.reduce((s, z) => s + z.amount, 0));
    await leeren(sql)`truncate journal_lines, journal_entries, allocations, bank_transactions, bank_imports, bank_accounts, documents, cost_centers cascade`;
  });

  it("verteilt zwei Ein-Cent-Belegzahlungen über den Jahreswechsel und hebt ihren ursprünglichen Anteil auf (#2521)", async () => {
    const bank = await import("../bank/index.ts");
    const belege = await import("../belege/documents.ts");
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const a = await createCostCenter("test", { dimension: "kost1", code: "CENT1", name: "Erster Cent" });
    const b = await createCostCenter("test", { dimension: "kost1", code: "CENT2", name: "Zweiter Cent" });
    const konto = await bank.createAccount("test", { name: "Testkonto", iban: "DE89370400440532013000" });
    const { id } = await belege.uploadDocument("test", { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 8]), filename: "kleinbeleg.jpg" });
    await belege.updateDocument("test", id, {
      supplierName: "Materialhandel Beispiel",
      supplierUstId: "",
      invoiceNumber: "2521-CENT",
      documentDate: "2025-12-01",
      dueDate: null,
      note: "",
      payment: "bank",
      amounts: [{ taxRate: 0, net: 2, tax: 0 }],
      positions: [
        { category: "buero", taxRate: 0, net: 1, kost1Id: a },
        { category: "buero", taxRate: 0, net: 1, kost1Id: b },
      ],
    });
    await belege.bookDocument("test", id);
    for (const bookingDate of ["2025-12-03", "2026-01-03"]) {
      const { transactionId } = await bank.umsatzEintragen("test", {
        id: crypto.randomUUID(),
        bankAccountId: konto.id,
        bookingDate,
        counterpartyName: "Materialhandel Beispiel",
        amount: -1,
      });
      await bank.allocate("test", { kind: "document", transactionId, documentId: id, amount: -1 });
    }
    const januar = { von: "2026-01-01", bis: "2026-01-31", seite: 1, modus: "euer" as const };
    const kostenImJanuar = async () => (await bericht(januar)).gruppen.filter((g) => g.code?.startsWith("CENT")).map((g) => g.betrag);
    expect(await kostenImJanuar()).toEqual([0, 1]);
    const [allocation] = await sql<{ id: string }[]>`
      select a.id from allocations a join bank_transactions b on b.id = a.transaction_id where b.booking_date = '2025-12-03'`;
    await bank.reverseAllocation("test", allocation!.id, "2026-01-04");
    expect(await kostenImJanuar()).toEqual([-1, 1]);
    await leeren(sql)`truncate journal_lines, journal_entries, allocations, bank_transactions, bank_imports, bank_accounts, documents, cost_centers cascade`;
  });

  it("weist Erlöse und Erlösminderungen je Kostenstelle im Buchungszeitraum aus (#2521)", async () => {
    const erloes = await buchen("2026-02-02", "Direkter Erlös", [
      { konto: "1200", saldo: 11_900 },
      { konto: "8400", saldo: -10_000, kost: "AUFTRAG" },
      { konto: "1776", saldo: -1_900 },
    ]);
    await buchen("2026-02-15", "Gebühr", [
      { konto: "4970", saldo: 500, kost: "AUFTRAG" },
      { konto: "1200", saldo: -500 },
    ]);
    await buchen("2026-02-20", "Erlösminderung", [
      { konto: "8400", saldo: 1_000, kost: "AUFTRAG" },
      { konto: "1776", saldo: 190 },
      { konto: "1200", saldo: -1_190 },
    ]);
    const { gruppen, buchungen } = await bericht({ von: "2026-02-01", bis: "2026-02-28", kostenstelle: "AUFTRAG", seite: 1 });
    expect(gruppen).toEqual([
      { code: null, name: "Ohne Kostenstelle", betrag: 0, ertrag: 0 },
      { code: "AUFTRAG", name: "AUFTRAG", betrag: 500, ertrag: 9_000 },
    ]);
    expect(buchungen.map((b) => b.konto)).toEqual(["8400", "4970", "8400"]);
    expect(buchungen.at(-1)).toMatchObject({ buchungId: erloes, konto: "8400", haben: 10_000 });
  });

  it("trennt Fahrzeugkosten und unzugeordnete Kosten; Teilzahlung zählt nicht doppelt", async () => {
    await sql`insert into cost_centers (dimension, code, name, created_by) values
      ('kost1', 'A', 'Fahrzeug A', 'test'), ('kost1', 'B', 'Fahrzeug B', 'test')`;
    const beleg = await buchen("2026-03-02", "Tankrechnung", [
      { konto: "4530", saldo: 6_000, kost: "A" },
      { konto: "4530", saldo: 4_000, kost: "B" },
      { konto: "1576", saldo: 1_900 },
      { konto: "1600", saldo: -11_900 },
    ]);
    await buchen("2026-03-05", "Teilzahlung", [
      { konto: "1600", saldo: 5_950 },
      { konto: "1200", saldo: -5_950 },
    ]);
    await buchen("2026-03-15", "Nicht zugeordnet", [
      { konto: "4530", saldo: 2_500 },
      { konto: "1200", saldo: -2_500 },
    ]);
    await buchen("2026-03-21", "Anschaffung", [
      { konto: "0320", saldo: 20_000, kost: "A" },
      { konto: "1200", saldo: -20_000 },
    ]);
    await buchen("2026-03-22", "Kfz-Steuer", [
      { konto: "4510", saldo: 12_000, kost: "B" },
      { konto: "1200", saldo: -12_000 },
    ]);
    await (await import("../eigene-konten/index.ts")).createOwnAccount("test", { account: "4581", name: "Kosten Fahrzeug B", parentCategory: "kfzBetrieb" });
    await buchen("2026-03-23", "Kfz-Kosten eigenes Konto", [
      { konto: "4581", saldo: 4_000, kost: "B" },
      { konto: "1200", saldo: -4_000 },
    ]);
    await buchen("2026-04-04", "Korrektur", [
      { konto: "4530", saldo: -6_000, kost: "A" },
      { konto: "1200", saldo: 6_000 },
    ]);

    const maerz = { von: "2026-03-01", bis: "2026-03-31", seite: 1 };
    const { gruppen, buchungen } = await bericht({ ...maerz, kostenstelle: "A" });
    expect(gruppen.map(({ code, betrag }) => [code, betrag])).toEqual([
      [null, 2_500],
      ["A", 6_000],
      ["B", 20_000],
    ]);
    expect(buchungen).toMatchObject([{ buchungId: beleg, text: "Tankrechnung", konto: "4530", soll: 6_000, haben: 0 }]);
    expect((await bericht({ ...maerz, kostenstelle: "" })).buchungen).toMatchObject([{ text: "Nicht zugeordnet" }]);
    expect((await bericht({ ...maerz, kostenstelle: "B" })).buchungen.map((b) => b.konto)).toEqual(["4581", "4510", "4530"]);
    expect((await bericht({ ...maerz, bis: "2026-04-30" })).gruppen.find((g) => g.code === "A")?.betrag).toBe(0);
  });

  it.each([
    { kontenrahmen: "SKR03" as const, hardware: "0480", kfzSteuer: "4510", afaGwg: "4855", bank: "1200" },
    { kontenrahmen: "SKR04" as const, hardware: "0670", kfzSteuer: "7685", afaGwg: "6260", bank: "1800" },
  ])(
    "erfasst Hardware-GWG-Aufwand ($hardware) und Kfz-Steuer ($kfzSteuer) in $kontenrahmen, schließt GWG-Anlagenzugang aus",
    async ({ kontenrahmen, hardware, kfzSteuer, afaGwg, bank }) => {
      await leeren(sql)`truncate journal_lines, journal_entries, document_splits, document_amounts, documents, assets, cost_centers, company cascade`;
      await sql`insert into company (id, name, kontenrahmen) values (1, 'Musterwerkstatt', ${kontenrahmen})`;
      await sql`insert into cost_centers (dimension, code, name, created_by) values ('kost1', 'A', 'Fahrzeug A', 'test')`;
      const [kostA] = await sql<{ id: string }[]>`select id from cost_centers where code = 'A'`;
      const hardwareDocId = crypto.randomUUID();
      const anlageDocId = crypto.randomUUID();
      await sql.begin(async (tx) => {
        await tx`insert into documents (id, sha256, filename, mime_type, size, supplier_name, document_date, status, net, tax, gross) values
        (${hardwareDocId}, ${"1".repeat(64)}, 'dashcam.pdf', 'application/pdf', 100, 'Shop', '2026-05-02', 'gebucht', 50000, 0, 50000),
        (${anlageDocId}, ${"2".repeat(64)}, 'drucker.pdf', 'application/pdf', 100, 'Shop', '2026-05-03', 'gebucht', 60000, 0, 60000)`;
        await tx`insert into document_splits (document_id, position, category, kost1_id, tax_rate, net, tax) values
        (${hardwareDocId}, 1, 'hardware', ${kostA!.id}, 0, 50000, 0),
        (${anlageDocId}, 1, 'anlage', ${kostA!.id}, 0, 60000, 0)`;
        const [e1] = await tx<{ id: string }[]>`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values ('2026-05-02', 'Dashcam Hardware', 'document', ${hardwareDocId}, ${kontenrahmen}) returning id`;
        await tx`insert into journal_lines (entry_id, account, debit, credit, kost1) values
        (${e1!.id}, ${hardware}, 50000, 0, 'A'), (${e1!.id}, ${bank}, 0, 50000, null)`;
        await tx`update journal_entries set locked_at = now() where id = ${e1!.id}`;

        const [e2] = await tx<{ id: string }[]>`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values ('2026-05-03', 'GWG Anlage', 'document', ${anlageDocId}, ${kontenrahmen}) returning id`;
        await tx`insert into journal_lines (entry_id, account, debit, credit, kost1) values
        (${e2!.id}, ${hardware}, 60000, 0, 'A'), (${e2!.id}, ${bank}, 0, 60000, null)`;
        await tx`update journal_entries set locked_at = now() where id = ${e2!.id}`;

        const [e3] = await tx<{ id: string }[]>`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values ('2026-05-04', 'AfA GWG', 'asset', gen_random_uuid(), ${kontenrahmen}) returning id`;
        await tx`insert into journal_lines (entry_id, account, debit, credit, kost1) values
        (${e3!.id}, ${afaGwg}, 60000, 0, 'A'), (${e3!.id}, ${hardware}, 0, 60000, null)`;
        await tx`update journal_entries set locked_at = now() where id = ${e3!.id}`;

        const [e4] = await tx<{ id: string }[]>`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values ('2026-05-05', 'Kfz-Steuer', 'manuell', gen_random_uuid(), ${kontenrahmen}) returning id`;
        await tx`insert into journal_lines (entry_id, account, debit, credit, kost1) values
        (${e4!.id}, ${kfzSteuer}, 12000, 0, 'A'), (${e4!.id}, ${bank}, 0, 12000, null)`;
        await tx`update journal_entries set locked_at = now() where id = ${e4!.id}`;
      });

      const { gruppen, buchungen } = await bericht({ von: "2026-05-01", bis: "2026-05-31", kostenstelle: "A", seite: 1 });
      // 500 € Hardware-GWG + 600 € AfA GWG + 120 € Kfz-Steuer = 1.220 € (ohne 600 € Anlagenzugang auf 0480/0670)
      expect(gruppen).toEqual([
        { code: null, name: "Ohne Kostenstelle", betrag: 0, ertrag: 0 },
        { code: "A", name: "Fahrzeug A", betrag: 122_000, ertrag: 0 },
      ]);
      expect(buchungen.map((b) => [b.konto, b.soll - b.haben])).toEqual([
        [kfzSteuer, 12_000],
        [afaGwg, 60_000],
        [hardware, 50_000],
      ]);
    },
  );
});
