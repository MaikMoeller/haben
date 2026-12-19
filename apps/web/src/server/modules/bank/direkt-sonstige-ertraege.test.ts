import { parseDatevBuchungsstapel } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";
import { dkbCsv } from "./test-kontoauszug.ts";

/*
 * Direkt buchen auf sonstige betriebliche Erträge mit Postgres (#2347): Journal, Voranmeldung, EÜR, Gesamtumsatz, DATEV,
 * Aufheben und Aufteilen, SKR03 und SKR04, Ist und Soll. Alle Daten sind erfunden.
 */

/** Heute als TT.MM.JJ: Den Kleinunternehmer-Stand liest Haben aus dem Änderungsprotokoll nach Tag */
const heute = today();
const heuteDkb = `${heute.slice(8, 10)}.${heute.slice(5, 7)}.${heute.slice(2, 4)}`;

describe.skipIf(!testDatabaseUrl)("Direkt buchen: sonstige betriebliche Erträge (Postgres)", () => {
  let bank: typeof import("./index.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let abgleich: typeof import("../auswertungen/abgleich.ts");
  let datev: typeof import("../auswertungen/datev-export.ts");
  let figures: typeof import("../umsatzsteuer/vat-figures.ts");
  let gesamt: typeof import("../auswertungen/gesamtumsatz.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    reports = await import("../auswertungen/reports.ts");
    abgleich = await import("../auswertungen/abgleich.ts");
    datev = await import("../auswertungen/datev-export.ts");
    figures = await import("../umsatzsteuer/vat-figures.ts");
    gesamt = await import("../auswertungen/gesamtumsatz.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll", kleinunternehmer = false) {
    await leeren(sql)`truncate allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   kleinunternehmer, datev_berater_nr, datev_mandant_nr)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              ${kontenrahmen}, ${versteuerung}, 'einzelunternehmen', ${kleinunternehmer}, '29098', '55003')`;
  }

  const umsatz = async (amount: number) => (await sql<{ id: string }[]>`select id from bank_transactions where amount = ${amount}`)[0]!.id;

  async function salden() {
    const rows = await sql<{ account: string; saldo: number }[]>`
      select l.account, sum(l.debit - l.credit)::int as saldo from journal_lines l join journal_entries e on e.id = l.entry_id
       where e.source_type = 'allocation' group by l.account having sum(l.debit - l.credit) <> 0 order by l.account`;
    return Object.fromEntries(rows.map((r) => [r.account, r.saldo]));
  }

  const stapel = async () =>
    parseDatevBuchungsstapel((await datev.datevExport(2026)).bytes).bookings.map((b) => `${b.side} ${b.account}/${b.contraAccount}/${b.buKey}/${b.amount}`);

  const einnahme = async () => (await reports.euerForYear(2026)).einnahmen.find((l) => l.key === "einnahmenSteuerpflichtig")?.amount ?? 0;

  it.each([
    ["SKR03", "ist", 1900, "3", { bank: "1200", ertrag: "8603", ust: "1776" }],
    ["SKR03", "soll", 700, "2", { bank: "1200", ertrag: "8603", ust: "1771" }],
    ["SKR04", "ist", 700, "2", { bank: "1800", ertrag: "4830", ust: "3801" }],
    ["SKR04", "soll", 1900, "3", { bank: "1800", ertrag: "4830", ust: "3806" }],
  ] as const)("%s, %s, %i: buchen, auswerten, exportieren und aufheben", async (kr, versteuerung, rate, bu, konten) => {
    await firma(kr, versteuerung);
    const brutto = rate === 1900 ? 119_00 : 107_00;
    const steuer = brutto - 100_00;
    await bank.importStatement(actor, dkbCsv([["15.10.26", "Erika Beispiel", "Schulung", `${brutto / 100},00`]]), null);
    const transactionId = await umsatz(brutto);
    await bank.allocate(actor, { kind: "kategorie", transactionId, amount: brutto, kategorie: { kategorie: "sonstigeErtraege", steuersatz: rate } });

    expect(await salden()).toEqual({ [konten.bank]: brutto, [konten.ertrag]: -100_00, [konten.ust]: -steuer });
    const oktober = await figures.computeVatFigures({ year: 2026, month: 10 });
    expect(rate === 1900 ? [oktober.kz81, oktober.tax81] : [oktober.kz86, oktober.tax86]).toEqual([100_00, steuer]);
    expect(await einnahme()).toBe(100_00);
    expect(abgleich.abweichungen((await abgleich.vatAbgleich({ year: 2026, month: 10 })).zeilen)).toEqual([]);
    expect(abgleich.abweichungen((await abgleich.euerAbgleich(2026)).zeilen)).toEqual([]);
    expect((await gesamt.gesamtumsatzForYear(2026)).included).toBe(100_00);
    expect(await stapel()).toEqual([`S ${konten.bank}/${konten.ertrag}/${bu}/${brutto}`]);

    const [allocation] = await sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId}`;
    await bank.reverseAllocation(actor, allocation!.id, "2026-10-20");
    expect(await salden()).toEqual({});
    expect(await einnahme()).toBe(0);
    expect((await stapel()).sort()).toEqual([`H ${konten.bank}/${konten.ertrag}/${bu}/${brutto}`, `S ${konten.bank}/${konten.ertrag}/${bu}/${brutto}`].sort());
  });

  it("SKR04: als Teil einer Aufteilung, die Gebühr bleibt ohne Schlüssel", async () => {
    await firma("SKR04", "ist");
    await bank.importStatement(actor, dkbCsv([["15.10.26", "Erika Beispiel", "Schulung abzüglich Gebühr", "118,00"]]), null);
    await bank.allocateSplit(actor, {
      transactionId: await umsatz(118_00),
      parts: [
        { kind: "kategorie", amount: 119_00, kategorie: { kategorie: "sonstigeErtraege", steuersatz: 1900 } },
        { kind: "gebuehren", amount: -100 },
      ],
    });
    expect(await einnahme()).toBe(100_00);
    expect(await stapel()).toContain("S 1800/4830/3/11900");
  });

  it("lehnt Kleinunternehmer ab", async () => {
    await firma("SKR03", "ist", true);
    await bank.importStatement(actor, dkbCsv([[heuteDkb, "Erika Beispiel", "Schulung", "119,00"]]), null);
    await expect(
      bank.allocate(actor, {
        kind: "kategorie",
        transactionId: await umsatz(119_00),
        amount: 119_00,
        kategorie: { kategorie: "sonstigeErtraege", steuersatz: 1900 },
      }),
    ).rejects.toThrow("Kleinunternehmer");
  });
});
