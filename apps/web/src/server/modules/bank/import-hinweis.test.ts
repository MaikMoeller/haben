import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BankCsvMapping } from "@haben/import";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { futureDateHint } from "./import-hinweis.ts";

describe("Hinweis bei Umsätzen nach heute (#2481)", () => {
  it("nennt die Zahl der vorgemerkten Umsätze mit Datum nach heute", () => {
    expect(futureDateHint([{ bookingDate: "2026-12-09" }, { bookingDate: "2026-12-03" }, { bookingDate: "2026-12-10" }], "2026-12-03")).toBe(
      "2 Umsätze mit einem Datum nach heute (vorgemerkt).",
    );
  });

  it("schreibt den Singular bei einem Umsatz", () => {
    expect(futureDateHint([{ bookingDate: "2026-12-09" }, { bookingDate: "2026-12-03" }], "2026-12-03")).toBe(
      "1 Umsatz mit einem Datum nach heute (vorgemerkt).",
    );
  });

  it("schweigt, wenn kein Umsatz nach heute datiert ist", () => {
    expect(futureDateHint([{ bookingDate: "2026-12-03" }, { bookingDate: "2026-12-02" }], "2026-12-03")).toBeNull();
  });
});

const IBAN = "DE89370400440532013000";
const HINWEIS = "1 Umsatz mit einem Datum nach heute (vorgemerkt).";

function dkbCsv(bookingDate: string): Uint8Array {
  const header = `"Girokonto";"${IBAN}"\n""\n"Kontostand vom ${bookingDate}:";"10,00 €"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  const row = `"${bookingDate}";"${bookingDate}";"Gebucht";"Test Kunde";"Haben";"Testzweck";"Eingang";"";"10,00";"";"";""\n`;
  return new TextEncoder().encode(`${header}${columns}${row}`);
}

describe.skipIf(!testDatabaseUrl)("Hinweis beim Dateiimport im Ergebnis und im Protokoll (Postgres, #2481)", () => {
  let bank: typeof import("./index.ts");
  let zuordnung: typeof import("./csv-zuordnung.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    zuordnung = await import("./csv-zuordnung.ts");
  }, 30_000);

  beforeEach(async () => {
    await leeren(sql)`truncate allocations, bank_transactions, bank_imports, bank_accounts cascade`;
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-17T12:00:00Z") });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("übernimmt den Hinweis beim bekannten Dateiformat in warnings und bank_imports", async () => {
    const konto = await bank.createAccount(actor, { name: "Girokonto", iban: IBAN });
    const result = await bank.importStatement(actor, { bytes: dkbCsv("2026-12-20"), filename: "dkb.csv" }, konto.id);
    expect(result.warnings).toContain(HINWEIS);
    const [protokoll] = await sql`select warnings from bank_imports where bank_account_id = ${konto.id}`;
    expect(protokoll!.warnings).toContain(HINWEIS);
  });

  it("übernimmt den Hinweis auch bei eigener Spaltenzuordnung (importMapped)", async () => {
    const konto = await bank.createAccount(actor, { name: "Girokonto", iban: IBAN });
    const bytes = new TextEncoder().encode("TagX;TextX;BetragX\n2026-12-20;Testzeile;-10,00\n");
    const mapping: BankCsvMapping = {
      header: ["TagX", "TextX", "BetragX"],
      columns: { bookingDate: 0, purpose: 1, amount: 2 },
      amountFormat: "de",
    };
    const result = await zuordnung.importCsvZuordnung(actor, { bytes, filename: "eigene.csv" }, { accountId: konto.id, headerRow: 0, mapping });
    expect(result.warnings).toContain(HINWEIS);
    const [protokoll] = await sql`select warnings from bank_imports where bank_account_id = ${konto.id}`;
    expect(protokoll!.warnings).toContain(HINWEIS);
  });
});
