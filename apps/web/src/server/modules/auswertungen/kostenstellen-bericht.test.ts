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

  const summe = (gruppen: { kost1: string | null; betrag: number; ertrag: number }[], kost1: string | null, feld: "betrag" | "ertrag") =>
    gruppen.filter((g) => g.kost1 === kost1).reduce((s, g) => s + g[feld], 0);

  async function buchen(datum: string, text: string, zeilen: readonly { konto: string; saldo: number; kost?: string; kost2?: string }[]) {
    return sql.begin(async (tx) => {
      const [e] = await tx<{ id: string }[]>`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values (${datum}, ${text}, 'manuell', gen_random_uuid(), 'SKR03') returning id`;
      for (const z of zeilen) {
        await tx`insert into journal_lines (entry_id, account, debit, credit, kost1, kost2) values
          (${e!.id}, ${z.konto}, ${Math.max(z.saldo, 0)}, ${Math.max(-z.saldo, 0)}, ${z.kost ?? null}, ${z.kost2 ?? null})`;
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
    expect((await bericht({ ...dezember, kost1: "ZAHLUNG" })).gruppen).toEqual([{ kost1: "ZAHLUNG", kost2: "NORD", betrag: 10_000, ertrag: 0 }]);
    expect((await bericht({ ...dezember, kost1: "ZAHLUNG", modus: "euer" })).gruppen).toEqual([]);
    // Die Vorsteuer trägt nur die KOST1 (#484), unter KOST2 steht sie bei „Ohne“
    expect((await bericht({ ...januar, modus: "euer" })).gruppen).toEqual([
      { kost1: "ZAHLUNG", kost2: null, betrag: 950, ertrag: 0 },
      { kost1: "ZAHLUNG", kost2: "NORD", betrag: 5_000, ertrag: 0 },
    ]);
    const zahlung = await bericht({ ...januar, kost2: "NORD", modus: "euer" });
    expect(zahlung.buchungen).toMatchObject([{ datum: "2026-01-20", kost1: "ZAHLUNG", kost2: "NORD", betrag: 5_000, ertrag: 0 }]);
    await buchen("2026-01-28", "Direkte Betriebseinnahme", [
      { konto: "1200", saldo: 11_900 },
      { konto: "8400", saldo: -10_000, kost: "ZAHLUNG" },
      { konto: "1776", saldo: -1_900 },
    ]);
    const amtlich = await euerAusDemJournal(2026, db);
    const jahresbericht = await bericht({ ...januar, bis: "2026-12-31", modus: "euer" });
    expect(jahresbericht.gruppen.reduce((s, z) => s + z.betrag, 0)).toBe(amtlich.ausgaben.reduce((s, z) => s + z.amount, 0));
    expect(jahresbericht.gruppen.reduce((s, z) => s + z.ertrag, 0)).toBe(amtlich.einnahmen.reduce((s, z) => s + z.amount, 0));
    expect(summe(jahresbericht.gruppen, "ZAHLUNG", "ertrag")).toBe(10_000);
    const [allocation] = await sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId}`;
    await bank.reverseAllocation("test", allocation!.id, "2026-02-20");
    const februar = await bericht({ von: "2026-02-01", bis: "2026-02-28", seite: 1, modus: "euer" });
    // Die Vorsteuer der Teilzahlung gehört zur KOST1 des Belegs (#484): 5 000 netto und 950 Vorsteuer wandern zurück
    expect(summe(februar.gruppen, "ZAHLUNG", "betrag")).toBe(-5_950);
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
    expect(gebucht.gruppen.filter((g) => g.kost1?.startsWith("VST_")).map((g) => [g.kost1, g.betrag])).toEqual([
      ["VST_A", 6_000],
      ["VST_B", 4_000],
    ]);
    // Nach EÜR-Datum gehört die Vorsteuer der Zahlungen zur KOST1 ihrer Position; die Summe bleibt die der EÜR
    const euer = await bericht({ von: "2026-03-01", bis: "2026-03-31", seite: 1, modus: "euer" });
    expect(euer.gruppen.filter((g) => g.kost1?.startsWith("VST_")).map((g) => [g.kost1, g.betrag])).toEqual([
      ["VST_A", 7_140],
      ["VST_B", 4_760],
    ]);
    expect(summe(euer.gruppen, null, "betrag")).toBe(0);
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
    const kostenImJanuar = async () => (await bericht(januar)).gruppen.map((g) => [g.kost1, g.betrag]);
    expect(await kostenImJanuar()).toEqual([["CENT2", 1]]);
    const [allocation] = await sql<{ id: string }[]>`
      select a.id from allocations a join bank_transactions b on b.id = a.transaction_id where b.booking_date = '2025-12-03'`;
    await bank.reverseAllocation("test", allocation!.id, "2026-01-04");
    expect(await kostenImJanuar()).toEqual([
      ["CENT1", -1],
      ["CENT2", 1],
    ]);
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
    const { gruppen, buchungen } = await bericht({ von: "2026-02-01", bis: "2026-02-28", kost1: "AUFTRAG", seite: 1 });
    expect(gruppen).toEqual([{ kost1: "AUFTRAG", kost2: null, betrag: 500, ertrag: 9_000 }]);
    expect(buchungen.map((b) => b.konto)).toEqual(["8400", "4970", "8400"]);
    expect(buchungen.at(-1)).toMatchObject({ buchungId: erloes, konto: "8400", ertrag: 10_000, betrag: 0 });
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
    expect((await bericht(maerz)).buchungen).toEqual([]);
    const { gruppen } = await bericht(maerz);
    const { buchungen } = await bericht({ ...maerz, kost1: "A" });
    expect(gruppen.map(({ kost1, betrag }) => [kost1, betrag])).toEqual([
      [null, 2_500],
      ["A", 6_000],
      ["B", 20_000],
    ]);
    expect(buchungen).toMatchObject([{ buchungId: beleg, text: "Tankrechnung", konto: "4530", betrag: 6_000, ertrag: 0 }]);
    expect((await bericht({ ...maerz, kost1: "" })).buchungen).toMatchObject([{ text: "Nicht zugeordnet" }]);
    expect((await bericht({ ...maerz, kost1: "B" })).buchungen.map((b) => b.konto)).toEqual(["4581", "4510", "4530"]);
    expect(summe((await bericht({ ...maerz, bis: "2026-04-30" })).gruppen, "A", "betrag")).toBe(0);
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

      const { gruppen, buchungen } = await bericht({ von: "2026-05-01", bis: "2026-05-31", kost1: "A", seite: 1 });
      // 500 € Hardware-GWG + 600 € AfA GWG + 120 € Kfz-Steuer = 1.220 € (ohne 600 € Anlagenzugang auf 0480/0670)
      expect(gruppen).toEqual([{ kost1: "A", kost2: null, betrag: 122_000, ertrag: 0 }]);
      expect(buchungen.map((b) => [b.konto, b.betrag])).toEqual([
        [kfzSteuer, 12_000],
        [afaGwg, 60_000],
        [hardware, 50_000],
      ]);
    },
  );

  describe("Filter und Zeitraum (#3669)", () => {
    const aufwand = (datum: string, text: string, betrag: number, kost?: string, kost2?: string) =>
      buchen(datum, text, [
        { konto: "4970", saldo: betrag, ...(kost ? { kost } : {}), ...(kost2 ? { kost2 } : {}) },
        { konto: "1200", saldo: -betrag },
      ]);

    beforeAll(async () => {
      await leeren(sql)`truncate journal_lines, journal_entries, document_splits, document_amounts, documents, assets, cost_centers, company cascade`;
      await sql`insert into company (id, name, kontenrahmen) values (1, 'Musterwerkstatt', 'SKR03')`;
      await sql`insert into cost_centers (dimension, code, name, created_by) values
        ('kost1', 'W', 'Werkstatt', 'test'), ('kost2', 'P1', 'Projekt Nord', 'test')`;
      await aufwand("2025-11-03", "Material Vorjahr", 100, "W", "P1");
      await aufwand("2026-02-03", "Material", 200, "W", "P1");
      await aufwand("2026-02-04", "Werkstatt allgemein", 400, "W");
      await aufwand("2026-02-05", "Projekt ohne Bereich", 800, undefined, "P1");
      await aufwand("2026-02-06", "Ohne alles", 1_600);
    });

    const jahr2026 = { von: "2026-01-01", bis: "2026-12-31", seite: 1 };

    it.each([
      [{ kost1: "W", kost2: "P1" }, ["Material"]],
      [{ kost1: "W", kost2: "" }, ["Werkstatt allgemein"]],
      [{ kost1: "", kost2: "P1" }, ["Projekt ohne Bereich"]],
      [{ kost1: "", kost2: "" }, ["Ohne alles"]],
      [{ kost1: "W" }, ["Werkstatt allgemein", "Material"]],
      [{ kost2: "P1" }, ["Projekt ohne Bereich", "Material"]],
    ])("verknüpft %o mit Und, Summen und Buchungen gleich", async (filter, texte) => {
      const { gruppen, buchungen } = await bericht({ ...jahr2026, ...filter });
      expect(buchungen.map((b) => b.text)).toEqual(texte);
      expect(gruppen.reduce((s, g) => s + g.betrag, 0)).toBe(buchungen.reduce((s, b) => s + b.betrag, 0));
    });

    it("rechnet ohne Grenzen über alle Jahre und bietet alle Kostenstellen zur Wahl", async () => {
      const alle = await bericht({ seite: 1, kost2: "P1" });
      expect(alle.buchungen.map((b) => b.text)).toEqual(["Projekt ohne Bereich", "Material", "Material Vorjahr"]);
      expect(alle.auswahl.kost1).toEqual([{ code: "W", name: "Werkstatt", archiviert: false }]);
    });

    it("liefert mit seite „alle“ jede Buchung, auch ohne Filter und über die Seitengröße hinaus", async () => {
      for (let i = 0; i < 51; i++) await aufwand("2024-03-01", `Kleinteil ${i}`, 1);
      const zeitraum = { von: "2024-01-01", bis: "2024-12-31" };
      expect((await bericht({ ...zeitraum, seite: "alle" })).buchungen).toHaveLength(51);
      const erste = await bericht({ ...zeitraum, kost1: "", seite: 1 });
      expect([erste.buchungen.length, erste.weitere]).toEqual([50, true]);
    });

    it("setzt nach EÜR-Datum die Jahre zusammen, mit den Jahreswerten je Jahr", async () => {
      const { createAsset } = await import("../buchhaltung/assets.ts");
      const { euerAusDemJournal } = await import("./euer-quelle.ts");
      const { db } = await import("../../db/index.ts");
      await createAsset("test", {
        name: "Kamera",
        kind: "sonstiges",
        method: "linear",
        acquisitionDate: "2025-01-10",
        cost: 240_000,
        usefulLifeMonths: 48,
        disposalDate: null,
        note: "",
      } as Parameters<typeof createAsset>[1]);
      const bericht2 = await bericht({ von: "2025-01-01", bis: "2026-12-31", seite: "alle", modus: "euer" });
      const amtlich = await Promise.all([euerAusDemJournal(2025, db), euerAusDemJournal(2026, db)]);
      expect(bericht2.gruppen.reduce((s, g) => s + g.betrag, 0)).toBe(amtlich.flatMap((e) => e.ausgaben).reduce((s, z) => s + z.amount, 0));
      expect(bericht2.buchungen.filter((b) => b.datum === null).map((b) => b.text)).toEqual(["EÜR-Jahreswert 2026", "EÜR-Jahreswert 2025"]);
    });
  });
});
