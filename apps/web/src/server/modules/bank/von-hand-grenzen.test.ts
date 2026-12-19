import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Umsätze von Hand (#1867): Grenzen des Eintrags und des Stornos, Zuschnitt einer Datei nach den Einträgen
 */

const GIRO = "DE45 1203 0000 1234 5678 90";

/** DKB-CSV mit Zeitraum und Kontostand im Kopf; daraus leitet Haben Anfangs- und Endsaldo ab */
function dkbCsvMitSaldo(zeitraum: string, kontostand: { tag: string; betrag: string }, rows: [date: string, name: string, amount: string][]) {
  const header = `"Girokonto";"${GIRO}"\n"Zeitraum:";"${zeitraum}"\n"Kontostand vom ${kontostand.tag}:";"${kontostand.betrag} €"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  const body = rows
    .map(([date, name, amount]) =>
      [date, date, "Gebucht", amount.startsWith("-") ? "Nordlicht" : name, amount.startsWith("-") ? name : "Nordlicht", "Zahlung", "", "", amount, "", "", ""]
        .map((c) => `"${c}"`)
        .join(";"),
    )
    .join("\n");
  return { bytes: new TextEncoder().encode(`﻿${header}${columns}${body}\n`), filename: "auszug-maerz.csv" };
}

describe.skipIf(!testDatabaseUrl)("Umsätze von Hand, Grenzen (Postgres, #1867)", () => {
  let bank: typeof import("./index.ts");
  let privat: typeof import("./privat.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let kontoId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    privat = await import("./privat.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate bank_manual_entries, bank_neutralizations, bank_private_marks, allocations, import_sources, bank_transactions,
      bank_imports, bank_accounts, journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR03', 'ist')`;
    kontoId = (await bank.createAccount(actor, { name: "Geschäftskonto", iban: GIRO })).id;
  });

  const eintrag = (angaben: Partial<import("./von-hand.ts").UmsatzEintragenInput> = {}) => ({
    id: crypto.randomUUID(),
    bankAccountId: kontoId,
    bookingDate: "2026-03-20",
    amount: -119_00,
    counterpartyName: "Werkzeugkiste GmbH",
    purpose: "Rechnung 2026-17",
    reference: "Auszug 3/2026, Blatt 1, Position 4",
    ...angaben,
  });

  it("nimmt den Anfangssaldo einer Datei nicht mit, wenn Haben ihren Anfang bis zum letzten Tag von Hand abschneidet", async () => {
    await bank.umsatzEintragen(actor, eintrag());
    // Kontostand 31.03. 5.000,00 €; Umsätze −119,00 + 2.380,00 − 9,90 ⇒ Anfangssaldo der Datei am 01.03. 2.748,90 €
    const ergebnis = await bank.importStatement(
      actor,
      dkbCsvMitSaldo("01.03.2026 - 31.03.2026", { tag: "31.03.2026", betrag: "5.000,00" }, [
        ["01.03.26", "Werkzeugkiste GmbH", "-119,00"],
        ["20.03.26", "Kundin Meyer", "2380,00"],
        ["25.03.26", "Sparkasse", "-9,90"],
      ]),
      kontoId,
    );
    expect(ergebnis).toMatchObject({ added: 1 });
    const [datei] = await sql`select period_from::text, period_to::text, opening_balance, closing_balance from bank_imports where format <> 'hand'`;
    // Der Saldo vom 01.03. gilt nicht am 21.03.; der Endsaldo bleibt
    expect(datei).toEqual({ period_from: "2026-03-21", period_to: "2026-03-31", opening_balance: null, closing_balance: 5_000_00 });
  });

  it("lehnt einen Eintrag im Zeitraum eines importierten Auszugs ab, auch nach dessen letztem Umsatz", async () => {
    // Der Auszug sagt: Bis 31.03. gab es nur diesen einen Umsatz. Ein Eintrag am 20.03. widerspräche ihm (Endsaldo, Quelle).
    await bank.importStatement(
      actor,
      dkbCsvMitSaldo("01.03.2026 - 31.03.2026", { tag: "31.03.2026", betrag: "5.000,00" }, [["10.03.26", "Kundin Meyer", "2380,00"]]),
      kontoId,
    );
    await expect(bank.umsatzEintragen(actor, eintrag({ bookingDate: "2026-03-20" }))).rejects.toThrow(/bis 31\.03\.2026 importiert/);
    await expect(bank.umsatzEintragen(actor, eintrag({ bookingDate: "2026-04-01" }))).resolves.toBeDefined();
  });

  it("nimmt auf einem stillgelegten Konto Einträge bis zum letzten Tag an, danach nicht (#2899)", async () => {
    await bank.closeAccount(actor, { id: kontoId, closedOn: "2026-03-20" });
    await expect(bank.umsatzEintragen(actor, eintrag({ bookingDate: "2026-03-21" }))).rejects.toThrow(/seit dem 20\.03\.2026 stillgelegt/);
    await expect(bank.umsatzEintragen(actor, eintrag({ bookingDate: "2026-03-20" }))).resolves.toBeDefined();
  });

  it("lehnt einen Eintrag auf einem ausgeschlossenen Konto ab", async () => {
    await bank.excludeAccount(actor, kontoId);
    await expect(bank.umsatzEintragen(actor, eintrag())).rejects.toThrow(/ausgeschlossen/);
    expect(await sql`select id from bank_transactions`).toHaveLength(0);
  });

  it("lehnt das Storno auf einem ausgeschlossenen Konto mit einer Meldung für die Person ab", async () => {
    const { transactionId } = await bank.umsatzEintragen(actor, eintrag());
    // Ein Umsatz von Hand ohne Zuordnung hindert das Ausschließen nicht
    await bank.excludeAccount(actor, kontoId);
    await expect(bank.umsatzStornieren(actor, transactionId)).rejects.toThrow(/ausgeschlossen/);
    expect(await sql`select id from bank_manual_entries where reverses_id is not null`).toHaveLength(0);
  });

  it("storniert einen als privat gekennzeichneten Umsatz erst nach dem Aufheben der Kennzeichnung", async () => {
    await bank.updateAccount(actor, { id: kontoId, name: "Privatkonto", purpose: "privat" });
    const { transactionId } = await bank.umsatzEintragen(actor, eintrag({ amount: -1_032_00, counterpartyName: "Finanzamt Bremen" }));
    await privat.markierePrivat(actor, transactionId, "Einkommensteuer 2025, privat");
    await expect(bank.umsatzStornieren(actor, transactionId)).rejects.toThrow(/als privat gekennzeichnet/);
    expect(await sql`select id from bank_manual_entries where reverses_id is not null`).toHaveLength(0);
  });
});
