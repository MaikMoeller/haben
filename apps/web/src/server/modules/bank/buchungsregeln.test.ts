import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { listAccounts, ownAccounts } from "./accounts.ts";
import { allocate } from "./allocation.ts";
import { bestaetigeVorschlaege } from "./bestaetigen.ts";
import {
  buchungsregelVorschlag,
  buchungsregelnUebersicht,
  dupliziereBuchungsregel,
  ladeBuchungsregeln,
  loescheBuchungsregel,
  setzeBuchungsregelAktiv,
  sortiereBuchungsregeln,
  speichereBuchungsregel,
} from "./buchungsregeln.ts";
import { openItems } from "./offene-posten.ts";
import { transactionDetail } from "./transaction-detail.ts";
import { listTransactions } from "./transaction-list.ts";
import { mitHinweisen } from "./umsatzauswahl.ts";

/*
 * Eigene Buchungsregeln für Zahlungen (#4497): anlegen, ändern, sortieren und im Vorschlag der Umsatzliste anwenden.
 * Die Regel schlägt nur vor; die Buchung entsteht erst beim Bestätigen.
 */

const KONTO_A = "11111111-1111-4111-8111-111111111111";
const KONTO_B = "22222222-2222-4222-8222-222222222222";
const IMPORT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const IMPORT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const regel = {
  aktiv: true,
  alleBedingungen: true,
  alleKonten: true,
  kontoIds: [],
  bedingungen: [{ feld: "verwendungszweck" as const, operator: "enthaelt" as const, text: "WAREHOUSE_DAMAGE" }],
  kategorie: "nichtSteuerbar",
  steuersatz: 0 as const,
};

const umsatz = {
  bookingDate: "2026-12-12",
  amount: 1250,
  counterpartyName: "Amazon EU",
  purpose: "Erstattung · FBA Inventory Reimbursement · WAREHOUSE_DAMAGE",
};

describe.skipIf(!testDatabaseUrl)("Buchungsregeln (Postgres)", () => {
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate bank_booking_rule_accounts, bank_booking_rules, allocations, bank_transactions, bank_imports, bank_accounts,
      journal_lines, journal_entries, year_closings, own_accounts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   kleinunternehmer, datev_berater_nr, datev_mandant_nr)
      values (1, 'Testfirma', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              'SKR03', 'soll', 'gmbh', false, '29098', '55003')`;
    await sql`insert into bank_accounts (id, name, purpose, iban) values
      (${KONTO_A}, 'Amazon.de', 'geschaeft', 'DE02120300000000202051'),
      (${KONTO_B}, 'Girokonto', 'geschaeft', 'DE89370400440532013000')`;
    await sql`insert into bank_imports (id, bank_account_id, filename, sha256, format, added, skipped) values
      (${IMPORT_A}, ${KONTO_A}, 'amazon.csv', 'a1', 'csv', 1, 0),
      (${IMPORT_B}, ${KONTO_B}, 'giro.csv', 'b1', 'csv', 1, 0)`;
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash) values
      (${KONTO_A}, ${IMPORT_A}, '2026-12-12', 1250, 'Amazon EU', 'Erstattung · FBA Inventory Reimbursement · WAREHOUSE_DAMAGE', 'a1'),
      (${KONTO_B}, ${IMPORT_B}, '2026-12-12', 1250, 'Amazon EU', 'Erstattung · FBA Inventory Reimbursement · WAREHOUSE_DAMAGE', 'b1')`;
  });

  it("legt eine Regel an und zeigt sie mit Bedingung und Ziel", async () => {
    const id = await speichereBuchungsregel(actor, regel);
    const uebersicht = await buchungsregelnUebersicht();
    expect(uebersicht.regeln).toHaveLength(1);
    expect(uebersicht.regeln[0]).toMatchObject({
      id,
      aktiv: true,
      alleKonten: true,
      beschreibung: "Verwendungszweck enthält „WAREHOUSE_DAMAGE“",
      zielText: expect.stringContaining("Nicht steuerbare Einnahme"),
    });
    expect(uebersicht.konten.map((konto) => konto.id)).toEqual([KONTO_A, KONTO_B]);
  });

  it("schlägt bei passendem Umsatz die Kategorie vor, mit der Regel als Herkunft", async () => {
    const id = await speichereBuchungsregel(actor, regel);
    const vorschlag = buchungsregelVorschlag(umsatz, KONTO_A, await ladeBuchungsregeln(), false, false);
    expect(vorschlag).toMatchObject({
      kind: "kategorie",
      kategorie: { kategorie: "nichtSteuerbar", steuersatz: 0 },
      regel: { id, beschreibung: "Verwendungszweck enthält „WAREHOUSE_DAMAGE“" },
    });
  });

  it("gilt nur für die gewählten Konten", async () => {
    const id = await speichereBuchungsregel(actor, regel);
    await speichereBuchungsregel(actor, { ...regel, id, alleKonten: false, kontoIds: [KONTO_B] });
    const regeln = await ladeBuchungsregeln();
    expect(buchungsregelVorschlag(umsatz, KONTO_A, regeln, false, false)).toBeNull();
    expect(buchungsregelVorschlag(umsatz, KONTO_B, regeln, false, false)).toMatchObject({ kind: "kategorie" });
  });

  it("deaktiviert eine Regel, ohne sie zu löschen", async () => {
    const id = await speichereBuchungsregel(actor, regel);
    await setzeBuchungsregelAktiv(actor, id, false);
    expect(await ladeBuchungsregeln()).toEqual([]);
    expect((await buchungsregelnUebersicht()).regeln[0]).toMatchObject({ id, aktiv: false });
  });

  it("sortiert die Regeln und nimmt die erste passende", async () => {
    const erste = await speichereBuchungsregel(actor, regel);
    const zweite = await speichereBuchungsregel(actor, { ...regel, bedingungen: [{ feld: "gegenpartei", operator: "ist", text: "Amazon EU" }] });
    await sortiereBuchungsregeln(actor, [zweite, erste]);
    expect((await buchungsregelnUebersicht()).regeln.map((eintrag) => [eintrag.id, eintrag.position])).toEqual([
      [zweite, 0],
      [erste, 1],
    ]);
    expect(buchungsregelVorschlag(umsatz, KONTO_A, await ladeBuchungsregeln(), false, false)?.regel?.id).toBe(zweite);
  });

  it("wirkt in der Umsatzliste auf schon importierte offene Umsätze", async () => {
    await speichereBuchungsregel(actor, regel);
    const konten = await listAccounts();
    const rows = await listTransactions([KONTO_A], "offen", "");
    const [zeile] = await mitHinweisen(rows, await openItems(), await ownAccounts(), konten);
    expect(zeile).toMatchObject({
      hint: "vorschlag",
      bestaetigung: { text: expect.stringContaining("Nicht steuerbare Einnahme") },
      regel: { beschreibung: "Verwendungszweck enthält „WAREHOUSE_DAMAGE“" },
    });
  });

  it("nennt die Regel auch in der Detailansicht", async () => {
    await speichereBuchungsregel(actor, regel);
    const [tx] = await sql<{ id: string }[]>`select id from bank_transactions where bank_account_id = ${KONTO_A}`;
    const detail = await transactionDetail(tx!.id);
    expect(detail?.direct).toMatchObject({
      kind: "kategorie",
      regel: { beschreibung: "Verwendungszweck enthält „WAREHOUSE_DAMAGE“" },
    });
  });

  it("bucht den Regelvorschlag erst nach dem Bestätigen", async () => {
    await speichereBuchungsregel(actor, regel);
    const [tx] = await sql<{ id: string }[]>`select id from bank_transactions where bank_account_id = ${KONTO_A}`;
    const [vorher] = await sql<{ n: number }[]>`select count(*)::int as n from allocations where transaction_id = ${tx!.id}`;
    expect(vorher!.n).toBe(0);
    expect(await bestaetigeVorschlaege(actor, [tx!.id])).toBe(1);
    const [zuordnung] = await sql<{ kind: string; category: string; amount: number }[]>`
      select kind, category, amount from allocations where transaction_id = ${tx!.id}`;
    expect(zuordnung).toMatchObject({ kind: "kategorie", category: "nichtSteuerbar", amount: 1250 });
  });

  it("zählt bestätigte Regelvorschläge nicht als Lernhistorie", async () => {
    const ruleId = await speichereBuchungsregel(actor, regel);
    const [erste, zweite] = await sql<{ id: string }[]>`select id from bank_transactions order by bank_account_id`;
    // Einmal aus der Liste bestätigt, einmal im Zuordnungsfeld dieselbe Regelkategorie gebucht.
    await bestaetigeVorschlaege(actor, [erste!.id]);
    await allocate(actor, {
      kind: "kategorie",
      transactionId: zweite!.id,
      amount: 1250,
      kategorie: { kategorie: "nichtSteuerbar", steuersatz: 0 },
      regelId: ruleId,
    });
    const [gebucht] = await sql<{ from_rule: boolean; count: number }[]>`
      select bool_and(from_rule) as from_rule, count(*)::int as count from allocations`;
    expect(gebucht).toEqual({ from_rule: true, count: 2 });

    // Auch nach dem Ausschalten der Regel bleibt das Gelernte aus: Die Vorschläge waren keine Handbuchung.
    await setzeBuchungsregelAktiv(actor, ruleId, false);
    const [dritte] = await sql<{ id: string }[]>`
      insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      values (${KONTO_A}, ${IMPORT_A}, '2026-12-12', 1500, 'Amazon EU', 'Verkauf · Bestellung 123', 'a2')
      returning id`;
    const [zeile] = await mitHinweisen(await listTransactions([KONTO_A], "offen", ""), await openItems(), await ownAccounts(), await listAccounts());
    expect(zeile).toMatchObject({ id: dritte!.id, bestaetigung: null, hint: "offen" });
  });

  it("lehrt eine Handbuchung derselben Kategorie weiter", async () => {
    const ruleId = await speichereBuchungsregel(actor, regel);
    const [erste, zweite] = await sql<{ id: string }[]>`select id from bank_transactions order by bank_account_id`;
    for (const id of [erste!.id, zweite!.id]) {
      await allocate(actor, { kind: "kategorie", transactionId: id, amount: 1250, kategorie: { kategorie: "nichtSteuerbar", steuersatz: 0 } });
    }
    const [flag] = await sql<{ from_rule: boolean | null }[]>`select from_rule from allocations limit 1`;
    expect(flag).toEqual({ from_rule: false });

    await setzeBuchungsregelAktiv(actor, ruleId, false);
    const [dritte] = await sql<{ id: string }[]>`
      insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      values (${KONTO_A}, ${IMPORT_A}, '2026-12-12', 1500, 'Amazon EU', 'Verkauf · Bestellung 124', 'a3')
      returning id`;
    const zeilen = await mitHinweisen(await listTransactions([KONTO_A], "offen", ""), await openItems(), await ownAccounts(), await listAccounts());
    expect(zeilen.find((zeile) => zeile.id === dritte!.id)).toMatchObject({
      bestaetigung: { text: expect.stringContaining("Nicht steuerbare Einnahme") },
    });
  });

  it("markiert eine Teilbuchung nicht als Regelherkunft", async () => {
    const ruleId = await speichereBuchungsregel(actor, regel);
    const [tx] = await sql<{ id: string }[]>`select id from bank_transactions where bank_account_id = ${KONTO_A}`;
    await allocate(actor, {
      kind: "kategorie",
      transactionId: tx!.id,
      amount: 500,
      kategorie: { kategorie: "nichtSteuerbar", steuersatz: 0 },
      regelId: ruleId,
    });
    const [flag] = await sql<{ from_rule: boolean }[]>`select from_rule from allocations`;
    expect(flag).toEqual({ from_rule: false });
  });

  it("dupliziert eine Regel direkt darunter, mit Bedingungen und Kontengeltung", async () => {
    const erste = await speichereBuchungsregel(actor, { ...regel, alleKonten: false, kontoIds: [KONTO_A] });
    const zweite = await speichereBuchungsregel(actor, { ...regel, bedingungen: [{ feld: "gegenpartei", operator: "ist", text: "Amazon EU" }] });
    const kopie = await dupliziereBuchungsregel(actor, erste);
    const regeln = (await buchungsregelnUebersicht()).regeln;
    expect(regeln.map((eintrag) => [eintrag.id, eintrag.position])).toEqual([
      [erste, 0],
      [kopie, 1],
      [zweite, 2],
    ]);
    const original = regeln.find((eintrag) => eintrag.id === erste)!;
    const copied = regeln.find((eintrag) => eintrag.id === kopie)!;
    expect(copied).toMatchObject({
      aktiv: original.aktiv,
      alleBedingungen: original.alleBedingungen,
      alleKonten: false,
      kontoIds: [KONTO_A],
      bedingungen: original.bedingungen,
      zielText: original.zielText,
    });
    expect(copied.id).not.toBe(original.id);
  });

  it("löscht eine Regel samt Kontengeltung", async () => {
    const id = await speichereBuchungsregel(actor, { ...regel, alleKonten: false, kontoIds: [KONTO_A] });
    await loescheBuchungsregel(actor, id);
    expect((await buchungsregelnUebersicht()).regeln).toEqual([]);
    const [geltung] = await sql`select rule_id from bank_booking_rule_accounts where rule_id = ${id}`;
    expect(geltung).toBeUndefined();
  });
});
