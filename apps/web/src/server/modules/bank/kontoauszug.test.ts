import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import type { Cents } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Kontoauszug als Datei mit seinen Umsätzen (#2546): Entwurf änderbar, festgeschrieben versiegelt und nur noch als Ganzes
 * stornierbar. Ein Umsatz und eine Datei stehen auf höchstens einem nicht stornierten Auszug.
 */

const actor = "test-user";
const cent = (wert: number): Cents => wert;
const pdf = (text: string) => ({ bytes: new TextEncoder().encode(`%PDF-1.7\n${text}\n%%EOF`), filename: `${text}.pdf` });

describe.skipIf(!testDatabaseUrl)("Kontoauszug (Postgres, #2546)", () => {
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  let kontoId: string;
  let umsaetze: string[];

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate bank_statement_cancellations, bank_statement_transactions, bank_statements, seals, bank_manual_entries,
      bank_neutralizations, allocations, import_sources, bank_transactions, bank_imports, psp_connections, bank_accounts,
      journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR03', 'ist')`;
    kontoId = (await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE45 1203 0000 1234 5678 90" })).id;
    umsaetze = [await umsatz("2026-03-02", 119_000), await umsatz("2026-03-31", -4_590), await umsatz("2026-04-05", -1_000)];
  });

  async function umsatz(bookingDate: string, amount: number, bankAccountId = kontoId) {
    const { transactionId } = await bank.umsatzEintragen(actor, {
      id: randomUUID(),
      bankAccountId,
      bookingDate,
      amount: cent(amount),
      counterpartyName: "Testkunde",
    });
    return transactionId;
  }

  const angaben = (mehr: Partial<import("./kontoauszug.ts").AuszugAnlegenInput> = {}) => ({
    bankAccountId: kontoId,
    periodFrom: "2026-03-01",
    periodTo: "2026-03-31",
    number: "3/2026",
    openingBalance: cent(100_000),
    closingBalance: cent(214_410),
    transactionIds: umsaetze.slice(0, 2),
    ...mehr,
  });

  const dateien = async () =>
    (await readdir(process.env.DOCUMENTS_DIR!, { recursive: true, withFileTypes: true }).catch(() => [])).filter((e) => e.isFile()).length;

  it("legt einen Entwurf an, wählt nur den Zeitraum vor und nennt ihn am Umsatz", async () => {
    const kandidaten = await bank.auszugKandidaten(kontoId, { von: "2026-03-01", bis: "2026-03-31" }, null);
    expect(kandidaten.map((k) => [k.id, k.imZeitraum, k.vorgewaehlt])).toEqual([
      [umsaetze[0], true, true],
      [umsaetze[1], true, true],
      [umsaetze[2], false, false],
    ]);

    const { id } = await bank.auszugAnlegen(actor, angaben(), pdf("maerz"));

    const [auszug] = await bank.auszugListe(kontoId);
    expect(auszug).toMatchObject({ id, sum: 114_410, lockedAt: null, cancelledAt: null });
    expect(await bank.auszugZumUmsatz(umsaetze[0]!)).toMatchObject({ id, number: "3/2026" });
    expect(await bank.auszugZumUmsatz(umsaetze[2]!)).toBeNull();
    // Vergebene Umsätze bietet ein anderer Auszug nicht mehr an, der eigene schon
    const zeitraum = { von: "2026-03-01", bis: "2026-03-31" };
    expect((await bank.auszugKandidaten(kontoId, zeitraum, null)).map((k) => k.id)).toEqual([umsaetze[2]]);
    expect(await bank.auszugKandidaten(kontoId, zeitraum, id)).toHaveLength(3);
  });

  it("nimmt dieselbe Datei und denselben Umsatz nur einmal an", async () => {
    await bank.auszugAnlegen(actor, angaben(), pdf("maerz"));
    await expect(bank.auszugAnlegen(actor, angaben({ transactionIds: [] }), pdf("maerz"))).rejects.toThrow("schon als Kontoauszug");
    await expect(bank.auszugAnlegen(actor, angaben({ transactionIds: [umsaetze[0]!] }), pdf("zweite"))).rejects.toThrow("anderen Kontoauszug");
  });

  it("lässt von zwei gleichzeitigen Vorgängen mit demselben Umsatz nur einen durch", async () => {
    const ergebnisse = await Promise.allSettled([
      bank.auszugAnlegen(actor, angaben({ transactionIds: [umsaetze[0]!] }), pdf("a")),
      bank.auszugAnlegen(actor, angaben({ transactionIds: [umsaetze[0]!] }), pdf("b")),
    ]);
    expect(ergebnisse.map((e) => e.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("lehnt andere Dateien, fremde und zu weit entfernte Umsätze ab", async () => {
    const vorher = await dateien();
    const text = { bytes: new TextEncoder().encode("<svg onload=alert(1)>"), filename: "auszug.pdf" };
    await expect(bank.auszugAnlegen(actor, angaben(), text)).rejects.toThrow("PDF, JPEG und PNG");
    const anderes = (await bank.createAccount(actor, { name: "Tagesgeld", iban: "DE02 1203 0000 0000 2020 51" })).id;
    const fremd = await umsatz("2026-03-03", 100, anderes);
    await expect(bank.auszugAnlegen(actor, angaben({ transactionIds: [fremd] }), pdf("x"))).rejects.toThrow("nicht zu diesem Konto");
    const spaet = await umsatz("2026-04-11", 100);
    await expect(bank.auszugAnlegen(actor, angaben({ transactionIds: [spaet] }), pdf("y"))).rejects.toThrow("zu weit");
    expect(await bank.auszugListe(kontoId)).toEqual([]);
    expect(await bank.auszugListe(anderes)).toEqual([]);
    // Die zwei erst nach dem Ablegen abgebrochenen Versuche lassen je eine Datei zurück, die abgewiesene SVG keine; ohne
    // Datensatz verweist nichts darauf, die Dateiprüfung räumt sie auf
    expect((await dateien()) - vorher).toBe(2);
  });

  it("ändert und löscht einen Entwurf samt Datei", async () => {
    const vorher = await dateien();
    const { id } = await bank.auszugAnlegen(actor, angaben(), pdf("entwurf"));
    expect(await dateien()).toBe(vorher + 1);
    const { bankAccountId: _, ...rest } = angaben({ transactionIds: umsaetze, closingBalance: cent(213_410) });
    await bank.auszugAendern(actor, { id, ...rest });
    expect((await bank.auszugListe(kontoId))[0]).toMatchObject({ sum: 113_410, closingBalance: 213_410 });

    await bank.auszugLoeschen(actor, id);
    expect(await bank.auszugListe(kontoId)).toEqual([]);
    expect(await dateien()).toBe(vorher);
  });

  it("versiegelt beim Festschreiben und sperrt Auszug und Umsätze auch in der Datenbank", async () => {
    const { id } = await bank.auszugAnlegen(actor, angaben(), pdf("fest"));
    await bank.auszugFestschreiben(actor, id);

    const [siegel] = await sql`select body from seals s join seal_documents d on d.seal_id = s.id
      where s.table_name = 'bank_statements' and s.row_id = ${id}`;
    expect(siegel!.body).toContain(umsaetze[0]);
    await expect(bank.auszugLoeschen(actor, id)).rejects.toThrow("festgeschrieben");
    await expect(sql`update bank_statements set number = 'x' where id = ${id}`).rejects.toThrow("festgeschrieben");
    await expect(sql`delete from bank_statements where id = ${id}`).rejects.toThrow("festgeschrieben");
    await expect(sql`delete from bank_statement_transactions where statement_id = ${id}`).rejects.toThrow("festgeschrieben");
    await expect(sql`insert into bank_statement_transactions (statement_id, transaction_id) values (${id}, ${umsaetze[2]!})`).rejects.toThrow(
      "festgeschrieben",
    );
    await expect(sql`truncate bank_statement_transactions`).rejects.toThrow();
  });

  it("gibt Umsätze und Datei erst mit dem Storno wieder frei", async () => {
    const { id } = await bank.auszugAnlegen(actor, angaben(), pdf("storno"));
    await expect(bank.auszugStornieren(actor, id)).rejects.toThrow("gelöscht");
    await bank.auszugFestschreiben(actor, id);
    await bank.auszugStornieren(actor, id);
    await expect(bank.auszugStornieren(actor, id)).rejects.toThrow("schon storniert");
    await expect(sql`delete from bank_statement_cancellations`).rejects.toThrow();

    expect(await bank.auszugZumUmsatz(umsaetze[0]!)).toBeNull();
    await bank.auszugAnlegen(actor, angaben(), pdf("storno"));
    const liste = await bank.auszugListe(kontoId);
    expect(liste.map((a) => Boolean(a.cancelledAt)).sort()).toEqual([false, true]);
  });

  it("behält ein Konto mit festgeschriebenem Auszug in der Firma", async () => {
    const { id } = await bank.auszugAnlegen(actor, angaben({ transactionIds: [] }), pdf("leer"));
    expect(await bank.excludeBlocker(kontoId)).toContain("Kontoauszug im Entwurf");
    await bank.auszugFestschreiben(actor, id);
    expect(await bank.excludeBlocker(kontoId)).toContain("festgeschriebenen Kontoauszug");
    await expect(bank.excludeAccount(actor, kontoId)).rejects.toThrow("Kontoauszug");
  });

  it("schließt ein Konto mit Entwurf nicht aus, sonst wäre der Entwurf nicht mehr erreichbar", async () => {
    const { id } = await bank.auszugAnlegen(actor, angaben(), pdf("entwurf"));
    await expect(bank.excludeAccount(actor, kontoId)).rejects.toThrow("Kontoauszug im Entwurf");
    await bank.auszugLoeschen(actor, id);
    await bank.excludeAccount(actor, kontoId);
  });

  it("nimmt auch den Auszug eines Zahlungsdienstleisters", async () => {
    const paypal = (await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" })).id;
    const zahlung = await umsatz("2026-03-10", 5_000, paypal);
    const kandidaten = await bank.auszugKandidaten(paypal, { von: "2026-03-01", bis: "2026-03-31" }, null);
    expect(kandidaten.map((k) => [k.id, k.vorgewaehlt])).toEqual([[zahlung, true]]);
    const { id } = await bank.auszugAnlegen(actor, angaben({ bankAccountId: paypal, transactionIds: [zahlung] }), pdf("paypal"));
    await bank.auszugFestschreiben(actor, id);
    expect((await bank.auszugZumUmsatz(zahlung))?.bankAccountId).toBe(paypal);
  });
});
