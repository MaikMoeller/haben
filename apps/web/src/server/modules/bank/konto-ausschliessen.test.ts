import { unzipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { dkbCsv } from "./test-kontoauszug.ts";

/*
 * Fremdes Bankkonto ausschließen (#462): Ein Konto, das nicht zu dieser Firma gehört (etwa das Konto einer zweiten Firma
 * aus demselben Bankzugang), lässt sich ausschließen, solange keiner seiner Umsätze zugeordnet, verrechnet oder ausgebucht
 * ist; Aufgehobenes zählt nicht (#580, konto-ausschliessen-aufgehoben.test.ts). Danach ist es ausgeblendet; Import und Abruf nehmen es nicht mehr an. Gelöscht wird nichts, der Schritt steht im
 * Änderungsprotokoll. Eine Zuordnung, die gleichzeitig läuft, und die Ausschluss-Regel selbst sichert die Datenbank ab.
 */

const EIGENES = "DE12 1203 0000 1234 5678 90";
const FREMDES = "DE89 3704 0044 0532 0130 00";

describe.skipIf(!testDatabaseUrl)("Fremdes Bankkonto ausschließen (Postgres, #462)", () => {
  let bank: typeof import("./index.ts");
  let figures: typeof import("../umsatzsteuer/vat-figures.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let exporter: typeof import("../archiv/export.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    figures = await import("../umsatzsteuer/vat-figures.ts");
    reports = await import("../auswertungen/reports.ts");
    exporter = await import("../archiv/export.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate bank_neutralizations, write_offs, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR03', 'ist')`;
  });

  async function konto(iban: string, rows: [string, string, string, string][]) {
    return bank.importStatement(actor, dkbCsv(rows, iban), null);
  }

  const umsatz = async (cents: number, accountId: string) => {
    const [row] = await sql`select id from bank_transactions where amount = ${cents} and bank_account_id = ${accountId}`;
    return row!.id as string;
  };

  it("schließt ein Konto ohne Zuordnung aus: ausgeblendet, nichts gelöscht, im Änderungsprotokoll", async () => {
    const eigenes = await konto(EIGENES, [["01.10.26", "Kunde A", "Rechnung", "100,00"]]);
    const fremdes = await konto(FREMDES, [["02.10.26", "Kunde B", "Rechnung", "200,00"]]);
    expect((await bank.listAccounts()).map((a) => a.id).sort()).toEqual([eigenes.accountId, fremdes.accountId].sort());

    await bank.excludeAccount(actor, fremdes.accountId);

    expect((await bank.listAccounts()).map((a) => a.id)).toEqual([eigenes.accountId]);
    expect((await bank.listExcludedAccounts()).map((a) => [a.id, a.transactionCount])).toEqual([[fremdes.accountId, 1]]);
    expect((await bank.ownAccounts()).map((a) => a.id)).toEqual([eigenes.accountId]);
    // Nichts wurde gelöscht
    const [n] = await sql`select count(*)::int as n from bank_transactions where bank_account_id = ${fremdes.accountId}`;
    expect(n?.n).toBe(1);
    const [audit] =
      await sql`select actor, old_value, new_value from audit_log where table_name = 'bank_accounts' and action = 'UPDATE' order by id desc limit 1`;
    expect(audit?.actor).toBe(actor);
    expect(audit?.old_value.excluded_at).toBeNull();
    expect(audit?.new_value.excluded_at).not.toBeNull();
  });

  it("lehnt ab, wenn ein Umsatz des Kontos zugeordnet ist", async () => {
    const fremdes = await konto(FREMDES, [["02.10.26", "Sparkasse", "Gebühr", "-5,00"]]);
    await bank.allocate(actor, { kind: "gebuehren", transactionId: await umsatz(-500, fremdes.accountId), amount: -500 });
    await expect(bank.excludeAccount(actor, fremdes.accountId)).rejects.toThrow(/zugeordnet/);
    expect((await bank.listAccounts()).map((a) => a.id)).toEqual([fremdes.accountId]);
  });

  it("lehnt ab, wenn ein Umsatz des Kontos verrechnet ist", async () => {
    const fremdes = await konto(FREMDES, [
      ["14.10.26", "PAYPAL *EBAY DE", "Kartenpruefung", "-1,00"],
      ["15.10.26", "PAYPAL *EBAY DE", "Rueckbuchung", "1,00"],
    ]);
    await bank.neutralizeTransactions(actor, {
      transactionId: await umsatz(-100, fremdes.accountId),
      counterTransactionId: await umsatz(100, fremdes.accountId),
      note: "Kartenprüfung",
    });
    await expect(bank.excludeAccount(actor, fremdes.accountId)).rejects.toThrow(/verrechnet/);
  });

  it("schließt aus, wenn die Zuordnung aufgehoben ist: Zuordnung und Gegenzeile bleiben (#580)", async () => {
    const fremdes = await konto(FREMDES, [["02.10.26", "Sparkasse", "Gebühr", "-5,00"]]);
    const id = await umsatz(-500, fremdes.accountId);
    await bank.allocate(actor, { kind: "gebuehren", transactionId: id, amount: -500 });
    const [zeile] = await sql`select id from allocations where transaction_id = ${id}`;
    await bank.reverseAllocation(actor, zeile!.id);
    await bank.excludeAccount(actor, fremdes.accountId);
    expect(await bank.listAccounts()).toEqual([]);
    const [n] = await sql`select count(*)::int as n from allocations where transaction_id = ${id}`;
    expect(n?.n).toBe(2);
  });

  it("lehnt ein unbekanntes Konto ab", async () => {
    await expect(bank.excludeAccount(actor, "00000000-0000-4000-8000-000000000000")).rejects.toThrow(/nicht gefunden/);
  });

  it("schließt das versehentlich angelegte Konto eines Zahlungsdienstleisters aus und nimmt es wieder auf (#2864)", async () => {
    const falsch = await bank.createProviderAccount(actor, { name: "PayPal doppelt", provider: "paypal" });
    expect(await bank.excludeBlocker(falsch.id)).toBeNull();
    await bank.excludeAccount(actor, falsch.id);
    expect(await bank.listAccounts()).toEqual([]);
    expect(await bank.listExcludedAccounts()).toMatchObject([{ id: falsch.id, name: "PayPal doppelt", iban: null, transactionCount: 0 }]);
    // Die Nummer seines Verrechnungskontos bleibt vergeben, damit beide nach dem Aufnehmen nicht auf dasselbe Konto buchen
    expect((await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" })).ledgerIndex).toBe(2);

    await bank.includeAccount(actor, falsch.id);
    expect((await bank.listAccounts()).map((a) => a.name)).toEqual(["PayPal", "PayPal doppelt"]);
  });

  it("lehnt den Ausschluss eines Zahlungsdienstleisters mit gebuchtem Umsatz ab, auch in der Datenbank (#2864)", async () => {
    const paypal = await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" });
    const datei = "Date,Name,Type,Status,Currency,Gross,Fee,Net,Transaction ID\n2026-10-01,Kundin A,Website Payment,Completed,EUR,5.00,-0.35,4.65,ZAHLUNG-1";
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(datei), filename: "paypal.csv" }, paypal.id);
    await bank.allocate(actor, { kind: "gebuehren", transactionId: await umsatz(-35, paypal.id), amount: -35 });
    await expect(bank.excludeAccount(actor, paypal.id)).rejects.toThrow(/zugeordnet/);
    await expect(sql`update bank_accounts set excluded_at = now() where id = ${paypal.id}`).rejects.toThrow(/Umsatz des Kontos/);
  });

  it("nimmt auf einem ausgeschlossenen Konto keinen Import an, weder über die IBAN noch mit gewähltem Konto", async () => {
    const fremdes = await konto(FREMDES, [["02.10.26", "Kunde B", "Rechnung", "200,00"]]);
    await bank.excludeAccount(actor, fremdes.accountId);
    const neu = dkbCsv([["03.10.26", "Kunde C", "Rechnung", "50,00"]], FREMDES);
    await expect(bank.importStatement(actor, neu, null)).rejects.toThrow(/ausgeschlossen/);
    await expect(bank.importStatement(actor, neu, fremdes.accountId)).rejects.toThrow(/ausgeschlossen/);
    await expect(bank.createAccount(actor, { name: "Fremd", iban: FREMDES.replace(/ /g, ""), purpose: "geschaeft" })).rejects.toThrow(
      /ausgeschlossen|gibt es schon/,
    );
    const [n] = await sql`select count(*)::int as n from bank_transactions where bank_account_id = ${fremdes.accountId}`;
    expect(n?.n).toBe(1);
  });

  it("ordnet einen Umsatz eines ausgeschlossenen Kontos auch am Server vorbei nicht mehr zu", async () => {
    const fremdes = await konto(FREMDES, [["02.10.26", "Sparkasse", "Gebühr", "-5,00"]]);
    const id = await umsatz(-500, fremdes.accountId);
    await bank.excludeAccount(actor, fremdes.accountId);
    // Die Meldung der Datenbank steckt in der Ursache des Fehlers der Abfrage
    const fehler = await bank.allocate(actor, { kind: "gebuehren", transactionId: id, amount: -500 }).then(
      () => null,
      (e: Error & { cause?: Error }) => `${e.message} ${e.cause?.message ?? ""}`,
    );
    expect(fehler).toMatch(/ausgeschlossen/);
    const [n] = await sql`select count(*)::int as n from allocations`;
    expect(n?.n).toBe(0);
  });

  it("nimmt ein Konto wieder auf: sichtbar, der Import geht weiter in dasselbe Konto", async () => {
    const fremdes = await konto(FREMDES, [["02.10.26", "Kunde B", "Rechnung", "200,00"]]);
    await bank.excludeAccount(actor, fremdes.accountId);
    await bank.includeAccount(actor, fremdes.accountId);
    expect((await bank.listAccounts()).map((a) => a.id)).toEqual([fremdes.accountId]);
    expect(await bank.listExcludedAccounts()).toEqual([]);
    const again = await bank.importStatement(actor, dkbCsv([["03.10.26", "Kunde C", "Rechnung", "50,00"]], FREMDES), null);
    expect(again).toMatchObject({ accountId: fremdes.accountId, added: 1 });
  });

  it("schließt ein Konto nicht zweimal aus und nimmt eines, das nicht ausgeschlossen ist, nicht auf", async () => {
    const eigenes = await konto(EIGENES, [["01.10.26", "Kunde A", "Rechnung", "100,00"]]);
    await expect(bank.includeAccount(actor, eigenes.accountId)).rejects.toThrow(/nicht ausgeschlossen/);
    await bank.excludeAccount(actor, eigenes.accountId);
    await expect(bank.excludeAccount(actor, eigenes.accountId)).rejects.toThrow(/schon ausgeschlossen/);
  });

  async function archiv(jahr: number) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of exporter.exportYear(jahr)) chunks.push(chunk);
    return unzipSync(Buffer.concat(chunks));
  }

  it("fehlt nach dem Ausschluss in der Vorprüfung der Voranmeldung, in der Jahresauswahl und in den Bankdateien des Umsatzjahrs; das eigene Konto bleibt", async () => {
    const oktober = { year: 2025, month: 10 } as const;
    await konto(EIGENES, [["05.10.25", "Telekom", "Telefon", "-20,00"]]);
    const fremdes = await konto(FREMDES, [
      ["06.10.25", "Zweitfirma GmbH", "Material", "-300,00"],
      ["07.10.25", "Kunde der Zweitfirma", "Rechnung", "900,00"],
    ]);
    const preflight = async () => (await figures.preflight(oktober, await figures.computeVatFigures(oktober))).map((i) => i.text);
    expect(await preflight()).toEqual([
      expect.stringContaining("2 Ausgaben im Zeitraum ohne Beleg"),
      expect.stringContaining("1 Zahlungseingang im Zeitraum noch nicht zugeordnet"),
    ]);

    const [fremdesKonto] = await sql<{ name: string }[]>`select name from bank_accounts where id = ${fremdes.accountId}`;
    await bank.excludeAccount(actor, fremdes.accountId);

    expect(await preflight()).toEqual([expect.stringContaining("1 Ausgabe im Zeitraum ohne Beleg")]);
    expect(await reports.reportYears()).toContain(oktober.year);
    const files = await archiv(oktober.year);
    const paths = Object.keys(files).filter((p) => p.startsWith("bank/") && p.endsWith("umsaetze.csv"));
    expect(paths).toEqual([`bank/${EIGENES.replace(/ /g, "")}/umsaetze.csv`]);
    expect(Object.keys(files).some((p) => p.includes(FREMDES.replace(/ /g, "")))).toBe(false);
    expect(new TextDecoder().decode(files["bank/importe.csv"])).not.toContain(FREMDES.replace(/ /g, ""));
    expect(new TextDecoder().decode(files["stammdaten/bankkonten.csv"])).not.toContain(FREMDES.replace(/ /g, ""));

    // Das Protokoll gehört zum Jahr des Ausschlusses, auch wenn der Auszug älter ist.
    const [audit] = await sql<{ jahr: number }[]>`select extract(year from at at time zone 'Europe/Berlin')::int as jahr
      from audit_log where table_name = 'bank_accounts' and row_id = ${fremdes.accountId} and action = 'UPDATE' order by id desc limit 1`;
    const protokoll = new TextDecoder().decode((await archiv(audit!.jahr))["protokoll/audit.csv"]);
    const eintrag = protokoll.split("\r\n").find((zeile) => zeile.includes(`;bank_accounts;${fremdes.accountId};UPDATE;`));
    expect(eintrag).toContain(FREMDES.replace(/ /g, ""));
    expect(eintrag).toContain(fremdesKonto!.name);

    // Wieder aufgenommen, ist alles wie vorher da
    await bank.includeAccount(actor, fremdes.accountId);
    expect(await preflight()).toEqual([
      expect.stringContaining("2 Ausgaben im Zeitraum ohne Beleg"),
      expect.stringContaining("1 Zahlungseingang im Zeitraum noch nicht zugeordnet"),
    ]);
  });

  it("Ausschluss und gleichzeitige Zuordnung: höchstens eines von beiden gelingt", async () => {
    for (let i = 0; i < 6; i++) {
      await leeren(sql)`truncate bank_neutralizations, write_offs, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines,
        journal_entries cascade`;
      const fremdes = await konto(FREMDES, [["02.10.26", "Sparkasse", "Gebühr", "-5,00"]]);
      const id = await umsatz(-500, fremdes.accountId);
      const [ausschluss, zuordnung] = await Promise.allSettled([
        bank.excludeAccount(actor, fremdes.accountId),
        bank.allocate(actor, { kind: "gebuehren", transactionId: id, amount: -500 }),
      ]);
      expect([ausschluss.status, zuordnung.status].filter((s) => s === "fulfilled").length, `Durchlauf ${i}`).toBeLessThanOrEqual(1);
      const [a] = await sql`select excluded_at from bank_accounts where id = ${fremdes.accountId}`;
      const [z] = await sql`select count(*)::int as n from allocations`;
      // Nie beides: ausgeschlossen und zugeordnet
      expect(a?.excluded_at !== null && (z?.n ?? 0) > 0, `Durchlauf ${i}: ausgeschlossen und zugeordnet`).toBe(false);
    }
  });
});
