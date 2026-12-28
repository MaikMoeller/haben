import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

const APRIL = { year: 2026, month: 4 };
const HEUTE = "2026-05-06";

describe.skipIf(!testDatabaseUrl)("Vorprüfung je Monat (Postgres, #4061)", () => {
  let sql: postgres.Sql;
  let vorpruefung: typeof import("./vorpruefung.ts");
  let umsatzsteuer: typeof import("../umsatzsteuer/index.ts");
  let ledger: typeof import("../buchhaltung/index.ts");
  let withActor: typeof import("../../db/actor.ts").withActor;

  beforeAll(async () => {
    sql = await setupTestDb();
    vorpruefung = await import("./vorpruefung.ts");
    umsatzsteuer = await import("../umsatzsteuer/index.ts");
    ledger = await import("../buchhaltung/index.ts");
    ({ withActor } = await import("../../db/actor.ts"));
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  afterEach(() => void vi.useRealTimers());

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate store_connections, psp_connections, allocations, bank_transactions, bank_imports, bank_accounts, document_amounts, documents, recurring_documents,
      recurring_invoices, invoice_lines, invoices, vat_returns, vat_frequencies, contact_versions, contacts, journal_lines, journal_entries, kleinunternehmer_changes, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, erste_voranmeldung)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR03', 'ist', '2026-01')`;
  });

  async function umsatz(tag: string, betrag: number) {
    const [konto] = await sql<{ id: string }[]>`insert into bank_accounts (name, iban) values ('Girokonto', 'DE02120300000000202051')
      on conflict (iban) do update set name = excluded.name returning id`;
    const [import_] = await sql<{ id: string }[]>`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'auszug.csv', ${crypto.randomUUID()}, 'dkb-csv', 1, 0) returning id`;
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, dedup_hash, purpose, counterparty_name)
      values (${konto!.id}, ${import_!.id}, ${tag}, ${betrag}, ${crypto.randomUUID()}, 'Hosting', 'Rechenzentrum Süd')`;
    return konto!.id;
  }

  it("zählt dasselbe wie die Voranmeldung des Monats und nennt ein Konto, dessen Umsätze zu früh aufhören", async () => {
    const konto = await umsatz("2026-04-24", -2_000);
    const monat = await vorpruefung.monatsVorpruefung(APRIL, HEUTE);
    expect(monat.hinweise).toEqual([
      { tone: "warn", link: "/bank", konto, text: expect.stringContaining("„Girokonto“ nur bis 24.04.") },
      { tone: "warn", link: "/bank", bewegung: "abgang", text: expect.stringContaining("1 Ausgabe im Zeitraum ohne Beleg") },
    ]);
    expect(monat.hinweise).toEqual(await vorpruefung.vorpruefung(APRIL, await umsatzsteuer.computeVatFigures(APRIL), { heute: HEUTE }));
    expect(monat.voranmeldung).toMatchObject({ key: "2026-04", stand: "offen" });
    const { MCP_TOOLS } = await import("../mcp/tools.ts");
    const ki = (await MCP_TOOLS.find((t) => t.name === "umsatzsteuer_voranmeldung")!.run({ zeitraum: "2026-04" }, { today: HEUTE } as never)) as {
      vorpruefung: { hinweis: string }[];
    };
    expect(ki.vorpruefung.map((h) => h.hinweis)).toEqual(monat.hinweise.map((h) => h.text));
  });

  const abgeben = () => sql`insert into vat_returns (year, month, status, kz83, sent_at) values (2026, 4, 'sent', 0, now())`;
  const befreien = () => umsatzsteuer.saveFrequency("test-user", { year: 2026, fromMonth: 1, frequency: "keine" });
  const texte = async (monat = 4, heute = HEUTE) => (await vorpruefung.monatsVorpruefung({ year: 2026, month: monat }, heute)).hinweise.map((h) => h.text);

  it("nach der Abgabe ist ohne Offenes nichts zu tun; ändert sich danach etwas, nennt sie die Kennzahl", async () => {
    await abgeben();
    expect(await vorpruefung.monatsVorpruefung(APRIL, HEUTE)).toMatchObject({
      hinweise: [],
      bankAktuell: false,
      voranmeldung: { stand: "abgegeben", geaendert: [] },
    });
    await sql`delete from vat_returns`;
    await sql`insert into vat_returns (year, month, status, source, kz66, kz83, sent_at) values (2026, 4, 'sent', 'berechnet', 1900, -1900, now())`;
    const geaendert = async () => (await vorpruefung.monatsVorpruefung(APRIL, HEUTE)).voranmeldung?.geaendert;
    expect(await geaendert()).toEqual(["Kz 66", "Kz 83"]);
    // Beim Update übernommene Abweichungen des Jahres sind entschieden
    const befunde = [{ jahr: 2026, text: "", bereich: "ustva", schluessel: "gesendet:2026-04:kz66", journal: 0, quelle: 1900 }];
    await sql`insert into journal_umstellung (stichjahr_vorher, ergebnis, befunde) values (2027, 'uebernommen', ${JSON.stringify(befunde)}::jsonb)`;
    const uebernommen = await geaendert();
    await sql`insert into journal_umstellung (stichjahr_vorher, ergebnis, befunde) values (null, 'offen', '[]'::jsonb)`;
    expect(uebernommen).toEqual([]);
  });

  it("nennt eine nicht abgegebene Voranmeldung nach dem Fälligkeitstag überfällig", async () => {
    const stand = async (heute: string) => (await vorpruefung.monatsVorpruefung(APRIL, heute)).voranmeldung?.stand;
    expect(await stand("2026-05-11")).toBe("offen");
    expect(await stand("2026-05-12")).toBe("ueberfaellig");
  });

  it("läuft bis zum letzten Tag, hat vorher nicht begonnen, und vor dem ersten Vorgang ist nichts zu prüfen", async () => {
    await befreien();
    await umsatz("2026-04-01", -2_000);
    const stand = async (monat: number, heute: string) => (await vorpruefung.monatsVorpruefung({ year: 2026, month: monat }, heute)).stand;
    expect(await stand(4, "2026-03-31")).toBe("kuenftig");
    expect(await stand(4, "2026-04-30")).toBe("laeuft");
    expect(await stand(4, "2026-05-01")).toBe("vorbei");
    expect(await stand(3, "2026-05-01")).toBe("leer");
  });

  it("Bank: aktuell nur mit Umsätzen bis zum Monatsende; Konten ohne Umsätze und mit altem Stand stehen einzeln da", async () => {
    await befreien();
    const giro = await umsatz("2026-01-10", -2_000);
    await sql`insert into bank_accounts (name, iban) values ('Tagesgeld', 'DE89370400440532013000')`;
    const mai = await vorpruefung.monatsVorpruefung({ year: 2026, month: 5 }, "2026-06-05");
    expect(mai.bankAktuell).toBe(false);
    expect(mai.hinweise).toEqual([
      { tone: "info", link: "/bank", konto: giro, text: expect.stringContaining("„Girokonto“ gibt es nur Umsätze bis 10.01.2026") },
      { tone: "info", link: "/bank", konto: expect.any(String), kenntnis: true, text: "Zum Konto „Tagesgeld“ gibt es noch keine Umsätze." },
    ]);
    await umsatz("2026-05-29", -2_000);
    expect((await vorpruefung.monatsVorpruefung({ year: 2026, month: 5 }, "2026-06-05")).bankAktuell).toBe(true);
  });

  /** Ein Übertrag geht vom Bankkonto ab (`ab`) oder kommt an */
  const uebertrag = (date: string, richtung: "ab" | "an", betrag: number) =>
    withActor("test-user", async (tx) => {
      const buecher = await ledger.openBooks(tx);
      const { bank, geldtransit } = ACCOUNTS[buecher.kontenrahmen];
      return ledger.post(tx, buecher, {
        date,
        description: "Übertrag",
        sourceType: "manuell",
        sourceId: crypto.randomUUID(),
        lines: [
          { account: richtung === "ab" ? geldtransit : bank, debit: betrag, credit: 0, taxCode: null },
          { account: richtung === "ab" ? bank : geldtransit, debit: 0, credit: betrag, taxCode: null },
        ],
      });
    });

  it.each(["SKR03", "SKR04"] as const)("%s: Geldtransit über das Monatsende steht zur Kenntnis, bis er ausgeglichen ist", async (kontenrahmen) => {
    await sql`update company set kontenrahmen = ${kontenrahmen}`;
    await befreien();
    await uebertrag("2026-04-30", "ab", 100_000);
    const offen = [
      { tone: "info", kenntnis: true, link: "/konten", sachkonto: ACCOUNTS[kontenrahmen].geldtransit, text: expect.stringContaining("1.000,00\u00a0€") },
    ];
    expect((await vorpruefung.monatsVorpruefung(APRIL, HEUTE)).hinweise).toEqual(offen);
    // Überlappt er sich mit dem nächsten, sagt der Saldo nicht, ob einer fehlt
    await uebertrag("2026-05-01", "ab", 50_000);
    await uebertrag("2026-05-02", "an", 100_000);
    expect((await vorpruefung.monatsVorpruefung(APRIL, HEUTE)).hinweise).toEqual(offen);
    await uebertrag("2026-05-03", "an", 50_000);
    // Ein neuer Übertrag danach macht den April nicht wieder offen
    await uebertrag("2026-05-04", "ab", 100_000);
    expect(await texte()).toEqual([]);
    expect(await texte(5, "2026-06-05")).toEqual([expect.stringContaining("Geldtransit")]);
  });

  it("nach einem Wechsel des Kontenrahmens nennt der Geldtransit das Konto der Buchung", async () => {
    await umsatzsteuer.saveFrequency("test-user", { year: 2025, fromMonth: 1, frequency: "keine" });
    await uebertrag("2025-12-30", "ab", 100_000);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-10T12:00:00Z") });
    await sql`update company set kontenrahmen = 'SKR04'`;
    expect((await vorpruefung.monatsVorpruefung({ year: 2025, month: 12 }, "2026-01-10")).hinweise).toMatchObject([{ sachkonto: ACCOUNTS.SKR03.geldtransit }]);
  });

  it("GmbH: ein Konto, das zu früh aufhört, wiegt wie in ihrer BWA", async () => {
    await sql`update company set rechtsform = 'gmbh', versteuerung = 'soll'`;
    await umsatz("2026-04-24", -2_000);
    const [konto] = (await vorpruefung.monatsVorpruefung(APRIL, HEUTE)).hinweise;
    expect(konto).toMatchObject({ tone: "info", text: expect.stringContaining("Gebühren und Zinsen danach können fehlen") });
  });

  it("Quartal: nennt die Voranmeldung des Quartals, vor dessen Ende als laufend", async () => {
    await umsatzsteuer.saveFrequency("test-user", { year: 2026, fromMonth: 1, frequency: "vierteljaehrlich" });
    const stand = async (heute: string) => (await vorpruefung.monatsVorpruefung(APRIL, heute)).voranmeldung;
    expect(await stand(HEUTE)).toMatchObject({ key: "2026-Q2", stand: "laeuft" });
    expect(await stand("2026-07-01")).toMatchObject({ key: "2026-Q2", stand: "offen" });
    // Eine Änderung nach der Abgabe betrifft nur ihr Quartal
    await sql`insert into vat_returns (year, month, status, source, kz66, kz83, sent_at)
      values (2026, 41, 'sent', 'berechnet', 0, 0, now()), (2026, 42, 'sent', 'berechnet', 1900, -1900, now())`;
    expect(await stand("2026-07-01")).toMatchObject({ stand: "abgegeben", geaendert: ["Kz 66", "Kz 83"] });
    expect((await vorpruefung.monatsVorpruefung({ year: 2026, month: 2 }, "2026-07-01")).voranmeldung).toMatchObject({ stand: "abgegeben", geaendert: [] });
  });

  it("befreit: ohne Voranmeldung", async () => {
    await befreien();
    await umsatz("2026-04-30", 5_000);
    expect(await vorpruefung.monatsVorpruefung(APRIL, HEUTE)).toMatchObject({ stand: "vorbei", voranmeldung: null });
  });

  it("Kleinunternehmer: ohne Voranmeldung und ohne Sätze zur Umsatzsteuer", async () => {
    const { wechseltageSetzen } = await import("../../db/test-protokoll.ts");
    await sql`update company set kleinunternehmer = true`;
    const [wechsel] = await sql<{ id: string }[]>`select id from kleinunternehmer_changes order by id desc limit 1`;
    await wechseltageSetzen(sql, { [wechsel!.id]: "2026-01-01" });
    await umsatz("2026-04-30", 5_000);
    await umsatz("2026-04-30", -2_000);
    const { hinweise, voranmeldung } = await vorpruefung.monatsVorpruefung(APRIL, HEUTE);
    expect(voranmeldung).toBeNull();
    expect(hinweise.map((h) => h.text)).toEqual(["1 Ausgabe im Zeitraum ohne Beleg oder Zuordnung.", "1 Zahlungseingang im Zeitraum noch nicht zugeordnet."]);
  });

  it("meldet fällige Vorlagen, die der Lauf nicht angelegt hat", async () => {
    await sql`insert into recurring_documents (name, supplier_name, amounts, recurrence, anchor_day, start_date, next_date, sha256, filename, mime_type, size)
      values ('Miete', 'Nordlicht', '[]'::jsonb, 'P1M', 1, date '2026-01-01', date '2026-04-01', 'sha', 'm.pdf', 'application/pdf', 100)`;
    const [kunde] = await sql<{ id: string }[]>`insert into contacts (name) values ('Rechenzentrum Süd') returning id`;
    await sql`insert into recurring_invoices (contact_id, name, lines, recurrence, anchor_day, next_date) values (${kunde!.id}, 'Wartung', '[]'::jsonb, 'P1M', 1, date '2026-04-30')`;
    expect(await texte(4)).toEqual(["1 wiederkehrende Rechnung ist fällig und noch nicht angelegt.", "1 Dauerbeleg ist fällig und noch nicht angelegt."]);
    expect(await texte(3)).toEqual([]);
    // Auch ohne jeden Vorgang ist ein Monat damit nicht leer
    await befreien();
    expect(await vorpruefung.monatsVorpruefung(APRIL, HEUTE)).toMatchObject({ stand: "vorbei", hinweise: [{ tone: "warn" }, { tone: "warn" }] });
    expect(await vorpruefung.monatsVorpruefung({ year: 2026, month: 3 }, HEUTE)).toMatchObject({ stand: "leer", hinweise: [] });
  });

  it("Store-Konten mit Monatsbericht richten sich auch in bankAktuell und kontenOhneStand nach stichtagMonatlich (#2096)", async () => {
    await befreien();
    const [store] = await sql<{ id: string }[]>`insert into bank_accounts (name, purpose, provider, ledger_index)
      values ('App Store', 'zahlungsdienstleister', 'appstore', 4) returning id`;
    const [imp] = await sql<{ id: string }[]>`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${store!.id}, 'apple.txt.gz', ${crypto.randomUUID()}, 'appstore-finance', 1, 0) returning id`;
    // Im laufenden Monat (stichtagMonatlich = null) weder „noch keine Umsätze“ noch bankAktuell
    const laufend = await vorpruefung.monatsVorpruefung({ year: 2026, month: 5 }, "2026-05-15");
    expect(laufend.bankAktuell).toBe(false);
    expect(laufend.hinweise).toEqual([]);
    // Mai 2026 endet an einem Sonntag (31.05.): stichtag ist 29.05., stichtagMonatlich ist 31.05.
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, dedup_hash, purpose, counterparty_name)
      values (${store!.id}, ${imp!.id}, '2026-05-29', 5000, ${crypto.randomUUID()}, 'App Store', 'Apple')`;
    const bisFreitag = await vorpruefung.monatsVorpruefung({ year: 2026, month: 5 }, "2026-06-05");
    expect(bisFreitag.bankAktuell).toBe(false);
    expect(bisFreitag.hinweise).toEqual(
      expect.arrayContaining([expect.objectContaining({ konto: store!.id, text: expect.stringContaining("nur bis 29.05.") })]),
    );
    // Erst mit Abdeckung bis zum Monatsende (31.05.) ist das Konto aktuell
    await sql`insert into store_connections (store, config, ciphertext, fetch_from, covered_to)
      values ('appstore', '{"store":"appstore","issuerId":"i","keyId":"k","vendorNumber":"v"}'::jsonb, '\\x01'::bytea, '2026-06-01', '2026-05-31')`;
    const bisMonatsende = await vorpruefung.monatsVorpruefung({ year: 2026, month: 5 }, "2026-06-05");
    expect(bisMonatsende.bankAktuell).toBe(true);
    expect(bisMonatsende.hinweise.filter((h) => h.konto === store!.id)).toEqual([]);
  });
});
