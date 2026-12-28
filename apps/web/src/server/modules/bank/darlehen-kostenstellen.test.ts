import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * KOST1 und KOST2 am Darlehen (#3672): Vorgabe am Darlehen, beim Direktbuchen änderbar, auf allen Zeilen außer dem
 * Geldkonto. SKR03 und SKR04, Ist und Soll.
 */

describe.skipIf(!testDatabaseUrl)("Darlehen mit Kostenstellen (Postgres)", () => {
  let bank: typeof import("./index.ts");
  let kosten: typeof import("../kostenstellen/index.ts");
  let auswertungen: typeof import("../auswertungen/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    kosten = await import("../kostenstellen/index.ts");
    auswertungen = await import("../auswertungen/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate allocations, loans, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, year_closings,
      cost_centers, betriebe, company cascade`;
    await sql`insert into company (id, name, rechtsform, kontenrahmen, versteuerung, taetigkeit, einkunftsart)
      values (1, 'Nordlicht Software', 'einzelunternehmen', ${kontenrahmen}, ${versteuerung}, 'Werkstatt', 'gewerbe')`;
  }

  async function stellen() {
    const anlegen = (dimension: "kost1" | "kost2", code: string) => kosten.createCostCenter(actor, { dimension, code, name: code });
    return { k1: await anlegen("kost1", "100"), k1b: await anlegen("kost1", "200"), k2: await anlegen("kost2", "P1") };
  }

  const darlehen = { name: "Hausbank", lender: "bank", term: "ohne", purpose: "betrieb", openingBalance: 25_000_00, openingDate: "2026-01-01" } as const;

  async function umsatz(amount: number, tag = "2026-03-31") {
    const [konto] = await sql<{ id: string }[]>`select id from bank_accounts`;
    const id = konto?.id ?? (await bank.createAccount(actor, { name: "Girokonto", iban: "DE02120300000000202051", purpose: "geschaeft" })).id;
    await bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: id,
      bookingDate: tag,
      amount,
      counterpartyName: "Hausbank",
      purpose: `Rate ${amount}`,
    });
    return (await sql<{ id: string }[]>`select id from bank_transactions where amount = ${amount}`)[0]!.id;
  }

  /** Zeilen der Zuordnungen als [Konto, KOST1, KOST2] */
  const zeilen = async () =>
    (
      await sql<{ account: string; kost1: string | null; kost2: string | null }[]>`
        select l.account, l.kost1, l.kost2 from journal_lines l join journal_entries e on e.id = l.entry_id
         where e.source_type = 'allocation' order by l.account, l.kost1 nulls first`
    ).map((z) => [z.account, z.kost1, z.kost2]);

  type Wahl = { kost1Id?: string | null; kost2Id?: string | null };
  const rate = (loanId: string, tilgung: Wahl = {}, zins: Wahl = {}) => [
    { kind: "darlehen" as const, amount: -800_00, darlehen: { loanId, part: "tilgung" as const }, ...tilgung },
    { kind: "darlehen" as const, amount: -200_00, darlehen: { loanId, part: "zins" as const }, ...zins },
  ];

  it("SKR03, Ist: Die Vorgabe gilt für Tilgung und Zinsen, nicht für das Bankkonto", async () => {
    await firma("SKR03", "ist");
    const s = await stellen();
    const loanId = await bank.createLoan(actor, { ...darlehen, defaultKost1Id: s.k1, defaultKost2Id: s.k2 });
    await bank.allocateSplit(actor, { transactionId: await umsatz(-1000_00), parts: rate(loanId) });
    expect(await zeilen()).toEqual([
      ["0630", "100", "P1"],
      ["1200", null, null],
      ["1200", null, null],
      ["2120", "100", "P1"],
    ]);
    expect(await sql`select art, befund from haben_integrity_problems(100)`).toEqual([]);
  });

  it("Jeder Teil einer Aufteilung bekommt seine eigene Wahl", async () => {
    await firma("SKR03", "ist");
    const s = await stellen();
    const loanId = await bank.createLoan(actor, { ...darlehen, defaultKost1Id: s.k1, defaultKost2Id: s.k2 });
    await bank.allocateSplit(actor, { transactionId: await umsatz(-1000_00), parts: rate(loanId, { kost1Id: null }, { kost1Id: s.k1b, kost2Id: null }) });
    expect(await zeilen()).toEqual([
      ["0630", null, "P1"],
      ["1200", null, null],
      ["1200", null, null],
      ["2120", "200", null],
    ]);
  });

  it("SKR04, Soll: beim Buchen geändert und geleert, auch für Auszahlung und Gebühr", async () => {
    await firma("SKR04", "soll");
    const s = await stellen();
    const loanId = await bank.createLoan(actor, { ...darlehen, defaultKost1Id: s.k1, defaultKost2Id: s.k2 });
    const wahl = { kost1Id: s.k1b, kost2Id: null };
    await bank.allocate(actor, {
      kind: "darlehen",
      transactionId: await umsatz(5_000_00),
      amount: 5_000_00,
      darlehen: { loanId, part: "auszahlung" },
      ...wahl,
    });
    await bank.allocate(actor, { kind: "darlehen", transactionId: await umsatz(-50_00), amount: -50_00, darlehen: { loanId, part: "gebuehr" }, ...wahl });
    expect(await zeilen()).toEqual([
      ["1800", null, null],
      ["1800", null, null],
      ["3150", "200", null],
      ["7355", "200", null],
    ]);
  });

  it("Die Vorgabe bleibt änderbar, auch nach Zahlungen; ohne Vorgabe bucht Haben ohne Kostenstelle", async () => {
    await firma("SKR03", "ist");
    const s = await stellen();
    const loanId = await bank.createLoan(actor, darlehen);
    const zins = { kind: "darlehen" as const, darlehen: { loanId, part: "zins" as const } };
    await bank.allocate(actor, { ...zins, transactionId: await umsatz(-10_00), amount: -10_00 });
    await bank.updateLoanDefaults(actor, { id: loanId, defaultKost1Id: s.k1b, defaultKost2Id: s.k2, interestOwnAccountId: null });
    expect((await bank.listLoans())[0]).toMatchObject({ defaultKost1Id: s.k1b, defaultKost2Id: s.k2 });
    await bank.allocate(actor, { ...zins, transactionId: await umsatz(-20_00), amount: -20_00 });
    expect((await zeilen()).filter(([konto]) => konto === "2120")).toEqual([
      ["2120", null, null],
      ["2120", "200", "P1"],
    ]);
  });

  it("Eine archivierte Vorgabe zählt nicht mehr, lässt sich aber behalten; neu wählen lässt sie sich nicht", async () => {
    await firma("SKR03", "ist");
    const s = await stellen();
    const loanId = await bank.createLoan(actor, { ...darlehen, defaultKost1Id: s.k1 });
    await kosten.setCostCenterArchived(actor, s.k1, true);
    await bank.updateLoanDefaults(actor, { id: loanId, defaultKost1Id: s.k1, defaultKost2Id: s.k2, interestOwnAccountId: null });
    await bank.allocate(actor, { kind: "darlehen", transactionId: await umsatz(-10_00), amount: -10_00, darlehen: { loanId, part: "zins" } });
    expect((await zeilen()).filter(([konto]) => konto === "2120")).toEqual([["2120", null, "P1"]]);
    await expect(bank.createLoan(actor, { ...darlehen, name: "Zweites", defaultKost1Id: s.k1 })).rejects.toThrow(/archiviert/);
    await expect(bank.updateLoanDefaults(actor, { id: loanId, defaultKost1Id: s.k2, defaultKost2Id: null, interestOwnAccountId: null })).rejects.toThrow(
      /KOST2/,
    );
  });

  it("Mit mehreren Betrieben zählen die Zinsen zum Betrieb der KOST1", async () => {
    await firma("SKR03", "ist");
    await kosten.setBetriebe(actor, true);
    const lehre = await kosten.createBetrieb(actor, { name: "Lehre", einkunftsart: "selbstaendig" });
    const kost1 = await kosten.createCostCenter(actor, { dimension: "kost1", code: "L1", name: "Lehre", betriebId: lehre });
    const loanId = await bank.createLoan(actor, { ...darlehen, defaultKost1Id: kost1 });
    await bank.allocate(actor, { kind: "darlehen", transactionId: await umsatz(-200_00), amount: -200_00, darlehen: { loanId, part: "zins" } });
    const je = (await auswertungen.euerJeBetrieb(2026))!.je;
    expect(je.get(lehre)?.euer.ausgaben.find((z) => z.key === "schuldzinsen")?.amount).toBe(200_00);
    expect([...je].filter(([id]) => id !== lehre).map(([, b]) => b.euer.totalAusgaben)).toEqual([0]);
  });
});
