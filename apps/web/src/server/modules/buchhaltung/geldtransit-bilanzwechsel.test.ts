import type postgres from "postgres";
import { ACCOUNTS, type Kontenrahmen } from "@haben/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withActor } from "../../db/actor.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Geldtransit über den Wechsel von der EÜR zur Bilanz (#3663)", () => {
  let sql: postgres.Sql;
  let ledger: typeof import("./index.ts");
  let gewinnermittlung: typeof import("../gewinnermittlung/index.ts");
  const heute = "2026-12-21";

  beforeAll(async () => {
    sql = await setupTestDb();
    ledger = await import("./index.ts");
    gewinnermittlung = await import("../gewinnermittlung/index.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate accounting_transitions,year_closings,bank_accounts,journal_lines,journal_entries,company cascade`;
  });

  const firma = (kontenrahmen: Kontenrahmen, rechtsform = "einzelunternehmen", beginn = 1) =>
    sql`insert into company(id,name,rechtsform,kontenrahmen,wirtschaftsjahr_beginn) values(1,'Musterbetrieb',${rechtsform},${kontenrahmen},${beginn})`;

  /** Übertrag über 1.000 €: der Abgang steht im Soll des Geldtransitkontos, der Eingang im Haben */
  const buche = (date: string, seite: "abgang" | "eingang") =>
    withActor("test:Geldtransit", async (tx) => {
      const books = await ledger.openBooks(tx);
      const { bank, geldtransit } = ACCOUNTS[books.kontenrahmen];
      const [soll, haben] = seite === "abgang" ? [geldtransit, bank] : [bank, geldtransit];
      return ledger.post(tx, books, {
        date,
        description: "Übertrag zwischen eigenen Konten",
        sourceType: "manuell",
        sourceId: crypto.randomUUID(),
        lines: [
          { account: soll, debit: 100_000, credit: 0, taxCode: null },
          { account: haben, debit: 0, credit: 100_000, taxCode: null },
        ],
      });
    });

  /** Schließt das EÜR-Jahr und schreibt den Entwurf der Eröffnung fest, wie ihn Haben vorschlägt, oder ohne Bestände */
  async function wechsleZurBilanz(year: number, ohneBestaende = false) {
    await sql`insert into year_closings(year) values(${year - 1})`;
    const { stand, balances } = await gewinnermittlung.bilanzEntwurf({ year, kind: "wechsel" }, heute);
    const bestaende = ohneBestaende ? [] : balances.map(({ account, saldo }) => ({ account, saldo }));
    await gewinnermittlung.bilanzFestschreiben(
      "test:Geldtransit",
      { year, kind: "wechsel", stand, balances: bestaende, corrections: [], bestaetigt: true },
      heute,
    );
  }

  it.each(["SKR03", "SKR04"] as const)("%s: der Übertrag aus dem Vorjahr zählt nur mit der Eröffnung", async (kontenrahmen) => {
    await firma(kontenrahmen);
    await buche("2025-12-30", "abgang");
    expect(await ledger.transitBalance()).toBe(100_000);
    await wechsleZurBilanz(2026);
    expect(await ledger.transitBalance()).toBe(100_000);
    await buche("2026-01-02", "eingang");
    expect(await ledger.transitBalance()).toBe(0);
  });

  it("zählt ab dem ersten Tag eines abweichenden Wirtschaftsjahres", async () => {
    await firma("SKR03", "ek", 7);
    await buche("2025-06-30", "abgang");
    await wechsleZurBilanz(2026, true);
    expect(await ledger.transitBalance()).toBe(0);
    await buche("2025-07-01", "abgang");
    expect(await ledger.transitBalance()).toBe(100_000);
  });

  it("zählt frühere Buchungen auch dann nicht mit, wenn die geprüfte Eröffnung keine Bestände hat", async () => {
    await firma("SKR03");
    await buche("2025-12-30", "abgang");
    await wechsleZurBilanz(2026, true);
    expect(await ledger.transitBalance()).toBe(0);
  });

  it.each(["einzelunternehmen", "gmbh", "ug"])("%s ohne Wechsel: zählt über alle Jahre", async (rechtsform) => {
    await firma("SKR03", rechtsform);
    await buche("2025-12-30", "abgang");
    expect(await ledger.transitBalance()).toBe(100_000);
    await buche("2026-01-02", "eingang");
    expect(await ledger.transitBalance()).toBe(0);
  });
});
