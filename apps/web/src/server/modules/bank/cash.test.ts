import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

describe.skipIf(!testDatabaseUrl)("Kassenbuch (Postgres)", () => {
  let cash: typeof import("./cash.ts");
  let documents: typeof import("../belege/documents.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const today = "2026-10-04";

  beforeAll(async () => {
    sql = await setupTestDb();
    cash = await import("./cash.ts");
    documents = await import("../belege/documents.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate cash_entries, journal_lines, journal_entries, document_amounts, documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'SKR03')`;
  });

  async function cashDocument(date: string, net: number, tax: number) {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, net % 256, tax % 256, 7]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: "kassenbon.jpg" });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Schreibwaren Huber",
        supplierUstId: "",
        invoiceNumber: "B-17",
        documentDate: date,
        dueDate: null,
        category: "buero",
        payment: "kasse",
        note: "",
        amounts: [{ taxRate: 1900, net, tax }],
      }),
    );
    return id;
  }

  it("bucht Einlage, Barbeleg und Geldtransit, nummeriert fortlaufend und lässt den Bestand nie negativ werden", async () => {
    const bon = await cashDocument("2026-10-02", 2_000, 380);
    // Ohne Geld in der Kasse lässt sich der Bon nicht bar bezahlen
    await expect(documents.bookDocument(actor, bon)).rejects.toThrow(/Kassenbestand würde am 02\.10\.2026 negativ/);
    expect(await sql`select status from documents where id = ${bon}`).toEqual([{ status: "neu" }]);

    await cash.createCashEntry(actor, { kind: "einlage", date: "2026-10-01", amount: 5_000, text: "Wechselgeld" }, today);
    await documents.bookDocument(actor, bon);
    await cash.createCashEntry(actor, { kind: "einzahlung", date: "2026-10-03", amount: 2_000 }, today);
    await expect(cash.createCashEntry(actor, { kind: "entnahme", date: "2026-10-03", amount: 1_000 }, today)).rejects.toThrow(/negativ/);
    await expect(cash.createCashEntry(actor, { kind: "einlage", date: "2026-10-05", amount: 100 }, today)).rejects.toThrow(/Zukunft/);
    // Eine Entnahme vor dem Bon würde den Bestand am Tag des Bons negativ machen
    await expect(cash.createCashEntry(actor, { kind: "entnahme", date: "2026-10-01", amount: 2_700 }, today)).rejects.toThrow(/02\.10\.2026/);

    const book = await cash.cashBook(2026);
    expect(book.entries.map((e) => [e.number, e.kind, e.amount, e.balance])).toEqual([
      [1, "einlage", 5_000, 5_000],
      [2, "beleg", -2_380, 2_620],
      [3, "einzahlung", -2_000, 620],
    ]);
    expect(book).toMatchObject({ opening: 0, closing: 620, current: 620 });

    const accounts = async (sourceId: string) =>
      (
        await sql`select l.account, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id where e.source_id = ${sourceId} order by l.debit desc`
      ).map((l) => ({ ...l }));
    expect((await accounts(bon)).at(-1)).toEqual({ account: "1000", debit: 0, credit: 2_380 });
    const transit = book.entries[2]!;
    expect(await accounts(transit.id)).toEqual([
      { account: "1360", debit: 2_000, credit: 0 },
      { account: "1000", debit: 0, credit: 2_000 },
    ]);

    // Storno als Gegenzeile; Belegzeilen und Doppelstorno nicht
    await expect(cash.reverseCashEntry(actor, book.entries[1]!.id, today)).rejects.toThrow(/Belege/);
    const storno = await cash.reverseCashEntry(actor, transit.id, today);
    expect(storno).toMatchObject({ number: 4, date: today, amount: 2_000, reversesId: transit.id });
    await expect(cash.reverseCashEntry(actor, transit.id, today)).rejects.toThrow(/bereits storniert/);
    expect((await cash.cashBook(2026)).current).toBe(2_620);

    await expect(sql`update cash_entries set amount = 1`).rejects.toThrow();
    await expect(sql`delete from cash_entries`).rejects.toThrow();

    const csv = await cash.cashBookCsv(2026);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toContain('2;"2026-10-02";"Beleg";"Schreibwaren Huber · B-17";;23,80;26,20');
    // Text, den Excel als Formel läse, bekommt ein ' vorangestellt
    await cash.createCashEntry(actor, { kind: "einlage", date: today, amount: 100, text: '=HYPERLINK("http://x")' }, today);
    expect(await cash.cashBookCsv(2026)).toContain(`"'=HYPERLINK(""http://x"")"`);

    // EÜR: bar bezahlter Beleg zählt am Belegdatum
    const reports = await import("../auswertungen/reports.ts");
    const euer = await reports.euerForYear(2026);
    expect(euer.ausgaben.filter((l) => l.amount !== 0).map((l) => [l.key, l.amount])).toEqual([
      ["ausgabe:buero", 2_000],
      ["vorsteuer", 380],
    ]);
    expect(euer.monthly.ausgaben[9]).toBe(2_000);
  });

  /** Zeilen der Buchung zu einer Kassenzeile, Soll zuerst */
  async function journalLines(cashEntryId: string) {
    const rows = await sql`select l.account, l.debit, l.credit from journal_lines l join cash_entries c on c.journal_entry_id = l.entry_id
      where c.id = ${cashEntryId} order by l.debit desc`;
    return rows.map((l) => [l.account, Number(l.debit), Number(l.credit)]);
  }

  async function kontenrahmenUndRechtsform(kontenrahmen: "SKR03" | "SKR04", rechtsform: "einzelunternehmen" | "gmbh") {
    await sql`update company set kontenrahmen = ${kontenrahmen}, rechtsform = ${rechtsform}`;
  }

  // Konten je Rahmen und Rechtsform; in der GmbH steht auf beiden Seiten das Verrechnungskonto des Gesellschafters
  it.each([
    ["SKR03", "einzelunternehmen", "entnahme", "1000", "1800"],
    ["SKR03", "einzelunternehmen", "einlage", "1000", "1890"],
    ["SKR04", "einzelunternehmen", "entnahme", "1600", "2100"],
    ["SKR04", "einzelunternehmen", "einlage", "1600", "2180"],
    ["SKR03", "gmbh", "entnahme", "1000", "0730"],
    ["SKR04", "gmbh", "einlage", "1600", "3510"],
    ["SKR03", "einzelunternehmen", "einzahlung", "1000", "1360"],
    ["SKR04", "einzelunternehmen", "abhebung", "1600", "1460"],
  ] as const)("Storno gleicht das Gegenkonto der Buchung aus (%s, %s, %s)", async (kontenrahmen, rechtsform, kind, kasse, gegenkonto) => {
    await kontenrahmenUndRechtsform(kontenrahmen, rechtsform);
    // Anfangsbestand über eine andere Art, damit das geprüfte Gegenkonto nur Buchung und Storno trägt
    const anfang = kind === "einzahlung" || kind === "abhebung" ? "einlage" : "abhebung";
    await cash.createCashEntry(actor, { kind: anfang, date: "2026-10-01", amount: 10_000 }, today);
    const original = await cash.createCashEntry(actor, { kind, date: "2026-10-02", amount: 2_500 }, today);
    const ausgang = original.amount < 0;
    expect(await journalLines(original.id)).toEqual([
      [ausgang ? gegenkonto : kasse, 2_500, 0],
      [ausgang ? kasse : gegenkonto, 0, 2_500],
    ]);

    const storno = await cash.reverseCashEntry(actor, original.id, today);
    expect(await journalLines(storno.id)).toEqual([
      [ausgang ? kasse : gegenkonto, 2_500, 0],
      [ausgang ? gegenkonto : kasse, 0, 2_500],
    ]);
    const { saldenliste } = await import("../buchhaltung/index.ts");
    const salden = await saldenliste({ from: "2026-01-01", to: "2027-01-01" });
    expect(salden.filter((z) => z.soll !== 0 || z.haben !== 0 || z.saldo !== 0).map((z) => z.account)).not.toContain(gegenkonto);
    expect(salden.find((z) => z.account === kasse)?.saldo).toBe(10_000);
  });

  it.each(["SKR03", "SKR04"] as const)("Anlage EÜR: Storno im selben Jahr hebt sich auf, im Folgejahr ohne negativen Betrag (%s)", async (kontenrahmen) => {
    await kontenrahmenUndRechtsform(kontenrahmen, "einzelunternehmen");
    const { privateMovements } = await import("../jahreserklaerung/entnahmen-einlagen.ts");
    await cash.createCashEntry(actor, { kind: "abhebung", date: "2025-01-02", amount: 50_000 }, today);
    const entnahme = await cash.createCashEntry(actor, { kind: "entnahme", date: "2025-03-01", amount: 2_500 }, today);
    const einlage = await cash.createCashEntry(actor, { kind: "einlage", date: "2025-03-01", amount: 4_000 }, today);
    await cash.reverseCashEntry(actor, entnahme.id, "2025-03-02");
    await cash.reverseCashEntry(actor, einlage.id, "2025-03-02");
    expect(await privateMovements(2025)).toEqual({ entnahmen: 0, einlagen: 0 });

    // Storno erst im Folgejahr: Dort steht sonst nichts auf dem Konto, der Rest zählt auf der anderen Seite
    const spaeteEntnahme = await cash.createCashEntry(actor, { kind: "entnahme", date: "2025-12-30", amount: 2_500 }, today);
    await cash.reverseCashEntry(actor, spaeteEntnahme.id, "2026-01-02");
    expect(await privateMovements(2025)).toEqual({ entnahmen: 2_500, einlagen: 0 });
    expect(await privateMovements(2026)).toEqual({ entnahmen: 0, einlagen: 2_500 });

    // Mit weiteren Entnahmen im Folgejahr mindert er sie nur
    await cash.createCashEntry(actor, { kind: "entnahme", date: "2026-02-01", amount: 6_000 }, today);
    expect(await privateMovements(2026)).toEqual({ entnahmen: 3_500, einlagen: 0 });

    const spaeteEinlage = await cash.createCashEntry(actor, { kind: "einlage", date: "2025-12-31", amount: 4_000 }, today);
    await cash.reverseCashEntry(actor, spaeteEinlage.id, "2026-01-02");
    expect(await privateMovements(2025)).toEqual({ entnahmen: 2_500, einlagen: 4_000 });
    expect(await privateMovements(2026)).toEqual({ entnahmen: 7_500, einlagen: 0 });
  });

  it.each([
    ["SKR03", "1890", "1800"],
    ["SKR04", "2180", "2100"],
  ] as const)("Anlage EÜR: Sind beide Seiten negativ, verrechnet Haben sie, statt sie zu tauschen (%s)", async (kontenrahmen, einlagen, entnahmen) => {
    await kontenrahmenUndRechtsform(kontenrahmen, "einzelunternehmen");
    const { createManualEntry } = await import("../buchhaltung/index.ts");
    const { privateMovements } = await import("../jahreserklaerung/entnahmen-einlagen.ts");
    // Umbuchung eines früheren, auf dem falschen Privatkonto gebuchten Stornos, erst im Folgejahr
    const lines = [
      { account: einlagen, debit: 2_500, credit: 0 },
      { account: entnahmen, debit: 0, credit: 2_500 },
    ];
    await createManualEntry(actor, { date: "2026-02-01", description: "Umbuchung Privatkonten", lines }, today);
    expect(await privateMovements(2026)).toEqual({ entnahmen: 0, einlagen: 0 });
  });
});
