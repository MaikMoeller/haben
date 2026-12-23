import { unzipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/** Jede Abfrage der App, solange `abfragen` eine Liste ist */
const mitschrift = vi.hoisted(() => ({ abfragen: null as string[] | null }));
vi.mock("postgres", async (importOriginal) => {
  const { default: original } = await importOriginal<typeof import("postgres")>();
  const verbinden = (url: string, optionen: postgres.Options<Record<string, postgres.PostgresType>>) =>
    original(url, { ...optionen, debug: (_, abfrage) => mitschrift.abfragen?.push(abfrage) });
  return { default: Object.assign(verbinden, original) };
});

const NOW = new Date("2026-10-02T10:00:00Z");
const ID = "00000000-0000-4000-8000-000000000001";
const ID2 = "00000000-0000-4000-8000-000000000002";

/**
 * Tabellen, die das Archiv liest, deren Zeilen aber kein eigenes Jahr ergeben, nach dem Grund. Liest das Archiv eine neue
 * Tabelle, gehört sie in jahreMitDaten (vollexport-jahre.ts) oder mit Grund hierher.
 */
const OHNE_EIGENES_JAHR = {
  "Stand beim Export, in jedem Archiv gleich": ["contacts", "contact_tags", "contact_versions", "gbr_partners", "own_accounts", "tags"],
  "nur für die Verfahrensdokumentation": [
    "archive_target",
    "backup_status",
    "bank_connections",
    "elster_certificates",
    "fints_connections",
    "inbox_settings",
    "mail_settings",
    "mcp_tokens",
    "procedure_details",
    "recurring_documents",
    "user",
    "user_logins",
    "vivid_connections",
  ],
  "gehört zu einer Buchung, einem Beleg oder einem Umsatz, dessen Jahr zählt": [
    "bank_manual_entries",
    "bank_manual_entry_references",
    "document_cancellations",
    "external_imports",
    "gbr_assignments",
    "import_batches",
    "import_conflicts",
    "import_movements",
    "import_resolutions",
    "import_sources",
    "journal_lines",
    "legacy_file_states",
    "legacy_payment_states",
  ],
  "nur zum Rechnen gelesen": ["accounting_transitions", "iab_abzuege", "sevdesk_accounting_type_decisions", "sevdesk_accounting_types"],
  // Ein Jahr ohne jeden Vorgang hat damit eine Zeile in versionen.csv, sonst nichts; der Start selbst steht im Änderungsprotokoll
  "zählt in jedem Jahr, in dem die Version lief": ["app_versions"],
  "Kopf der Kette beim Export": ["audit_chain"],
};

describe.skipIf(!testDatabaseUrl)("Jahre des Vollexports (Postgres)", () => {
  let sql: postgres.Sql;
  let exporter: typeof import("./export.ts");
  let auswahl: typeof import("./vollexport-jahre.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    exporter = await import("./export.ts");
    auswahl = await import("./vollexport-jahre.ts");
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, versteuerung, kontenrahmen, rechtsform)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'ist', 'SKR03', 'gbr')`;
    const tag = (jahr: number) => `${jahr}-06-15`;
    await sql.begin(async (tx) => {
      // Nur die Zeilen selbst zählen: ohne Trigger und Fremdschlüssel, und alles im Änderungsprotokoll gehört zu 2026
      await tx`set local session_replication_role = replica`;
      await tx`update audit_log set at = ${NOW.toISOString()}`;
      await tx`insert into lexoffice_vouchers (id, lexoffice_id, import_id, type, direction, date, status, net, tax, gross, taxes, categories, raw)
        values (${ID}, 'v1', ${ID}, 'invoice', 'einnahme', ${tag(2001)}, 'paid', 100, 19, 119, '[]', '[]', '{}')`;
      await tx`insert into legacy_voucher_payments (voucher_id, import_id, source, external_id, date, amount, raw) values (${ID}, ${ID}, 'sevdesk', 'z1', ${tag(2002)}, 119, '{}')`;
      await tx`insert into legacy_dunnings (external_id, import_id, number, date, status, contact_name, currency, raw)
        values ('m1', ${ID}, 'MA-1', ${tag(2003)}, 'sent', 'Kunde', 'EUR', '{}')`;
      await tx`insert into contacts (id, name) values (${ID}, 'Kunde')`;
      await tx`insert into ustid_bestaetigungen (contact_id, art, anfragende_ustid, angefragte_ustid, status, anfrage_zeitpunkt, antwort, created_by)
        values (${ID}, 'einfach', 'DE123456789', 'ATU12345678', 'evatr-0000', '2003-12-31T23:30:00Z', '{}', 'test')`;
      await tx`insert into bank_accounts (id, name, iban) values (${ID}, 'Bank', 'DE89370400440532013000')`;
      // Ein Kontoauszug ohne Umsätze über den Jahreswechsel
      await tx`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped, period_from, period_to)
        values (${ID}, 'leer.csv', 'x', 'dkb', 0, 0, '2006-12-01', '2007-01-31')`;
      // Ein ausgeschlossenes Konto ohne Buchung steht nicht im Archiv, sein Auszug ergibt also kein Jahr
      await tx`insert into bank_accounts (id, name, iban, excluded_at) values (${ID2}, 'Privat', 'DE02120300000000202051', now())`;
      await tx`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped, period_from, period_to)
        values (${ID2}, 'privat.csv', 'y', 'dkb', 0, 0, '2013-01-01', '2013-12-31')`;
      await tx`insert into pauschalen (art, date, description, details, amount, journal_entry_id) values ('kilometer', ${tag(2009)}, 'Fahrt', '{}', 30, ${ID})`;
      await tx`insert into write_offs (kind, date, amount, invoice_id) values ('forderungsausfall', ${tag(2010)}, 100, ${ID})`;
      await tx`insert into document_settlements (document_id, counter_document_id, date, amount, created_by) values (${ID}, ${ID2}, ${tag(2011)}, 100, 'test')`;
      await tx`insert into invoice_settlements (invoice_id, counter_invoice_id, date, amount, created_by) values (${ID}, ${ID2}, ${tag(2012)}, 100, 'test')`;
      await tx`insert into assets (name, kind, method, account, acquisition_date, cost, useful_life_months, disposal_date)
        values ('Rechner', 'sonstiges', 'linear', '0410', '2014-01-01', 90000, 36, '2016-06-30')`;
      // Vor der ersten Anlage: Die Suche beginnt beim Früheren von beiden
      await tx`insert into leased_vehicles (name, list_price, drive, rate, vat, lease_start, lease_end) values ('Auto', 3000000, 'verbrenner', 100, false, '2008-05-01', '2008-12-31')`;
      await tx`insert into quotes (status, number, locked_at, issue_date, valid_until, net, tax, gross) values ('final', 'AN-1', now(), ${tag(2022)}, ${tag(2022)}, 100, 19, 119)`;
    });
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });

  const archiv = async (jahr: number) => {
    const stuecke: Uint8Array[] = [];
    for await (const stueck of exporter.exportYear(jahr, NOW)) stuecke.push(stueck);
    return unzipSync(Buffer.concat(stuecke));
  };

  /** Alle Tabellen, die `work` liest */
  async function gelesen(work: () => Promise<unknown>): Promise<Set<string>> {
    const tabellen = new Set((await sql`select tablename from pg_tables where schemaname = 'public'`).map((t) => t.tablename as string));
    mitschrift.abfragen = [];
    try {
      await work();
      const namen = mitschrift.abfragen.flatMap((abfrage) => [...abfrage.matchAll(/\b(?:from|join)\s+"?(\w+)"?/gi)].map(([, name]) => name!));
      return new Set(namen.filter((name) => tabellen.has(name)));
    } finally {
      mitschrift.abfragen = null;
    }
  }

  it("kennt jede Tabelle, die das Jahresarchiv liest", async () => {
    const imArchiv = await gelesen(() => archiv(2026));
    const inDerAuswahl = await gelesen(() => auswahl.jahreMitDaten(NOW));
    expect(imArchiv.size).toBeGreaterThan(30);
    const offen = [...imArchiv].filter((tabelle) => !inDerAuswahl.has(tabelle)).sort();
    expect(offen).toEqual(Object.values(OHNE_EIGENES_JAHR).flat().sort());
  }, 60_000);

  it("lässt kein Jahr aus, in dessen Archiv etwas steht", async () => {
    // Was in jedem Archiv gleich ist, zeigt ein Jahr ohne Daten; Inhalt hat ein Jahr mit weiteren Dateien oder Zeilen
    const umfang = (dateien: Record<string, Uint8Array>) =>
      new Map(Object.entries(dateien).map(([pfad, bytes]) => [pfad, pfad.endsWith(".csv") ? Buffer.from(bytes).toString().split("\r\n").length : 0]));
    const leer = umfang(await archiv(1999));
    const mitInhalt: number[] = [];
    for (let jahr = 2000; jahr <= 2026; jahr++) {
      const eigenes = umfang(await archiv(jahr));
      if ([...eigenes].some(([pfad, zeilen]) => zeilen > (leer.get(pfad) ?? -1))) mitInhalt.push(jahr);
    }
    // Die Zeilen oben sind wirklich im Archiv angekommen
    expect(mitInhalt).toEqual([2001, 2002, 2003, 2004, 2006, 2007, 2008, 2009, 2010, 2011, 2012, 2014, 2015, 2016, 2022, 2026]);
    const jahre = [...new Set(await auswahl.jahreMitDaten(NOW))].sort((a, b) => a - b);
    // 2025: Das vorige Jahr ist immer dabei, wie beim Download
    expect(jahre).toEqual([...mitInhalt, 2025].sort((a, b) => a - b));
  }, 60_000);

  it("nimmt den Auszug eines ausgeschlossenen Kontos mit, sobald ein Umsatz einmal zugeordnet war (#580)", async () => {
    const importe = async () => Buffer.from((await archiv(2013))["bank/importe.csv"] ?? []).toString();
    expect(await importe()).not.toContain("privat.csv");
    expect(await auswahl.jahreMitDaten(NOW)).not.toContain(2013);
    // Der Umsatz liegt in einem anderen Jahr als der Auszug: 2013 ergibt sich nur aus dessen Zeitraum
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`insert into bank_transactions (id, bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
        values (${ID2}, ${ID2}, ${ID2}, '2026-06-15', -500, 'Sparkasse', 'Gebühr', 'h580')`;
      await tx`insert into allocations (id, transaction_id, kind, amount) values (${ID}, ${ID2}, 'gebuehren', -500)`;
      await tx`insert into allocations (id, transaction_id, kind, amount, reverses_id) values (${ID2}, ${ID2}, 'gebuehren', 500, ${ID})`;
    });
    try {
      expect(await importe()).toContain("privat.csv");
      expect(await auswahl.jahreMitDaten(NOW)).toContain(2013);
    } finally {
      await sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await tx`delete from allocations where transaction_id = ${ID2}`;
        await tx`delete from bank_transactions where id = ${ID2}`;
      });
    }
  }, 60_000);

  it("nimmt bei abweichendem Wirtschaftsjahr auch das laufende mit, das nach dem nächsten Kalenderjahr heißt", async () => {
    // Beginn im Juli: Der Kauf im August 2026 gehört ins Wirtschaftsjahr 2026/27 und steht nur im Anlagenverzeichnis 2027
    await sql`update company set wirtschaftsjahr_beginn = 7`;
    await sql`insert into assets (name, kind, method, account, acquisition_date, cost, useful_life_months)
      values ('Drucker', 'sonstiges', 'linear', '0410', '2026-08-15', 90000, 36)`;
    const verzeichnis = async (jahr: number) => Buffer.from((await archiv(jahr))["anlagen/anlagenverzeichnis.csv"]!).toString();
    expect(await verzeichnis(2026)).not.toContain("Drucker");
    expect(await verzeichnis(2027)).toContain("Drucker");
    expect(await auswahl.jahreMitDaten(NOW)).toContain(2027);
    // Auch ohne neuen Kauf: Die Abschreibung einer älteren Anlage läuft im Wirtschaftsjahr 2026/27 weiter
    await sql`update assets set acquisition_date = '2025-08-15' where name = 'Drucker'`;
    expect(await verzeichnis(2027)).toContain("Drucker");
    expect(await auswahl.jahreMitDaten(NOW)).toContain(2027);
  }, 60_000);

  it("zählt Anlagen und geleaste Fahrzeuge aus der Zeit vor Haben erst ab der Übernahme", async () => {
    await sql`insert into assets (id, name, kind, method, account, acquisition_date, cost, useful_life_months, opening_date, opening_book_value)
      values (${ID2}, 'Halle', 'sonstiges', 'linear', '0410', '1995-01-01', 90000, 600, '2024-01-01', 50000)`;
    await sql`insert into leased_vehicles (id, name, list_price, drive, rate, vat, lease_start, opening_date)
      values (${ID2}, 'Bus', 3000000, 'verbrenner', 100, false, '1996-05-01', '2024-01-01')`;
    try {
      const jahre = await auswahl.jahreMitDaten(NOW);
      expect(jahre).toContain(2024);
      expect(jahre.filter((jahr) => jahr < 2000)).toEqual([]);
    } finally {
      await sql`delete from leased_vehicles where id = ${ID2}`;
      await sql`delete from assets where id = ${ID2}`;
    }
  });

  describe("Zeiträume mit unsinnigen Jahren", () => {
    it("ein geleastes Fahrzeug aus dem Jahr 9999 hält die übrigen Jahre nicht auf", async () => {
      // Leasing mit Privatnutzung gibt es nur mit dem Kalenderjahr als Wirtschaftsjahr
      await sql`update company set wirtschaftsjahr_beginn = 1`;
      await sql`insert into leased_vehicles (id, name, list_price, drive, rate, vat, lease_start) values (${ID2}, 'Tippfehler', 3000000, 'verbrenner', 100, false, '9999-05-01')`;
      try {
        expect(await auswahl.jahreMitDaten(NOW)).toEqual(expect.arrayContaining([2026, 9999]));
      } finally {
        await sql`delete from leased_vehicles where id = ${ID2}`;
        await sql`update company set wirtschaftsjahr_beginn = 7`;
      }
    });

    const vorher = async () => new Set(await auswahl.jahreMitDaten(NOW));

    it.each([
      ["über alle Zeiten", "1000-01-01", "9999-12-31", 2000],
      ["mit falschem Beginn", "0202-01-01", "2005-01-31", 2005],
      ["mit falschem Ende", "2005-01-01", "9999-12-31", 2005],
      ["ganz vor 2000", "1995-01-01", "1996-12-31", 1996],
      ["ganz in der Zukunft", "2040-01-01", "9999-12-31", 2040],
    ])("Angriff: ein Kontoauszug %s ergibt höchstens die Jahre von 2000 bis heute, fehlt aber nicht", async (_, von, bis, jahr) => {
      await sql`insert into bank_imports (id, bank_account_id, filename, sha256, format, added, skipped, period_from, period_to)
        values (${ID2}, ${ID}, 'auszug.xml', 'z', 'camt', 0, 0, ${von}, ${bis})`;
      try {
        const jahre = await vorher();
        expect(jahre.size).toBeLessThanOrEqual(30);
        expect(jahre).toContain(jahr);
        expect(Buffer.from((await archiv(jahr))["bank/importe.csv"]!).toString()).toContain("auszug.xml");
      } finally {
        await sql.begin(async (tx) => {
          await tx`set local session_replication_role = replica`;
          await tx`delete from bank_imports where id = ${ID2}`;
        });
      }
    });

    it("eine Anlage mit Erinnerungswert und ein geleastes Fahrzeug ohne Ende aus dem Jahr 202 auch nicht", async () => {
      await sql`insert into assets (id, name, kind, method, account, acquisition_date, cost, useful_life_months, memo_value)
        values (${ID2}, 'Tippfehler', 'sonstiges', 'linear', '0410', '0202-08-15', 90000, 36, true)`;
      await sql`insert into leased_vehicles (id, name, list_price, drive, rate, vat, lease_start) values (${ID2}, 'Tippfehler', 3000000, 'verbrenner', 100, false, '0203-05-01')`;
      try {
        const jahre = await vorher();
        expect(jahre.size).toBeLessThanOrEqual(35);
        // Das Jahr des Kaufs bleibt dabei: vollexport() nennt es, statt es zu schreiben (Wirtschaftsjahr ab Juli)
        expect(jahre).toContain(203);
        expect(jahre).not.toContain(202);
        expect(jahre).toContain(2005);
      } finally {
        await sql`delete from leased_vehicles where id = ${ID2}`;
        await sql`delete from assets where id = ${ID2}`;
      }
    });
  });
});
