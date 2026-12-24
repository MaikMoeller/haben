import { ACCOUNTS, type Kontenrahmen, type Versteuerung } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

// Eine importierte Zahlung über die Kreditkartenabrechnung wirkt in der EÜR wie eine über die Bank (#3802): Nachsteuer
// (SKR03 1782, SKR04 3832) und Steuer im EU-Ausland (1767, 3817) ordnet nur eine Importzahlung zu. Beträge sind erfunden.
describe.skipIf(!testDatabaseUrl)("EÜR: importierte Zahlungen über die Kreditkartenabrechnung (Postgres, #3802)", () => {
  let sql: postgres.Sql;
  let imports: typeof import("../datenimport/index.ts");
  let reports: typeof import("./reports.ts");
  let database: typeof import("../../db/index.ts");
  beforeAll(async () => {
    sql = await setupTestDb();
    imports = await import("../datenimport/index.ts");
    reports = await import("./reports.ts");
    database = await import("../../db/index.ts");
  }, 30_000);
  afterAll(async () => {
    await database?.closeDatabase();
    await sql?.end();
  });

  const STEUER = { SKR03: ["1782", "1767"], SKR04: ["3832", "3817"] } as const;

  async function euer(kr: Kontenrahmen, mode: Versteuerung, geld: string) {
    await leeren(sql)`truncate company, journal_entries, external_imports, lexoffice_imports, vat_returns, vat_frequencies, cash_entries cascade`;
    await sql`insert into company (id,name,strasse,plz,ort,email,steuernummer,bundesland,iban,versteuerung,kontenrahmen,rechtsform)
      values (1,'Erfundener Umzug','Musterweg 1','93047','Regensburg','test@example.com','198/113/10010','BY','DE89370400440532013000',${mode},${kr},'einzelunternehmen')`;
    const entries = STEUER[kr].map((konto, i) => ({
      kind: "journal" as const,
      externalId: `steuer-${i}`,
      date: "2026-05-04",
      description: "Erfundene Steuer",
      lines: [
        { account: geld, debit: 1_900 + i, credit: 0 },
        { account: konto, debit: 0, credit: 1_900 + i },
      ],
    }));
    await imports.runExternalImport("karte", { version: 2, source: "kanzlei", kontenrahmen: kr, entries, settlements: [] }, async () => new Uint8Array());
    const jahr = await reports.euerForYear(2026);
    // Beide Buchungen liegen am selben Tag, die Reihenfolge der Hinweise ist nicht festgelegt
    return { ...jahr, importHinweise: [...(jahr.importHinweise ?? [])].sort() };
  }

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s/%s: Kreditkartenabrechnung wie Bank", async (kr, mode) => {
    const bank = await euer(kr, mode, ACCOUNTS[kr].bank);
    const karte = await euer(kr, mode, ACCOUNTS[kr].kreditkartenabrechnung);
    expect(bank.totalEinnahmen).toBeGreaterThan(0);
    expect(karte).toEqual(bank);
  });
});
