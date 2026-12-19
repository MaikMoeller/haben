import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Geleistete Altanzahlung beim EÜR-Wechsel (#418)", () => {
  let sql: postgres.Sql;
  beforeAll(async () => {
    sql = await setupTestDb();
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate accounting_transitions, year_closings, annual_submissions, assets, company, journal_entries cascade`;
    await sql`insert into company(id,name,rechtsform,kontenrahmen,versteuerung) values(1,'Musterbetrieb','einzelunternehmen','SKR03','soll')`;
  });
  it.each([
    ["SKR03", "soll", "1510", "3200"],
    ["SKR04", "ist", "1180", "5200"],
  ] as const)(
    "%s/%s: bezahlter Aufwand, Eröffnungsbestand und spätere Lieferung wirken insgesamt einmal",
    async (kr, versteuerung, anzahlung, aufwand) => {
      await sql`update company set kontenrahmen=${kr}::kontenrahmen,versteuerung=${versteuerung}`;
      const { createManualEntry, ledgerRange, saldenliste } = await import("../buchhaltung/index.ts");
      const { euerForYear } = await import("../auswertungen/index.ts");
      const wechsel = await import("./index.ts");
      const { einzelBilanzgewinn } = await import("../jahreserklaerung/bilanzgewinn.ts");
      // Steuerfreie Lieferantenanzahlung, privat bezahlt; kein Vorsteuerabzug ohne Beleg.
      await createManualEntry(
        "test",
        {
          date: "2026-12-01",
          description: "Geleistete Warenanzahlung, privat bezahlt",
          lines: [
            { account: aufwand, debit: 30_000, credit: 0 },
            { account: ACCOUNTS[kr].privateinlagen, debit: 0, credit: 30_000 },
          ],
        },
        "2028-03-01",
      );
      expect((await euerForYear(2026)).gewinn).toBe(-30_000);
      await sql`insert into year_closings(year) values(2026)`;
      const entwurf = await wechsel.bilanzEntwurf({ year: 2027, kind: "wechsel" }, "2028-03-01");
      // Ohne strukturierten Lieferanten-Anzahlungsbeleg wird dieser Bestand ausdrücklich geprüft ergänzt.
      await wechsel.bilanzFestschreiben(
        "test",
        {
          year: entwurf.year,
          kind: entwurf.kind,
          stand: entwurf.stand,
          balances: [{ account: anzahlung, saldo: 30_000 }],
          corrections: [
            {
              bezeichnung: "Geleistete Warenanzahlung",
              betrag: 30_000,
              begruendung: "Privat bezahlte Anzahlung wurde 2026 als Betriebsausgabe abgezogen; Lieferung erst 2027.",
            },
          ],
          bestaetigt: true,
        },
        "2028-03-01",
      );
      expect((await saldenliste(ledgerRange({ beginnMonat: 1 }, 2027))).find((r) => r.account === anzahlung)?.saldo).toBe(30_000);
      expect((await einzelBilanzgewinn(2027)).gewinn).toBe(30_000);
      await createManualEntry(
        "test",
        {
          date: "2027-02-01",
          description: "Lieferung und Verbrauch der angezahlten Waren",
          lines: [
            { account: aufwand, debit: 30_000, credit: 0 },
            { account: anzahlung, debit: 0, credit: 30_000 },
          ],
        },
        "2028-03-01",
      );
      const gewinn = await einzelBilanzgewinn(2027);
      expect(gewinn.jahresergebnis).toBe(-30_000);
      expect(gewinn.uebergang).toBe(30_000);
      expect(gewinn.gewinn).toBe(0);
      expect((await euerForYear(2026)).gewinn + gewinn.gewinn).toBe(-30_000);
      expect((await saldenliste(ledgerRange({ beginnMonat: 1 }, 2027))).find((r) => r.account === anzahlung)?.saldo ?? 0).toBe(0);
      expect((await einzelBilanzgewinn(2028)).gewinn).toBe(0);
    },
    30_000,
  );
});
