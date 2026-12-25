import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { auszugImportieren, auszugZeile, lastschriftFirma } from "../auswertungen/test-lastschriften.ts";

/** Viele fällige Lastschriften auf einmal (#2636): 1.000 Rechnungen als Kopien einer festgeschriebenen */
describe.skipIf(!testDatabaseUrl)("Lastschriftdateien mit mehr als 500 Rechnungen (Postgres, #2636)", () => {
  let sql: postgres.Sql;
  let bank: typeof import("./index.ts");
  const actor = "test-user";
  const now = new Date("2026-11-09T08:00:00Z");
  let accountId: string;
  let ids: string[];
  let vorlageId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    const firma = await lastschriftFirma(
      sql,
      "SKR04",
      "ist",
      async () => {},
      () => [],
    );
    accountId = firma.accountId;
    vorlageId = firma.a.id;
    await kopien(vorlageId, 998);
    ids = (await bank.directDebitCandidates("2026-11-09")).map((c) => c.invoiceId);
  }, 60_000);

  /** Kopien samt Positionen und Steuerzeilen, mit eigener Nummer */
  async function kopien(invoiceId: string, anzahl: number, aenderung: Record<string, string> = {}, praefix = "K") {
    await sql.begin(async (tx) => {
      // Kopien ohne Trigger: Festgeschriebenes nimmt sonst keine Positionen mehr an
      await tx`set local session_replication_role = replica`;
      await tx`create temporary table neu on commit drop as
        select gen_random_uuid() as id, n from generate_series(1, ${anzahl}::int) n`;
      await tx`insert into invoices
        select (jsonb_populate_record(i, jsonb_build_object('id', neu.id, 'number', ${praefix}::text || '-' || lpad(neu.n::text, 4, '0'),
                'number_year', null, 'number_counter', null) || ${JSON.stringify(aenderung)}::text::jsonb)).*
        from invoices i, neu where i.id = ${invoiceId}`;
      for (const tabelle of ["invoice_lines", "invoice_taxes"]) {
        await tx.unsafe(
          `insert into ${tabelle}
           select (jsonb_populate_record(z, jsonb_build_object('id', gen_random_uuid(), 'invoice_id', neu.id))).*
           from ${tabelle} z, neu where z.invoice_id = $1`,
          [invoiceId],
        );
      }
    });
  }

  const erzeugen = (invoiceIds: string[]) => bank.createDirectDebitFile(actor, { bankAccountId: accountId, invoiceIds }, now);

  async function sammler() {
    const rows = await sql`select direct_debit_id, payment_info_id, count(*)::int as anzahl, sum(amount)::int as summe
      from sepa_direct_debit_items group by 1, 2 order by summe desc, payment_info_id`;
    return rows as unknown as { direct_debit_id: string; payment_info_id: string; anzahl: number; summe: number }[];
  }

  it("verteilt 1.000 Rechnungen auf Dateien mit höchstens 500 und zieht jede genau einmal ein", async () => {
    expect(ids).toHaveLength(1000);
    const files = await erzeugen(ids);
    expect(files).toHaveLength(2);
    let anzahl = 0;
    for (const file of files) {
      const { xml } = (await bank.directDebitFile(file.id))!;
      const inDatei = xml.match(/<DrctDbtTxInf>/g)!.length;
      expect(inDatei).toBeLessThanOrEqual(500);
      expect(xml).toContain(`<GrpHdr><MsgId>${file.filename.replace(".xml", "")}</MsgId>`);
      expect(xml).toContain(`<NbOfTxs>${inDatei}</NbOfTxs>`);
      anzahl += inDatei;
    }
    expect(anzahl).toBe(1000);
    const [{ doppelt }] = (await sql`select count(*) - count(distinct invoice_id) as doppelt from sepa_direct_debit_items`) as [{ doppelt: string }];
    expect(Number(doppelt)).toBe(0);
    // Nur die erste Lastschrift auf das neue Mandat ist FRST, auch über Dateigrenzen
    const [{ erst }] = (await sql`select count(*)::int as erst from sepa_direct_debit_items where sequence = 'FRST'`) as [{ erst: number }];
    expect(erst).toBe(1);
    expect(await bank.directDebitCandidates("2026-11-09")).toEqual([]);
  }, 60_000);

  it("nimmt 1.000 Rechnungen in einem Aufruf an, mehr als 10.000 nicht", () => {
    const eingabe = (n: number) => ({
      bankAccountId: accountId,
      invoiceIds: Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`),
    });
    expect(bank.directDebitFileSchema.safeParse(eingabe(1_000)).success).toBe(true);
    expect(bank.directDebitFileSchema.safeParse(eingabe(10_000)).success).toBe(true);
    expect(bank.directDebitFileSchema.safeParse(eingabe(10_001)).success).toBe(false);
  });

  it("zieht bei zwei gleichzeitigen Aufrufen nichts doppelt ein und nennt den Grund nur einmal", async () => {
    const results = await Promise.allSettled([erzeugen(ids), erzeugen(ids)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const abgelehnt = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((abgelehnt.reason as Error).message).toBe("Eine gewählte Rechnung ist nicht mehr offen oder schon eingereicht.");
    const [{ n }] = (await sql`select count(*)::int as n from sepa_direct_debit_items`) as [{ n: number }];
    expect(n).toBe(1000);
  }, 60_000);

  it("legt Basis- und Firmenlastschriften in getrennte Dateien", async () => {
    const [{ contact_id, id }] = (await sql`select contact_id, id from invoices order by number limit 1`) as [{ contact_id: string; id: string }];
    const mandates = await import("../stammdaten/index.ts");
    const firmen = await mandates.createMandate(
      actor,
      contact_id,
      {
        reference: "KD-1042-B2B",
        signedOn: "2026-10-01",
        scheme: "B2B",
        firstSequence: "FRST",
        debtorName: "Nordwerk Software GmbH",
        debtorIban: "DE02120300000000202051",
      },
      "2026-11-09",
    );
    await kopien(id, 2, { sepa_mandate_id: firmen }, "B");
    const files = await erzeugen((await bank.directDebitCandidates("2026-11-09")).filter((c) => /^[BK]-000[12]$/.test(c.number)).map((c) => c.invoiceId));
    const verfahren = await Promise.all(
      files.map(async (f) => [...new Set((await bank.directDebitFile(f.id))!.xml.match(/<LclInstrm><Cd>\w+<\/Cd>/g))].join()),
    );
    expect(verfahren.sort()).toEqual(["<LclInstrm><Cd>B2B</Cd>", "<LclInstrm><Cd>CORE</Cd>"]);
  }, 60_000);

  it("ordnet im Bankabgleich die Gutschriften aller Dateien vollständig zu", async () => {
    // Zwei Dateien ohne Erstlastschrift: sie bildete allein einen Sammler. Gleiche Summen prüft der Test in core.
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update sepa_mandates set first_sequence = 'RCUR'`;
    });
    const gleich = (await bank.directDebitCandidates("2026-11-09")).filter((c) => c.open === 29_750).map((c) => c.invoiceId);
    await erzeugen(gleich.slice(0, 502));
    const teile = await sammler();
    expect(teile.map((t) => t.summe)).toEqual([500 * 29_750, 2 * 29_750]);
    const euro = (cent: number) => (cent / 100).toFixed(2).replace(".", ",");
    await auszugImportieren(teile.map((t) => auszugZeile("16.11.26", `SAMMLER ${t.payment_info_id}`, euro(t.summe), true)));
    for (const t of teile) {
      const [tx] = await sql`select id from bank_transactions where purpose like ${`%${t.payment_info_id}%`}`;
      await bank.allocateDirectDebitBatch(actor, tx!.id as string);
      const [{ fremd }] = (await sql`select count(*)::int as fremd from allocations a
        where a.transaction_id = ${tx!.id} and a.invoice_id not in
          (select invoice_id from sepa_direct_debit_items where payment_info_id = ${t.payment_info_id})`) as [{ fremd: number }];
      expect(fremd).toBe(0);
    }
    const [{ offen }] = (await sql`select count(*)::int as offen from sepa_direct_debit_items i join invoices r on r.id = i.invoice_id
      where r.gross <> coalesce((select sum(amount) from allocations a where a.invoice_id = r.id), 0)`) as [{ offen: number }];
    expect(offen).toBe(0);
  }, 180_000);
});
