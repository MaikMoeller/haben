import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Jahresabschluss, Eröffnung und Jahresauswahl im Wirtschaftsjahr (Refs #2880): GmbH mit Beginn Oktober, das Jahr 2026
 * läuft vom 01.10.2025 bis 30.09.2026. Den Beginnmonat setzt der Test in den Firmendaten, die Oberfläche dafür kommt mit
 * #2881.
 */
describe.skipIf(!testDatabaseUrl)("Jahresabschluss im Wirtschaftsjahr (Postgres)", () => {
  let sql: postgres.Sql;
  let ledger: typeof import("../buchhaltung/ledger.ts");
  let manual: typeof import("../buchhaltung/manual.ts");
  let abschluss: typeof import("./abschluss.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  const actor = "test-user";
  const OKTOBER = { beginnMonat: 10 };

  beforeAll(async () => {
    sql = await setupTestDb();
    ledger = await import("../buchhaltung/ledger.ts");
    manual = await import("../buchhaltung/manual.ts");
    abschluss = await import("./abschluss.ts");
    reports = await import("../auswertungen/reports.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function setup(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate journal_lines, journal_entries, document_amounts, documents, asset_depreciations, assets, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   wirtschaftsjahr_beginn)
      values (1, 'Nordlicht', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              ${kontenrahmen}, ${versteuerung}, 'gmbh', 10)`;
  }

  const KONTEN = {
    SKR03: { bank: "1200", kapital: "0800", aufwand: "4900", gesellschafter: "0730", verlust: "0868" },
    SKR04: { bank: "1800", kapital: "2900", aufwand: "6300", gesellschafter: "3510", verlust: "2978" },
  } as const;

  const zeilen = (lines: [string, number, number][]) => lines.map(([account, debit, credit]) => ({ account, debit, credit }));

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: Eröffnung am 01.10., Abschluss nach dem 30.09., Vortrag ins nächste Wirtschaftsjahr",
    async (kontenrahmen, versteuerung) => {
      await setup(kontenrahmen, versteuerung);
      const k = KONTEN[kontenrahmen];
      const eroeffnung = (date: string) =>
        manual.createManualEntry(
          actor,
          {
            kind: "eroeffnung",
            date,
            description: "Eröffnungsbilanz",
            lines: zeilen([
              [k.bank, 2_500_000, 0],
              [k.kapital, 0, 2_500_000],
            ]),
          },
          "2026-10-05",
        );
      // Die Eröffnung steht am ersten Tag des Wirtschaftsjahres, nicht am 1. Januar
      await expect(eroeffnung("2026-01-01")).rejects.toThrow("Eine Eröffnungsbuchung steht am 1. Oktober");
      await eroeffnung("2025-10-01");
      await manual.createManualEntry(
        actor,
        {
          kind: "umbuchung",
          date: "2026-09-30",
          description: "Aufwand",
          lines: zeilen([
            [k.aufwand, 40_000, 0],
            [k.gesellschafter, 0, 40_000],
          ]),
        },
        "2026-10-05",
      );

      // Bis zum 30.09.2026 läuft das Jahr noch, ab dem 01.10. lässt es sich abschließen
      const laufend = await abschluss.jahresabschluss(2026, "2026-09-30");
      expect(laufend.bilanzierend && laufend.issues.map((i) => i.text)).toContain("Das Jahr 2026 ist noch nicht vorbei.");
      await expect(abschluss.closeYear(actor, 2026, "2026-09-30")).rejects.toThrow("noch nicht vorbei");
      const vorbei = await abschluss.jahresabschluss(2026, "2026-10-01");
      expect(vorbei.bilanzierend && vorbei.issues.map((i) => i.text)).not.toContain("Das Jahr 2026 ist noch nicht vorbei.");
      await abschluss.closeYear(actor, 2026, "2026-10-01");
      expect((await abschluss.jahresabschluss(2026, "2026-10-01")).status).toMatchObject({ entries: 2, intact: true });

      // Gesperrt bis 30.09.2026, der 01.10.2026 gehört zum offenen Jahr 2027
      const buchen = (date: string) =>
        manual.createManualEntry(
          actor,
          {
            kind: "umbuchung",
            date,
            description: "Aufwand",
            lines: zeilen([
              [k.aufwand, 1_000, 0],
              [k.gesellschafter, 0, 1_000],
            ]),
          },
          "2026-10-05",
        );
      await expect(buchen("2026-09-30")).rejects.toThrow("Das Jahr 2026 ist abgeschlossen");
      await buchen("2026-10-01");

      const naechstes = await ledger.saldenliste(ledger.ledgerRange(OKTOBER, 2027));
      expect(naechstes.find((r) => r.account === k.bank)).toMatchObject({ eroeffnung: 2_500_000, saldo: 2_500_000 });
      expect(naechstes.find((r) => r.account === k.gesellschafter)).toMatchObject({ eroeffnung: -40_000, saldo: -41_000 });
      expect(naechstes.find((r) => r.account === k.verlust)).toMatchObject({ eroeffnung: 40_000 });
      expect(await reports.reportYears()).toEqual([2026, 2027]);
    },
    30_000,
  );

  it("Hinterlegung und Vermerke: Stichtag 30.09., Frist ein Jahr danach", async () => {
    await setup("SKR04", "ist");
    const { hinterlegungStand } = await import("../jahreserklaerung/hinterlegung.ts");
    const { abschlussVermerkProblem } = await import("../jahreserklaerung/abschluss-vermerke.ts");
    expect(await hinterlegungStand(2026, "2026-09-30")).toBeNull();
    expect(await hinterlegungStand(2026, "2026-10-01")).toMatchObject({ frist: "2027-09-30", fristAbgelaufen: false });
    expect(abschlussVermerkProblem(2026, "2026-09-30", "2026-09-30", "2026-11-01")).toBe("Der Tag liegt vor dem Ende des Geschäftsjahres 2026.");
    expect(abschlussVermerkProblem(2026, "2026-09-30", "2026-10-01", "2026-11-01")).toBeNull();
    expect((await abschluss.jahresabschluss(2026, "2026-10-01")).bilanzierend && (await abschluss.jahresabschluss(2026, "2026-10-01"))).toMatchObject({
      stichtag: "2026-09-30",
    });
  }, 30_000);
});
