import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Archivierte DATEV-Stapel im Wirtschaftsjahr (Refs #2880): GmbH mit Beginn Oktober aus einer früheren Buchhaltung. Jeder
 * Stapel umfasst ein Wirtschaftsjahr (Kopf Feld 13 WJ-Beginn); Abschluss, Liste, letztes Stapeljahr, Stichtag der
 * Übernahme und Eröffnung in Haben richten sich danach. Alle Daten sind erfunden.
 */

const COLUMNS = `Umsatz (ohne Soll/Haben-Kz);Soll/Haben-Kennzeichen;WKZ Umsatz;Kurs;Basis-Umsatz;WKZ Basis-Umsatz;Konto;Gegenkonto (ohne BU-Schlüssel);BU-Schlüssel;Belegdatum;Belegfeld 1;Belegfeld 2;Skonto;Buchungstext`;

/**
 * Stapel des Wirtschaftsjahres `jahr` (01.10. des Vorjahres bis 30.09.) oder des Zeitraums `[von, bis]` (JJJJMMTT, von
 * steht in Feld 13); Zeilen als [Betrag in Cent, S/H, Konto, Gegenkonto, TTMM]
 */
function stack(
  jahr: number,
  kontenrahmen: "SKR03" | "SKR04",
  rows: [number, "S" | "H", string, string, string][],
  [von, bis] = [`${jahr - 1}1001`, `${jahr}0930`],
) {
  const skr = kontenrahmen === "SKR03" ? "03" : "04";
  const header = `"EXTF";700;21;"Buchungsstapel";13;${jahr}1102120000000;;"LO";"";"";1001;12345;${von};4;${von};${bis};"Export";"";1;0;0;"EUR";;"";;;"${skr}";;;"";""`;
  const lines = rows.map(([cents, side, account, contra, ttmm]) => {
    const amount = `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, "0")}`;
    return `${amount};"${side}";"EUR";;;;${account};${contra};"";${ttmm};"";"";;"Test"`;
  });
  return new TextEncoder().encode([header, COLUMNS, ...lines].join("\r\n"));
}

const K = {
  SKR03: { bank: "1200", kapital: "0800", erloes: "8400", aufwand: "4930" },
  SKR04: { bank: "1800", kapital: "2900", erloes: "4400", aufwand: "6815" },
} as const;

describe.skipIf(!testDatabaseUrl)("DATEV-Archiv im Wirtschaftsjahr (Postgres)", () => {
  let sql: postgres.Sql;
  let archive: typeof import("./archive.ts");
  let abschluss: typeof import("./datev-abschluss.ts");
  let eroeffnung: typeof import("./datev-eroeffnung.ts");
  let stichtag: typeof import("../auswertungen/altbestand-stichtag.ts");
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    archive = await import("./archive.ts");
    abschluss = await import("./datev-abschluss.ts");
    eroeffnung = await import("./datev-eroeffnung.ts");
    stichtag = await import("../auswertungen/altbestand-stichtag.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function setup(kontenrahmen: "SKR03" | "SKR04", beginn = 10) {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`delete from datev_bookings`;
      await tx`delete from archive_files`;
      await tx`delete from corporate_tax_inputs`;
    });
    await leeren(sql)`truncate journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   wirtschaftsjahr_beginn)
      values (1, 'Nordlicht GmbH', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              ${kontenrahmen}, 'soll', 'gmbh', ${beginn})`;
  }

  const upload = (jahr: number, bytes: Uint8Array) =>
    archive.addArchiveFile(actor, { bytes, filename: `EXTF_Buchungsstapel_${jahr}.csv`, kind: "datev", year: null });

  it.each(["SKR03", "SKR04"] as const)("%s: Abschluss, Liste und Eröffnung je Wirtschaftsjahr", async (kontenrahmen) => {
    await setup(kontenrahmen);
    const k = K[kontenrahmen];
    // Wirtschaftsjahr 2025: 01.10.2024 bis 30.09.2025, Wirtschaftsjahr 2026: 01.10.2025 bis 30.09.2026
    await upload(
      2025,
      stack(2025, kontenrahmen, [
        [2_500_000, "S", k.bank, k.kapital, "0110"],
        [50_000, "S", k.bank, k.erloes, "1512"],
        [10_000, "S", k.aufwand, k.bank, "3009"],
      ]),
    );
    await upload(2026, stack(2026, kontenrahmen, [[30_000, "S", k.bank, k.erloes, "1510"]]));
    // Die Stapel stehen im Archiv unter dem Jahr, in dem ihr Wirtschaftsjahr endet
    expect((await sql`select year from archive_files where kind = 'datev' order by year`).map((r) => r.year)).toEqual([2025, 2026]);

    const liste = await archive.datevBookingsForPeriod({ year: 2025, account: "", unmatched: false, limit: 50 });
    expect(liste.rows.map((r) => r.date).sort()).toEqual(["2024-10-01", "2024-12-15", "2025-09-30"]);
    expect((await archive.datevBookingsForPeriod({ year: 2026, month: 10, account: "", unmatched: false, limit: 50 })).rows.map((r) => r.date)).toEqual([
      "2025-10-15",
    ]);

    // MCP: ein Monat liegt im Wirtschaftsjahr, das ihn enthält; Oktober 2025 gehört zu 2026
    const { MCP_TOOLS, todayContext } = await import("../mcp/tools.ts");
    const run = (name: string, args: Record<string, unknown>) => MCP_TOOLS.find((t) => t.name === name)!.run(args as never, todayContext());
    const buchungen = (await run("lexoffice_buchungen", { zeitraum: "2025-10", konto: "", ohneBeleg: false, limit: 50, offset: 0 })) as {
      buchungen: { datum: string }[];
    };
    expect(buchungen.buchungen.map((b) => b.datum)).toEqual(["2025-10-15"]);
    const konten = (await run("lexoffice_konten", { zeitraum: "2025-10" })) as { konten: { konto: string }[] };
    expect(konten.konten.map((x) => x.konto).sort()).toEqual([k.bank, k.erloes].sort());

    const erstes = await abschluss.datevAbschluss(2025);
    expect(erstes).toMatchObject({ vortrag: "keiner" });
    // Erlöse auf dem Automatikkonto mit 19 %: 50.000 brutto sind 42.017 netto
    expect(erstes!.report.jahresergebnis).toBe(42_017 - 10_000);
    expect(erstes!.issues.map((i) => i.text)).toContainEqual(expect.stringContaining("Die Bestände zum 01.10.2024 fehlen"));
    const zweites = await abschluss.datevAbschluss(2026);
    expect(zweites).toMatchObject({ vortrag: "vorjahre" });
    expect(zweites!.report.jahresergebnis).toBe(25_210);
    expect(zweites!.salden.find((s) => s.account === k.bank)?.saldo).toBe(2_500_000 + 50_000 - 10_000 + 30_000);

    // Die Eröffnung in Haben steht am 01.10.2026, der Stichtag der Übernahme ist der 30.09.2026
    const { db } = await import("../../db/index.ts");
    expect(await stichtag.lastStapelYear(db)).toBe(2026);
    const cutoff = await stichtag.legacyTakeoverCutoff();
    expect(cutoff).toMatchObject({ date: "2026-09-30", bookingDate: "2026-10-01" });
    expect(cutoff.fixed).toContain("steht am 01.10.2026");
    expect(await eroeffnung.datevEroeffnung("2026-11-02")).toMatchObject({ schlussjahr: 2026, year: 2027, date: "2026-10-01" });
  });

  it("Rumpfwirtschaftsjahr: der Stapel steht unter dem Jahr der Firma, nicht unter einem Beginnmonat aus seinem Kopf", async () => {
    const yearOf = async (name: string) => (await sql`select year from archive_files where filename = ${name}`)[0]?.year;
    const k = K.SKR03;
    // Kalenderjahr, Gründung im Juli 2024: Feld 13 = 01.07.2024, das Jahr ist 2024
    await setup("SKR03", 1);
    await archive.addArchiveFile(actor, {
      bytes: stack(2024, "SKR03", [[100_000, "S", k.bank, k.kapital, "1507"]], ["20240701", "20241231"]),
      filename: "EXTF_Rumpf_2024.csv",
      kind: "datev",
      year: null,
    });
    expect(await yearOf("EXTF_Rumpf_2024.csv")).toBe(2024);
    // Wirtschaftsjahr ab Oktober, Gründung im März 2024: das erste Wirtschaftsjahr endet am 30.09.2024
    await setup("SKR03", 10);
    await archive.addArchiveFile(actor, {
      bytes: stack(2024, "SKR03", [[100_000, "S", k.bank, k.kapital, "1503"]], ["20240315", "20240930"]),
      filename: "EXTF_Rumpf_2024.csv",
      kind: "datev",
      year: null,
    });
    expect(await yearOf("EXTF_Rumpf_2024.csv")).toBe(2024);
  });
});
