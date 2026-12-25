import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Beleg und Eigenbeleg zu Einlage, Entnahme und Geldtransit der Kasse (#3377) */

describe.skipIf(!testDatabaseUrl)("Belege zur Kassenzeile (Postgres, #3377)", () => {
  let cash: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const today = "2026-10-04";
  const pdf = (text: string, filename = "Automatenbeleg.pdf") => ({ filename, bytes: new TextEncoder().encode(`%PDF-1.4\n${text}\n%%EOF`) });
  const foto = { filename: "beleg.jpg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) };
  const einlage = { kind: "einlage", date: "2026-10-01", amount: 50_000 } as const;
  const dateien = async () => (await cash.cashBook(2026)).entries.map((e) => e.files.map((f) => f.filename));

  /** Führt `work` aus, während eine andere Transaktion die Sperre hält; true, wenn es darauf wartet */
  async function wartet(sperre: (tx: postgres.TransactionSql) => Promise<unknown>, work: () => Promise<unknown>): Promise<boolean> {
    let ergebnis: Promise<unknown> = Promise.resolve();
    const offen = await sql.begin(async (tx) => {
      await sperre(tx);
      ergebnis = work();
      return Promise.race([ergebnis.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 500))]);
    });
    await ergebnis;
    return offen;
  }

  beforeAll(async () => {
    sql = await setupTestDb();
    cash = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate cash_entry_files, cash_entries, journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'SKR03')`;
  });

  it.each(["einlage", "entnahme", "abhebung", "einzahlung"] as const)(
    "%s: Datei beim Eintragen und später, die versiegelte Zeile bleibt gleich",
    async (kind) => {
      await cash.createCashEntry(actor, einlage, today);
      const { id } = await cash.createCashEntry(actor, { kind, date: "2026-10-02", amount: 10_000 }, today, pdf("sofort"));
      const zeile = () => sql`select * from cash_entries where id = ${id}`;
      const siegel = () => sql`select * from seals where row_id = ${id}`;
      const [vorher, siegelVorher] = [await zeile(), await siegel()];
      expect(siegelVorher).toHaveLength(1);
      await cash.addCashEntryFile(actor, id, foto);
      expect(await dateien()).toEqual([[], ["Automatenbeleg.pdf", "beleg.jpg"]]);
      expect(await zeile()).toEqual(vorher);
      expect(await siegel()).toEqual(siegelVorher);
    },
  );

  it("legt die Datei mit Prüfsumme und Typ ab, protokolliert sie und lässt sie nicht ersetzen oder löschen", async () => {
    const { id } = await cash.createCashEntry(actor, einlage, today);
    await cash.addCashEntryFile(actor, id, { ...foto, filename: "../ordner/beleg.jpg" });
    const [zeile] = await sql`select * from cash_entry_files`;
    const { sha256Of, loadFile } = await import("../../storage.ts");
    expect(zeile).toMatchObject({
      cash_entry_id: id,
      filename: "beleg.jpg",
      sha256: sha256Of(foto.bytes),
      mime_type: "image/jpeg",
      size: foto.bytes.byteLength,
    });
    expect(new Uint8Array(await loadFile(zeile!.sha256))).toEqual(foto.bytes);
    expect(await cash.cashEntryFile(zeile!.id)).toEqual({ filename: "beleg.jpg", sha256: zeile!.sha256, mimeType: "image/jpeg" });
    expect(await sql`select actor from audit_log where table_name = 'cash_entry_files' and row_id = ${zeile!.id}`).toMatchObject([{ actor }]);
    await expect(sql`update cash_entry_files set filename = 'anders.jpg'`).rejects.toThrow();
    await expect(sql`delete from cash_entry_files`).rejects.toThrow();
    await expect(sql`truncate cash_entry_files`).rejects.toThrow();
  });

  it("lehnt dieselbe Datei an derselben Zeile, andere Formate und leere Dateien ab", async () => {
    const { id } = await cash.createCashEntry(actor, einlage, today, pdf("a"));
    await expect(cash.addCashEntryFile(actor, id, pdf("a", "anderer-name.pdf"))).rejects.toThrow(/hängt schon/);
    await expect(cash.addCashEntryFile(actor, id, { filename: "x.svg", bytes: new TextEncoder().encode("<svg onload='x'/>") })).rejects.toThrow(
      /PDF, JPEG und PNG/,
    );
    await expect(cash.addCashEntryFile(actor, id, { filename: "x.pdf", bytes: new Uint8Array() })).rejects.toThrow(/leer/);
    expect(await dateien()).toEqual([["Automatenbeleg.pdf"]]);
  });

  it("mit unzulässiger Datei entsteht auch keine Kassenzeile", async () => {
    await expect(cash.createCashEntry(actor, einlage, today, { filename: "x.txt", bytes: new TextEncoder().encode("Text") })).rejects.toThrow(
      /PDF, JPEG und PNG/,
    );
    expect(await sql`select id from cash_entries`).toHaveLength(0);
  });

  it("nimmt nach dem Storno nichts mehr an, auch nicht an der Gegenzeile; Angehängtes bleibt", async () => {
    const { id } = await cash.createCashEntry(actor, einlage, today, pdf("a"));
    const storno = await cash.reverseCashEntry(actor, id, today);
    for (const zeile of [id, storno.id]) {
      await expect(cash.addCashEntryFile(actor, zeile, foto)).rejects.toThrow(/nicht storniert/);
      expect(await cash.cashVoucherFile(zeile, today)).toBeNull();
    }
    expect(await dateien()).toEqual([["Automatenbeleg.pdf"], []]);
  });

  it("nur Einlage, Entnahme, Abhebung und Einzahlung nehmen eine Datei und haben einen Eigenbeleg", async () => {
    const { id } = await cash.createCashIncome(
      actor,
      { date: "2026-10-01", amount: 1_070, text: "Buchstand", steuer: { behandlung: "regulaer", steuersatz: 700 } },
      today,
    );
    await expect(cash.addCashEntryFile(actor, id, foto)).rejects.toThrow(/Einlage, Entnahme/);
    await expect(cash.addCashEntryFile(actor, crypto.randomUUID(), foto)).rejects.toThrow(/Einlage, Entnahme/);
    expect(await cash.cashVoucherFile(id, today)).toBeNull();
    expect(await cash.cashVoucherFile(crypto.randomUUID(), today)).toBeNull();
  });

  it("Eigenbeleg: PDF mit Nummer und Betrieb im Namen", async () => {
    const { id } = await cash.createCashEntry(actor, einlage, today);
    const beleg = await cash.cashVoucherFile(id, today);
    expect(beleg?.filename).toBe("Eigenbeleg-Kasse-1-Testfirma.pdf");
    expect(Buffer.from(beleg!.pdf.slice(0, 5)).toString()).toBe("%PDF-");
  });

  it("Eigenbeleg: Angaben der Zeile, ohne eingegebenen Text bleibt der Anlass frei", async () => {
    const { cashVoucher } = await import("./cash-files.ts");
    await cash.createCashEntry(actor, { ...einlage, text: "Wechselgeld" }, today);
    const { id } = await cash.createCashEntry(actor, { kind: "entnahme", date: "2026-10-02", amount: 8_000 }, today);
    const [ersteZeile] = await sql`select id from cash_entries where number = 1`;
    const [erfasst] = await sql`select (created_at at time zone 'Europe/Berlin')::date::text as tag from cash_entries where id = ${id}`;
    expect(await cashVoucher(ersteZeile!.id, today)).toMatchObject({ number: 1, label: "Einlage", amount: 50_000, reason: "Wechselgeld" });
    expect(await cashVoucher(id, today)).toEqual({
      firma: { name: "Testfirma", strasse: "Musterstraße 1", plz: "93047", ort: "Regensburg" },
      number: 2,
      date: "2026-10-02",
      recordedOn: erfasst!.tag,
      label: "Entnahme",
      amount: -8_000,
      reason: "",
      partner: "",
      stand: today,
    });
  });

  it("Eigenbeleg der GmbH: nennt die Art wie das Kassenbuch", async () => {
    const { cashVoucher } = await import("./cash-files.ts");
    await sql`update company set rechtsform = 'gmbh'`;
    const { id } = await cash.createCashEntry(actor, einlage, today);
    expect(await cashVoucher(id, today)).toMatchObject({ label: "Vom Gesellschafter", reason: "", partner: "" });
  });

  it("Eigenbeleg der GbR: nennt den Gesellschafter", async () => {
    const { cashVoucher } = await import("./cash-files.ts");
    await sql`update company set rechtsform = 'gbr'`;
    await sql`insert into gbr_partners (id, name) values (1, 'Testperson A'), (2, 'Testperson B') on conflict do nothing`;
    const { id } = await cash.createCashEntry(actor, { ...einlage, partnerNumber: 2 }, today);
    expect(await cashVoucher(id, today)).toMatchObject({ label: "Einlage", partner: "2 Testperson B" });
  });

  it("Kassenbuch: CSV nennt, ob in Haben ein Beleg liegt", async () => {
    await cash.createCashEntry(actor, einlage, today, foto);
    await cash.createCashEntry(actor, { kind: "entnahme", date: "2026-10-02", amount: 1_000 }, today);
    await cash.createCashIncome(actor, { date: "2026-10-03", amount: 1_070, text: "Stand", steuer: { behandlung: "regulaer", steuersatz: 700 } }, today);
    const [kopf, , ...zeilen] = (await cash.cashBookCsv(2026)).trim().split("\r\n");
    const spalte = kopf!.split(";").indexOf('"Beleg in Haben"');
    expect(zeilen.map((z) => z.split(";")[spalte])).toEqual(['"ja"', '"nein"', '""']);
  });

  it("Jahresarchiv: Dateien liegen unter der laufenden Nummer, eine unlesbare hält es nicht auf", async () => {
    const { bookingFiles } = await import("../archiv/export-bookings.ts");
    await cash.createCashEntry(actor, { ...einlage, date: "2025-12-30" }, today, pdf("Vorjahr"));
    const { id } = await cash.createCashEntry(actor, einlage, today, pdf("a", "Beleg Müller.pdf"));
    await cash.addCashEntryFile(actor, id, pdf("b", "Beleg Müller.pdf"));
    await cash.addCashEntryFile(actor, id, foto);
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test', true)`;
      await tx`insert into cash_entry_files (cash_entry_id, filename, sha256, mime_type, size) values (${id}, 'weg.pdf', ${"0".repeat(64)}, 'application/pdf', 1)`;
    });
    const probleme: string[] = [];
    const archiv = new Map<string, Uint8Array>();
    for await (const f of bookingFiles(2026, false, probleme, today)) archiv.set(f.path, f.content as Uint8Array);
    expect([...archiv.keys()].filter((p) => p.startsWith("kasse/belege/"))).toEqual([
      "kasse/belege/2/Beleg-Mueller.pdf",
      "kasse/belege/2/Beleg-Mueller-2.pdf",
      "kasse/belege/2/beleg.jpg",
    ]);
    expect(archiv.get("kasse/belege/2/beleg.jpg")).toEqual(foto.bytes);
    expect(probleme).toEqual(["Kasse Nr. 2: Datei weg.pdf nicht lesbar."]);
  });

  it("Jahresarchiv: ein Name ohne Endung behält seinen Text nach dem letzten Punkt", async () => {
    const { bookingFiles } = await import("../archiv/export-bookings.ts");
    await cash.createCashEntry(actor, einlage, today, pdf("d", "Einzahlung 12.10.2026"));
    const pfade: string[] = [];
    for await (const f of bookingFiles(2026, false, [], today)) pfade.push(f.path);
    expect(pfade).toContain("kasse/belege/1/Einzahlung-12.10.2026.pdf");
  });

  it("Anhängen wartet auf die Sperre der Kasse, die auch der Storno nimmt", async () => {
    const { id } = await cash.createCashEntry(actor, einlage, today);
    expect(
      await wartet(
        (tx) => tx`select pg_advisory_xact_lock(hashtext('haben.kasse'))`,
        () => cash.addCashEntryFile(actor, id, pdf("a")),
      ),
    ).toBe(true);
  });

  it("Ablegen wartet auf das Löschen derselben Datei, sonst zeigt die Zeile auf eine gelöschte", async () => {
    const { sha256Of } = await import("../../storage.ts");
    const { id } = await cash.createCashEntry(actor, einlage, today);
    const schluessel = `haben-datei:${sha256Of(pdf("a").bytes)}`;
    expect(
      await wartet(
        (tx) => tx`select pg_advisory_xact_lock(hashtextextended(${schluessel}, 0))`,
        () => cash.addCashEntryFile(actor, id, pdf("a")),
      ),
    ).toBe(true);
  });

  it("Kassenbuch: bar bezahlter Beleg, seine Gegenzeile und eine Rechnung zählen als „Beleg in Haben“", async () => {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      const [d] = await tx`insert into documents (sha256, filename, mime_type, size) values (${"a".repeat(64)}, 'd.pdf', 'application/pdf', 1) returning id`;
      const [k] = await tx`insert into contacts (name) values ('Kunde') returning id`;
      const [r] =
        await tx`insert into invoices (contact_id, issue_date, due_date, net, tax, gross) values (${k!.id}, '2026-10-01', '2026-10-01', 100, 0, 100) returning id`;
      const [b] =
        await tx`insert into cash_entries (number, date, amount, kind, text, document_id) values (1, '2026-10-02', -10, 'beleg', 'B', ${d!.id}) returning id`;
      await tx`insert into cash_entries (number, date, amount, kind, text, reverses_id) values (2, '2026-10-03', 10, 'beleg', 'S', ${b!.id})`;
      await tx`insert into cash_entries (number, date, amount, kind, text, invoice_id) values (3, '2026-10-04', 100, 'rechnung', 'R', ${r!.id})`;
    });
    const zeilen = (await cash.cashBookCsv(2026)).trim().split("\r\n").slice(2);
    expect(zeilen.map((z) => z.split(";").at(-1))).toEqual(['"ja"', '"ja"', '"ja"']);
  });
});
