import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Steuerlicher Bilanzgewinn für Anlage G/S und E-Bilanz (#418)", () => {
  let sql: postgres.Sql;
  beforeAll(async () => {
    sql = await setupTestDb();
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  it.each([
    ["SKR03", "1200", "1400", "8400", "1776", "4650", "4635", "4320"],
    ["SKR04", "1800", "1200", "4400", "3806", "6640", "6620", "7610"],
  ] as const)(
    "%s: außerbilanzielle Korrekturen und Übergang zählen einmal, ohne Körperschaftsteuer",
    async (kr, bank, forderung, erloes, ust, bewirtung, geschenk, gewst) => {
      await leeren(
        sql,
      )`truncate accounting_transitions,year_closings,annual_submissions,assets,bank_accounts,invoices,documents,cash_entries,journal_lines,journal_entries,company cascade`;
      await sql`insert into company(id,name,rechtsform,kontenrahmen,einkunftsart) values(1,'Musterbetrieb','einzelunternehmen',${kr}::kontenrahmen,'gewerbe')`;
      await sql`insert into year_closings(year) values(2026)`;
      const wechsel = await import("../gewinnermittlung/index.ts");
      const entwurf = await wechsel.bilanzEntwurf({ year: 2027, kind: "wechsel" }, "2028-03-01");
      await wechsel.bilanzFestschreiben(
        "test",
        {
          year: 2027,
          kind: "wechsel",
          stand: entwurf.stand,
          balances: [{ account: bank, saldo: 100_000 }],
          corrections: [{ bezeichnung: "Geprüfter Warenbestand", betrag: 25_000, begruendung: "In der EÜR bereits abgesetzte Waren laut Inventur." }],
          bestaetigt: true,
        },
        "2028-03-01",
      );
      const ledger = await import("../buchhaltung/index.ts");
      const { withActor } = await import("../../db/actor.ts");
      await withActor("test", async (tx) => {
        const books = await ledger.openBooks(tx);
        await ledger.post(tx, books, {
          date: "2027-03-01",
          description: "Leistung noch unbezahlt",
          sourceType: "invoice",
          sourceId: crypto.randomUUID(),
          lines: [
            { account: forderung, debit: 119_000, credit: 0, taxCode: null },
            { account: erloes, debit: 0, credit: 100_000, taxCode: null },
            { account: ust, debit: 0, credit: 19_000, taxCode: null },
          ],
        });
        for (const [account, betrag] of [
          [bewirtung, 10_000],
          [geschenk, 7_000],
          [gewst, 20_000],
        ] as const)
          await ledger.post(tx, books, {
            date: "2027-04-01",
            description: "Gebuchter Aufwand",
            sourceType: "document",
            sourceId: crypto.randomUUID(),
            lines: [
              { account, debit: betrag, credit: 0, taxCode: null },
              { account: bank, debit: 0, credit: betrag, taxCode: null },
            ],
          });
      });
      const { einzelBilanzgewinn } = await import("./bilanzgewinn.ts");
      const gewinn = await einzelBilanzgewinn(2027);
      expect(gewinn).toMatchObject({
        jahresergebnis: 63_000,
        uebergang: 25_000,
        gewinn: 118_000,
        hinzurechnungen: { nichtAbziehbar: 10_000, gewerbesteuer: 20_000 },
      });
      expect(gewinn.fpl["fpl.netIncome"]).toBe(63_000);
      const { ebilanzDaten } = await import("./ebilanz.ts");
      const { loadCompany } = await import("../stammdaten/index.ts");
      const { ebilanzPruefen } = await import("@haben/elster");
      const bericht = await ebilanzDaten(2027, await loadCompany());
      expect(bericht.issues).toEqual([]);
      expect(ebilanzPruefen({ year: 2027, ...bericht.daten }).get("fpl")).toBe(gewinn.gewinn);
      const { annualOverview } = await import("./annual.ts");
      expect((await annualOverview(2027, "2028-03-01")).est).toMatchObject({ gewinn: gewinn.gewinn, gewinnermittlung: "bilanz", uebergang: 25_000 });
      await sql`update company set taxpayer='{"a":{"vorname":"Max","name":"Muster"}}'`;
      const { meinElsterWerte } = await import("./mein-elster.ts");
      const est = await meinElsterWerte("est", 2027, "2028-03-01");
      expect(est.felder.find((f) => f.kennung === "E0800302")?.wert).toBe("1180");
      const { prepaymentBasis } = await import("../finanzamt/index.ts");
      const prognose = await prepaymentBasis("2027-07-02");
      expect(prognose.profitSoFar).toBe(118_000);
      expect(prognose.profitForecast).toBe(Math.round((93_000 * 365) / 183 / 100) * 100 + 25_000);
      expect((await einzelBilanzgewinn(2028)).gewinn).toBe(0);
      await expect(einzelBilanzgewinn(2026)).rejects.toThrow(/Bilanzjahr/);
      // Beim Einzelunternehmen bucht Haben schon den Steuerplan. Die E-Bilanz darf Sonder-AfA nicht nochmals abziehen.
      const anlagekonto = kr === "SKR03" ? "0480" : "0670";
      await sql`insert into assets(name,kind,account,method,acquisition_date,cost,useful_life_months,special_depreciation)
      values('Musteranlage','ausstattung',${anlagekonto},'linear','2027-01-01',1000000,60,'[{"year":2027,"amount":400000}]')`;
      await withActor("test", async (tx) => {
        const books = await ledger.openBooks(tx);
        await ledger.post(tx, books, {
          date: "2027-01-01",
          description: "Finanzierte Musteranlage",
          sourceType: "document",
          sourceId: crypto.randomUUID(),
          lines: [
            { account: anlagekonto, debit: 1_000_000, credit: 0, taxCode: null },
            { account: kr === "SKR03" ? "1890" : "2180", debit: 0, credit: 1_000_000, taxCode: null },
          ],
        });
      });
      await ledger.bookDepreciation("test", 2027, "2028-03-01");
      const mitAfa = await einzelBilanzgewinn(2027);
      expect(mitAfa.jahresergebnis).toBe(63_000 - 600_000);
      const bilanzMitAfa = await ebilanzDaten(2027, await loadCompany());
      expect(bilanzMitAfa.issues).toEqual([]);
      expect(ebilanzPruefen({ year: 2027, ...bilanzMitAfa.daten }).get("fpl")).toBe(mitAfa.gewinn);
    },
  );
});
