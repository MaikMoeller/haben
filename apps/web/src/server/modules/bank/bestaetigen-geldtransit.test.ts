import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Geldtransit sammelweise bestätigen (#2856): Paare zwischen eigenen Konten mit genau einer passenden Gegenbuchung lassen
 * sich in der Liste bestätigen und buchen beide Seiten wie „Beide Seiten als Geldtransit buchen“; ohne eindeutige
 * Gegenbuchung bleibt es beim Einzelbuchen. Nur Testdaten.
 */

const GESCHAEFT_IBAN = "DE12120300001234567890";
const RUECKLAGE_IBAN = "DE02120300000000202051";
const FREMD_IBAN = "DE02100100100006820101";

type Zeile = { datum: string; gegen: string; iban: string; zweck: string; betrag: string };

function dkbCsv(kontoIban: string, rows: Zeile[]) {
  const header = `"Girokonto";"${kontoIban}"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  const body = rows
    .map((r) => {
      const aus = r.betrag.startsWith("-");
      return [
        r.datum,
        r.datum,
        "Gebucht",
        aus ? "Testfirma" : r.gegen,
        aus ? r.gegen : "Testfirma",
        r.zweck,
        aus ? "Ausgang" : "Eingang",
        r.iban,
        r.betrag,
        "",
        "",
        "",
      ]
        .map((c) => `"${c}"`)
        .join(";");
    })
    .join("\n");
  return { bytes: new TextEncoder().encode(`﻿${header}${columns}${body}\n`), filename: "auszug.csv" };
}

const VARIANTEN = [
  ["SKR03", "soll", "1360"],
  ["SKR04", "ist", "1460"],
] as const;

describe.skipIf(!testDatabaseUrl)("Geldtransit sammelweise bestätigen (Postgres)", () => {
  let bank: typeof import("./index.ts");
  let bestaetigen: typeof import("./bestaetigen.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    bestaetigen = await import("./bestaetigen.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: string, versteuerung: string) {
    await leeren(sql)`truncate write_offs, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, rechtsform, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', ${GESCHAEFT_IBAN}, ${versteuerung}, ${kontenrahmen}, 14, 'einzelunternehmen', false)`;
  }

  /** Geschäftskonto und Rücklagenkonto; je Paar ein Ausgang und ein Eingang */
  async function konten(geschaeft: Zeile[], ruecklage: Zeile[]) {
    await bank.importStatement(actor, dkbCsv(GESCHAEFT_IBAN, geschaeft), null);
    const zweites = await bank.importStatement(actor, dkbCsv(RUECKLAGE_IBAN, ruecklage), null);
    await bank.updateAccount(actor, { id: zweites.accountId, name: "Rücklagen", purpose: "ruecklage" });
  }
  const aus = (datum: string, betrag: string): Zeile => ({
    datum,
    gegen: "Rücklagen",
    iban: RUECKLAGE_IBAN,
    zweck: `Rücklage ${betrag}`,
    betrag: `-${betrag}`,
  });
  const ein = (datum: string, betrag: string): Zeile => ({ datum, gegen: "Testfirma", iban: GESCHAEFT_IBAN, zweck: `Rücklage ${betrag}`, betrag });
  const idVon = async (zweck: string, vorzeichen: "-" | "+") =>
    (await sql<{ id: string }[]>`select id from bank_transactions where purpose = ${zweck} and amount ${vorzeichen === "-" ? sql`< 0` : sql`> 0`}`)[0]!.id;

  async function vorschlaege() {
    const kontenListe = await bank.listAccounts();
    const rows = await bank.listTransactions(
      kontenListe.map((k) => k.id),
      "offen",
      "",
    );
    const { mitHinweisen } = await import("./umsatzauswahl.ts");
    return mitHinweisen(rows, await bank.openItems(), await bank.ownAccounts(), kontenListe);
  }
  const vorschlagFuer = async (id: string) => (await vorschlaege()).find((r) => r.id === id);
  const offen = async () => (await sql<{ n: number }[]>`select count(*)::int as n from allocations`)[0]!.n;

  it.each(VARIANTEN)(
    "zwei Paare: alle vier Umsätze bestätigen bucht jedes Paar einmal über das Geldtransitkonto (%s, %s-Versteuerung)",
    async (kontenrahmen, versteuerung, transit) => {
      await firma(kontenrahmen, versteuerung);
      await konten([aus("01.10.26", "600,00"), aus("02.10.26", "250,00")], [ein("02.10.26", "600,00"), ein("03.10.26", "250,00")]);
      const ids = [
        await idVon("Rücklage 600,00", "-"),
        await idVon("Rücklage 600,00", "+"),
        await idVon("Rücklage 250,00", "-"),
        await idVon("Rücklage 250,00", "+"),
      ];
      // Der Text nennt das Konto der Gegenseite: vom Geschäftskonto aus die Rücklagen und umgekehrt
      for (const [i, id] of ids.entries()) {
        const zeile = await vorschlagFuer(id);
        expect(zeile).toMatchObject({ hint: "vorschlag", bestaetigung: { text: i % 2 === 0 ? "Geldtransit mit Rücklagen" : "Geldtransit mit Girokonto" } });
      }
      expect(await vorschlagFuer(ids[0]!)).toMatchObject({ bestaetigung: { transfer: { transactionId: ids[0], counterpartId: ids[1] } } });

      expect(await bestaetigen.bestaetigeVorschlaege(actor, ids)).toBe(4);
      expect(await offen()).toBe(4);
      const [summe] = await sql<{ transit: number; bank: number }[]>`
      select coalesce(sum(case when l.account = ${transit} then l.debit - l.credit end), 0)::int as transit,
             coalesce(sum(case when l.account = '1200' then l.debit - l.credit end), 0)::int as bank
        from journal_lines l join journal_entries e on e.id = l.entry_id where e.source_type = 'allocation'`;
      expect(summe).toEqual({ transit: 0, bank: 0 });
      expect((await sql`select 1 from journal_entries where source_type = 'allocation'`).length).toBe(4);
      expect((await vorschlaege()).filter((r) => r.hint === "vorschlag")).toHaveLength(0);
    },
    30_000,
  );

  it("ein Haken am Paar bucht beide Seiten, zwei Haken buchen es einmal; dasselbe wie der Einzelweg", async () => {
    await firma("SKR03", "soll");
    await konten([aus("01.10.26", "600,00"), aus("02.10.26", "250,00")], [ein("02.10.26", "600,00"), ein("03.10.26", "250,00")]);
    const eins = await idVon("Rücklage 600,00", "-");
    const zwei = await idVon("Rücklage 250,00", "-");
    expect(await bestaetigen.bestaetigeVorschlaege(actor, [eins])).toBe(2);
    await bank.allocateTransfer(actor, { transactionId: zwei, counterpartId: await idVon("Rücklage 250,00", "+") });
    // Beide Wege buchen gleich: je Paar zwei Buchungen, auf dem Geldtransitkonto heben sich alle auf
    const [summe] = await sql<{ transit: number; buchungen: number }[]>`
      select coalesce(sum(l.debit - l.credit), 0)::int as transit, count(distinct e.id)::int as buchungen
        from journal_lines l join journal_entries e on e.id = l.entry_id where e.source_type = 'allocation' and l.account = '1360'`;
    expect(summe).toEqual({ transit: 0, buchungen: 4 });
    expect(await offen()).toBe(4);
  }, 30_000);

  it("zwei passende Gegenbuchungen: kein Vorschlag, Bestätigen lehnt ab, nichts wird gebucht", async () => {
    await firma("SKR03", "soll");
    await konten([aus("01.10.26", "600,00")], [ein("02.10.26", "600,00"), { ...ein("03.10.26", "600,00"), zweck: "Rücklage zweite" }]);
    const ausgang = await idVon("Rücklage 600,00", "-");
    expect(await vorschlagFuer(ausgang)).toMatchObject({ bestaetigung: null });
    await expect(bestaetigen.bestaetigeVorschlaege(actor, [ausgang])).rejects.toThrow(/keinen Vorschlag/);
    expect(await offen()).toBe(0);
  }, 30_000);

  it("eine fremde Zahlung über denselben Betrag macht das Paar mehrdeutig", async () => {
    await firma("SKR03", "soll");
    await konten(
      [aus("01.10.26", "600,00")],
      [ein("02.10.26", "600,00"), { datum: "02.10.26", gegen: "Kunde", iban: FREMD_IBAN, zweck: "Erstattung", betrag: "600,00" }],
    );
    expect(await vorschlagFuer(await idVon("Rücklage 600,00", "-"))).toMatchObject({ bestaetigung: null });
  }, 30_000);

  it("Gegenbuchung nach mehr als fünf Tagen oder schon zugeordnet: kein Vorschlag", async () => {
    await firma("SKR03", "soll");
    await konten([aus("01.10.26", "600,00")], [ein("07.10.26", "600,00")]);
    expect(await vorschlagFuer(await idVon("Rücklage 600,00", "-"))).toMatchObject({ bestaetigung: null });
  }, 30_000);

  it("alles oder nichts: ein Umsatz ohne Vorschlag unter den markierten verhindert die Buchung des Paares", async () => {
    await firma("SKR03", "soll");
    await konten(
      [aus("01.10.26", "600,00"), { datum: "05.10.26", gegen: "Lieferant", iban: FREMD_IBAN, zweck: "Unklar", betrag: "-13,37" }],
      [ein("02.10.26", "600,00")],
    );
    const paar = await idVon("Rücklage 600,00", "-");
    const ohne = await idVon("Unklar", "-");
    await expect(bestaetigen.bestaetigeVorschlaege(actor, [paar, ohne])).rejects.toThrow(/Es wurde nichts gebucht/);
    expect(await offen()).toBe(0);
  }, 30_000);

  it("ist die Gegenbuchung nach der Anzeige schon gebucht, scheitert das Bestätigen mit Meldung und bucht nichts", async () => {
    await firma("SKR03", "soll");
    await konten([aus("01.10.26", "600,00")], [ein("02.10.26", "600,00")]);
    const ausgang = await idVon("Rücklage 600,00", "-");
    await bank.allocateTransfer(actor, { transactionId: ausgang, counterpartId: await idVon("Rücklage 600,00", "+") });
    await expect(bestaetigen.bestaetigeVorschlaege(actor, [ausgang])).rejects.toThrow(/Es wurde nichts gebucht/);
    expect(await offen()).toBe(2);
  }, 30_000);

  it("zweiter Ausgang innerhalb von fünf Tagen zur Gegenbuchung (7 Tage nach erstem Ausgang) macht das Paar auch einzeln mehrdeutig", async () => {
    await firma("SKR03", "soll");
    await konten([aus("01.10.26", "600,00"), { ...aus("08.10.26", "600,00"), zweck: "Rücklage zweiter Ausgang" }], [ein("06.10.26", "600,00")]);
    const ersterAusgang = await idVon("Rücklage 600,00", "-");
    await expect(bestaetigen.bestaetigeVorschlaege(actor, [ersterAusgang])).rejects.toThrow(/keinen Vorschlag/);
    expect(await offen()).toBe(0);
  }, 30_000);
});
