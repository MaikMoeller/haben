import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Geprüfter Bilanzstart und EÜR-Wechsel (#418)", () => {
  let sql: postgres.Sql;
  let wechsel: typeof import("./index.ts");
  let ledger: typeof import("../buchhaltung/index.ts");
  const heute = "2028-03-01";
  beforeAll(async () => {
    sql = await setupTestDb();
    wechsel = await import("./index.ts");
    ledger = await import("../buchhaltung/index.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate accounting_transitions,year_closings,annual_submissions,bank_accounts,assets,cash_entries,journal_lines,journal_entries,company cascade`;
    await sql`insert into company(id,name,rechtsform,kontenrahmen) values(1,'Musterbetrieb','einzelunternehmen','SKR03')`;
  });
  const entwurf = (kind: "wechsel" | "direkt" = "wechsel") => wechsel.bilanzEntwurf({ year: 2027, kind }, heute);
  async function daten(kind: "wechsel" | "direkt" = "wechsel") {
    const e = await entwurf(kind);
    return { year: 2027, kind, stand: e.stand, balances: [{ account: "1200", saldo: 100_000 }], corrections: [], bestaetigt: true as const };
  }
  async function buchen(datum: string) {
    const { withActor } = await import("../../db/actor.ts");
    return withActor("test:Bilanzstart", async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date: datum,
        description: "Musterbuchung",
        sourceType: "manuell",
        sourceId: crypto.randomUUID(),
        lines: [
          { account: "1200", debit: 100_000, credit: 0, taxCode: null },
          { account: "8400", debit: 0, credit: 100_000, taxCode: null },
        ],
      }),
    );
  }
  async function euerVermerkt() {
    await sql`insert into annual_submissions(form,year,kind,ok,code,message,figures,request_xml,response_xml,server_response_xml)
      values('euer',2026,'vermerk',true,0,'Musterdaten','{}','','','')`;
  }
  it("lässt einen offenen Vorjahresstand als wiederholbaren Entwurf stehen", async () => {
    const e = await entwurf();
    expect(e.hindernisse.join(" ")).toMatch(/EÜR-Jahr 2026.*offen/);
    await expect(wechsel.bilanzFestschreiben("test", await daten(), heute)).rejects.toThrow(/EÜR-Jahr 2026.*offen/);
    expect(await sql`select * from accounting_transitions`).toHaveLength(0);
    expect(await sql`select bilanz_ab_jahr from company`).toEqual([{ bilanz_ab_jahr: null }]);
    await buchen("2026-12-01");
    expect((await entwurf()).stand).not.toBe(e.stand);
  });
  it("eine fehlgeschlagene EÜR-Übermittlung ersetzt keinen Abschluss", async () => {
    await sql`insert into annual_submissions(form,year,kind,ok,code,message,figures,request_xml,response_xml,server_response_xml)
      values('euer',2026,'send',false,1,'Abgewiesen','{}','','','')`;
    await expect(wechsel.bilanzFestschreiben("test", await daten(), heute)).rejects.toThrow(/offen/);
  });
  it.each(["vermerk", "sperre"] as const)("%s: übernimmt geprüfte Bestände und schützt das EÜR-Vorjahr", async (art) => {
    await buchen("2026-12-01");
    if (art === "vermerk") await euerVermerkt();
    else await sql`insert into year_closings(year) values(2026)`;
    const data = await daten();
    await wechsel.bilanzFestschreiben("test:Prüfer", data, heute);
    expect(await sql`select bilanz_ab_jahr,bilanz_einstieg from company`).toEqual([{ bilanz_ab_jahr: 2027, bilanz_einstieg: "wechsel" }]);
    const salden = await ledger.saldenliste(ledger.ledgerRange({ beginnMonat: 1 }, 2027));
    expect(salden.find((r) => r.account === "1200")).toMatchObject({ saldo: 100_000, eroeffnung: 100_000 });
    expect(salden.find((r) => r.account === "0881")).toMatchObject({ saldo: -100_000 });
    expect(salden.find((r) => r.account === "8400")).toBeUndefined();
    expect(await sql`select year from year_closings`).toEqual([{ year: 2026 }]);
    await expect(buchen("2026-12-31")).rejects.toThrow(/abgeschlossen/);
    expect(await sql`select actor from audit_log where table_name='accounting_transitions' and row_id=(select id::text from accounting_transitions)`).toEqual([
      { actor: "test:Prüfer" },
    ]);
    await expect(sql`update accounting_transitions set corrections='[]'`).rejects.toThrow();
    await expect(sql`delete from accounting_transitions`).rejects.toThrow();
    await expect(sql`truncate accounting_transitions`).rejects.toThrow();
  });
  it("direkter Bilanzstart benötigt keine erfundene EÜR und keinen Übergangsgewinn", async () => {
    const e = await entwurf("direkt");
    expect(e.hindernisse).toEqual([]);
    expect(e.corrections).toEqual([]);
    await wechsel.bilanzFestschreiben("test", await daten("direkt"), heute);
    expect(await wechsel.bilanzUebergangsgewinn(2027)).toBe(0);
    expect(await sql`select * from year_closings`).toHaveLength(0);
  });
  it("deutet frühere EÜR-Buchungen nicht durch einen direkten Start um", async () => {
    await buchen("2026-12-01");
    await expect(wechsel.bilanzFestschreiben("test", await daten("direkt"), heute)).rejects.toThrow(/frühere Buchungen/);
    expect(await sql`select * from accounting_transitions`).toHaveLength(0);
  });
  it.each(["wechsel", "direkt"] as const)("%s: schreibt nicht über Buchungen im ersten Bilanzjahr hinweg", async (kind) => {
    await euerVermerkt();
    await buchen("2027-02-01");
    await expect(wechsel.bilanzFestschreiben("test", await daten(kind), heute)).rejects.toThrow(/bereits Buchungen/);
  });
  it("lehnt einen veralteten Entwurf atomar ab", async () => {
    await euerVermerkt();
    const data = await daten();
    await buchen("2026-12-01");
    await expect(wechsel.bilanzFestschreiben("test", data, heute)).rejects.toThrow(/Stand.*geändert/);
    expect(await sql`select * from accounting_transitions`).toHaveLength(0);
    expect(await sql`select * from year_closings`).toHaveLength(0);
  });
  it("zwei gleichzeitige Bestätigungen erzeugen genau eine Eröffnung", async () => {
    await euerVermerkt();
    const data = await daten();
    const result = await Promise.allSettled([wechsel.bilanzFestschreiben("test:1", data, heute), wechsel.bilanzFestschreiben("test:2", data, heute)]);
    expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await sql`select id from accounting_transitions`).toHaveLength(1);
    expect(await sql`select id from journal_entries where source_type='eroeffnung'`).toHaveLength(1);
  });
  it.each(["0881", "1800", "9000", "8400"])("Konto %s darf keinen Eröffnungsbestand vortäuschen", async (account) => {
    const data = await daten("direkt");
    await expect(wechsel.bilanzFestschreiben("test", { ...data, balances: [{ account, saldo: 1 }] }, heute)).rejects.toThrow(/Eröffnungsbestand/);
    expect(await sql`select * from accounting_transitions`).toHaveLength(0);
  });
  it("kein negativer Kassenanfang", async () => {
    const data = await daten("direkt");
    await expect(wechsel.bilanzFestschreiben("test", { ...data, balances: [{ account: "1000", saldo: -1 }] }, heute)).rejects.toThrow(/Kasse/);
  });
  it("weist den Übergangsgewinn vollständig im Wechseljahr aus und verteilt ihn nicht", async () => {
    await euerVermerkt();
    const data = {
      ...(await daten()),
      corrections: [{ bezeichnung: "Warenbestand", betrag: 100_001, begruendung: "In der EÜR bereits als Wareneinkauf abgezogen." }],
    };
    await expect(wechsel.bilanzFestschreiben("test", { ...data, distributionYears: 3 } as typeof data, heute)).rejects.toThrow();
    await wechsel.bilanzFestschreiben("test", data, heute);
    expect(await Promise.all([2026, 2027, 2028, 2029, 2030].map((y) => wechsel.bilanzUebergangsgewinn(y)))).toEqual([0, 100_001, 0, 0, 0]);
  });
  it("weist eine Übergangskorrektur beim direkten Bilanzstart ab", async () => {
    const data = await daten("direkt");
    await expect(
      wechsel.bilanzFestschreiben(
        "test",
        { ...data, corrections: [{ bezeichnung: "Forderung", betrag: 100, begruendung: "Keine frühere EÜR vorhanden." }] },
        heute,
      ),
    ).rejects.toThrow(/keinen EÜR-Übergangsgewinn/);
  });
  it("Lesezugriff darf nicht festschreiben", async () => {
    const { runReadOnly } = await import("../../db/actor.ts");
    const data = await daten("direkt");
    await expect(runReadOnly(() => wechsel.bilanzFestschreiben("test", data, heute))).rejects.toThrow(/Lesezugriff/);
  });
  it("ein Bilanzstart ohne Bestände schützt trotzdem den Beginn der Bücher", async () => {
    const data = { ...(await daten("direkt")), balances: [] };
    await wechsel.bilanzFestschreiben("test", data, heute);
    expect(await sql`select opening_entry_id from accounting_transitions`).toEqual([{ opening_entry_id: null }]);
    await expect(buchen("2026-12-31")).rejects.toThrow(/Bücher beginnen/);
  });
  it("zählt die alte EÜR-Kasse nicht nochmals zur geprüften Eröffnung", async () => {
    const { createCashEntry, cashBook } = await import("../bank/index.ts");
    await createCashEntry("test", { kind: "einlage", date: "2026-12-01", amount: 30_000 }, heute);
    await euerVermerkt();
    const data = { ...(await daten()), balances: [{ account: "1000", saldo: 30_000 }] };
    await wechsel.bilanzFestschreiben("test", data, heute);
    expect(await cashBook(2026)).toMatchObject({ opening: 0, closing: 30_000 });
    expect(await cashBook(2027)).toMatchObject({ opening: 30_000, closing: 30_000 });
  });

  it("die festgeschriebene Übergangseröffnung lässt sich nicht unabhängig vom Verfahren stornieren", async () => {
    await wechsel.bilanzFestschreiben("test", await daten("direkt"), heute);
    const [row] = await sql`select opening_entry_id from accounting_transitions`;
    const { reverseManualEntry } = await import("../buchhaltung/manual.ts");
    await expect(reverseManualEntry("test", row!.opening_entry_id)).rejects.toThrow(/Gewinnermittlung/);
    await expect(sql`insert into journal_entries(date,description,source_type,source_id,kontenrahmen,reverses_id)
      values('2027-01-01','Unzulässiges isoliertes Storno','eroeffnung',gen_random_uuid(),'SKR03',${row!.opening_entry_id})`).rejects.toThrow(
      /Gewinnermittlung/,
    );
    expect(await sql`select id from journal_entries where reverses_id=${row!.opening_entry_id}`).toHaveLength(0);
  });

  it("ein festgeschriebener Einstieg hält Methode, Jahr und Kontenrahmen fest", async () => {
    await wechsel.bilanzFestschreiben("test", await daten("direkt"), heute);
    await expect(sql`update company set bilanz_ab_jahr=null,bilanz_einstieg=null`).rejects.toThrow(/festgeschrieben/);
    await expect(sql`update company set bilanz_ab_jahr=2028`).rejects.toThrow(/festgeschrieben/);
    await expect(sql`update company set bilanz_einstieg='wechsel'`).rejects.toThrow(/festgeschrieben/);
    await expect(sql`update company set kontenrahmen='SKR04'`).rejects.toThrow(/Kontenrahmen/);
    await sql`update company set name='Neuer Firmenname'`;
    expect(await sql`select name from company`).toEqual([{ name: "Neuer Firmenname" }]);
  });
  it("ein direkter Datenbankschalter ersetzt keine geprüfte Eröffnung", async () => {
    await expect(sql`update company set bilanz_ab_jahr=2027,bilanz_einstieg='direkt'`).rejects.toThrow(/geprüfte Eröffnung/);
    expect(await sql`select bilanz_ab_jahr from company`).toEqual([{ bilanz_ab_jahr: null }]);
  });
});
