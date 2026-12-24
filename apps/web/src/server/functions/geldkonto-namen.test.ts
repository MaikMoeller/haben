import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";

// Die Serverfunktionen ohne Start-Laufzeit: Der Handler wird direkt aufgerufen
vi.mock("@tanstack/react-start", () => {
  const fn = () => {
    const kette = { middleware: () => kette, validator: () => kette, handler: (h: unknown) => h };
    return kette;
  };
  return { createServerFn: fn };
});
vi.mock("../middleware.ts", () => ({ authMiddleware: {}, readMiddleware: {} }));

type Zeile = { account: string; name: string };
type Aufruf<T> = (arg?: { data: unknown }) => Promise<T>;

/*
 * Buchungen und Konten nennen den Namen des Kontos aus „Bank“ (#3761): an den Geldkonten, auf die genau ein Konto bucht,
 * nie an 1200 bzw. 1800 und nie in Exporten
 */
describe.skipIf(!testDatabaseUrl)("Namen der Geldkonten in Buchungen und Konten (Postgres)", () => {
  let sql: postgres.Sql;
  let journal: typeof import("./journal.ts");
  let ledger: typeof import("./ledger.ts");
  let buchhaltung: typeof import("../modules/buchhaltung/index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    journal = await import("./journal.ts");
    ledger = await import("./ledger.ts");
    buchhaltung = await import("../modules/buchhaltung/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate journal_lines, journal_entries, bank_accounts, company cascade`;
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen})`;
    await sql`insert into bank_accounts (name, iban, purpose) values ('Geschäftskonto', 'DE89370400440532013000', 'geschaeft')`;
    await sql`insert into bank_accounts (name, iban, purpose, bank_ledger_index) values ('Rücklage', 'DE02120300000000202051', 'ruecklage', 1)`;
    await sql`insert into bank_accounts (name, purpose, provider, ledger_index) values ('PayPal', 'zahlungsdienstleister', 'paypal', 1)`;
    await sql`insert into bank_accounts (name, purpose, ledger_index) values ('Firmenkarte', 'kreditkarte', 2)`;
    await sql`insert into bank_accounts (name, purpose, card_clearing_account) values ('Reisekarte', 'kreditkarte', true)`;
  }

  async function buche(kontenrahmen: "SKR03" | "SKR04", text: string, soll: string, haben: string, datum = "2026-03-10") {
    await sql.begin(async (tx) => {
      const [je] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values (${datum}, ${text}, 'manuell', gen_random_uuid(), ${kontenrahmen}) returning id`;
      await tx`insert into journal_lines (entry_id, account, debit, credit) values (${je!.id}, ${soll}, 500, 0), (${je!.id}, ${haben}, 0, 500)`;
      await tx`update journal_entries set locked_at = now() where id = ${je!.id}`;
    });
  }

  const journalNamen = async () => {
    const eintraege = await (journal.getJournal as unknown as Aufruf<{ lines: Zeile[] }[]>)({ data: { year: 2026, month: 3 } });
    return Object.fromEntries(eintraege.flatMap((e) => e.lines.map((l) => [l.account, l.name])));
  };
  const saldenNamen = async () => {
    const { rows } = await (ledger.getSaldenliste as unknown as Aufruf<{ rows: Zeile[] }>)({ data: { year: 2026, period: "jahr" } });
    return Object.fromEntries(rows.map((r) => [r.account, r.name]));
  };
  const blattName = async (account: string) =>
    (await (ledger.getKontenblatt as unknown as Aufruf<{ name: string }>)({ data: { account, year: 2026, period: "jahr" } })).name;

  const VERRECHNUNG = "Verrechnungskonto Zahlungsdienstleister";

  it.each([
    { kontenrahmen: "SKR03", versteuerung: "ist", bank: "1200", sach: "1201", paypal: "1361", karte: "1362", abrechnung: "1730" },
    { kontenrahmen: "SKR04", versteuerung: "soll", bank: "1800", sach: "1801", paypal: "1461", karte: "1462", abrechnung: "3610" },
  ] as const)("$kontenrahmen: Journal, Saldenliste, Kontenblatt und manuelle Buchung nennen den Namen", async (f) => {
    await firma(f.kontenrahmen, f.versteuerung);
    await buche(f.kontenrahmen, "Übertrag", f.sach, f.bank);
    await buche(f.kontenrahmen, "Einkauf", f.paypal, f.karte);
    await buche(f.kontenrahmen, "Ausgleich", f.abrechnung, f.bank);
    const erwartet = {
      [f.bank]: "Bank",
      [f.sach]: "Bank (Rücklage)",
      [f.paypal]: `${VERRECHNUNG} (PayPal)`,
      [f.karte]: `${VERRECHNUNG} (Firmenkarte)`,
      [f.abrechnung]: "Kreditkartenabrechnung (Reisekarte)",
    };

    expect(await journalNamen()).toEqual(erwartet);
    expect(await saldenNamen()).toEqual(erwartet);
    for (const [account, name] of Object.entries(erwartet)) expect(await blattName(account)).toBe(name);
    const formular = await (journal.getManualEntryForm as unknown as Aufruf<{ accounts: Record<string, string> }>)();
    expect(formular.accounts).toMatchObject(erwartet);
  });

  it("zeigt nach dem Umbenennen den neuen Namen, auch bei alten Buchungen", async () => {
    await firma("SKR03", "ist");
    await buche("SKR03", "Übertrag", "1201", "1200");
    await sql`update bank_accounts set name = 'Steuerrücklage' where name = 'Rücklage'`;
    expect((await journalNamen())["1201"]).toBe("Bank (Steuerrücklage)");
    expect(await blattName("1201")).toBe("Bank (Steuerrücklage)");
  });

  it("nennt ein zugeordnetes Konto auf dem Kontenblatt auch ohne Buchung, ein freies nicht", async () => {
    await firma("SKR03", "ist");
    expect(await blattName("1201")).toBe("Bank (Rücklage)");
    expect(await blattName("1202")).toBe("");
  });

  it("SKR04: nimmt auf dem Kontenblatt ohne Buchung die Nummern des Rahmens der Firma", async () => {
    await firma("SKR04", "soll");
    expect(await blattName("1801")).toBe("Bank (Rücklage)");
  });

  it("lässt ein ausgeschlossenes Konto ohne Namen", async () => {
    await firma("SKR03", "ist");
    await buche("SKR03", "Übertrag", "1201", "1200");
    await sql`update bank_accounts set excluded_at = now() where name = 'Rücklage'`;
    expect((await journalNamen())["1201"]).toBe("Bank");
  });

  it("findet Konto und Buchungen in der Schnellsuche über den Kontonamen und die Nummer", async () => {
    await firma("SKR03", "ist");
    await buche("SKR03", "Übertrag", "1201", "1200");
    for (const eingabe of ["Rücklage", "1201"]) {
      const treffer = await buchhaltung.searchBuchhaltung(eingabe, ["accounts", "bookings"]);
      expect(treffer.accounts?.hits.map((a) => [a.account, a.name])).toContainEqual(["1201", "Bank (Rücklage)"]);
      expect(treffer.bookings?.hits.map((b) => b.description)).toEqual(["Übertrag"]);
    }
  });

  it("nennt in der Schnellsuche kein ausgeschlossenes Konto", async () => {
    await firma("SKR03", "ist");
    await buche("SKR03", "Übertrag", "1201", "1200");
    await sql`update bank_accounts set excluded_at = now() where name = 'Rücklage'`;
    const treffer = await buchhaltung.searchBuchhaltung("Rücklage", ["accounts", "bookings"]);
    expect(treffer.accounts?.hits).toEqual([]);
    expect(treffer.bookings?.hits).toEqual([]);
  });

  it("SKR04: findet in der Schnellsuche Konto und Buchungen unter den Nummern des Rahmens", async () => {
    await firma("SKR04", "soll");
    await buche("SKR04", "Übertrag", "1801", "1800");
    const treffer = await buchhaltung.searchBuchhaltung("Rücklage", ["accounts", "bookings"]);
    expect(treffer.accounts?.hits.map((a) => [a.account, a.name])).toEqual([["1801", "Bank (Rücklage)"]]);
    expect(treffer.bookings?.hits.map((b) => b.description)).toEqual(["Übertrag"]);
  });

  it("nennt den Namen nach dem Wechsel des Kontenrahmens auch an den alten Buchungen", async () => {
    await firma("SKR03", "ist");
    // Wechseln geht nur zum Jahreswechsel: Die Buchung liegt im Vorjahr
    await buche("SKR03", "Übertrag", "1201", "1200", "2025-03-10");
    await sql`update company set kontenrahmen = 'SKR04'`;
    const eintraege = await (journal.getJournal as unknown as Aufruf<{ lines: Zeile[] }[]>)({ data: { year: 2025, month: 3 } });
    expect(eintraege.flatMap((e) => e.lines.map((l) => l.name))).toContain("Bank (Rücklage)");
    const { rows } = await (ledger.getSaldenliste as unknown as Aufruf<{ rows: Zeile[] }>)({ data: { year: 2025, period: "jahr" } });
    expect(rows.find((r) => r.account === "1201")?.name).toBe("Bank (Rücklage)");
    const blatt = await (ledger.getKontenblatt as unknown as Aufruf<{ name: string }>)({ data: { account: "1201", year: 2025, period: "jahr" } });
    expect(blatt.name).toBe("Bank (Rücklage)");
  });

  it("lässt die Bezeichnungen für CSV und andere Exporte unverändert", async () => {
    await firma("SKR03", "ist");
    await buche("SKR03", "Übertrag", "1201", "1361");
    const rows = await buchhaltung.saldenliste({ from: "2026-01-01", to: "2027-01-01" });
    expect(rows.map((r) => r.name)).toEqual(["Bank", VERRECHNUNG]);
    expect(buchhaltung.knownAccounts("SKR03")["1201"]).toBeUndefined();
  });
});
