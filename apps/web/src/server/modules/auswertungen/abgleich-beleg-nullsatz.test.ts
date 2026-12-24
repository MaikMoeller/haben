import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, draftInput, firma, umgebung, umsatz, type Zeile } from "./test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/*
 * Abgleich „Rechnung gegen Buchung“ (abgleich-beleg.ts) für Positionen regulär zu 0 % (#3407). Ihr Netto steht auf
 * 8290/4290 mit dem Schlüssel USt0; ohne USt0 in ERLOES_SCHLUESSEL fiele jede solche Rechnung als abweichendes Netto auf.
 * Nach Storno oder Korrektur einer bezahlten Rechnung trägt die Buchung „Umsatzsteuer bis zur Rückzahlung“ für den Anteil
 * ohne Steuer eine Zeile ohne Betrag auf den Forderungen; sie bleibt trotzdem eine reine Steuerumbuchung (#3908).
 */
const GEMISCHT: Zeile[] = [
  { netto: 100_000, satz: 1900 },
  { netto: 50_000, satz: 0 },
];
const NUR_NULL: Zeile[] = [{ netto: 50_000, satz: 0 }];
const STEUERFREI = { taxTreatment: "steuerfrei", exemptionReason: "Steuerfrei nach § 4 Nr. 21 UStG" } as const;

const NETTO = "Rechnung 2026-001: Netto";

describe.skipIf(!testDatabaseUrl)("Abgleich Rechnung gegen Buchung zu 0 % (Postgres, #3407, #3908)", () => {
  const u = umgebung();

  async function rechnung(zeilen: Zeile[], angaben: { serviceFrom?: string; correctsId?: string } & Partial<typeof STEUERFREI> = {}) {
    const { correctsId, serviceFrom, ...rest } = angaben;
    const draft = await u.invoices.createDraft(
      actor,
      { ...draftInput(u, zeilen, {}), serviceFrom: serviceFrom ?? null, ...rest },
      correctsId ? { kind: "korrektur", correctsId } : {},
    );
    return (await u.invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand, { nullsatz: true })).id;
  }

  async function zahle(invoiceId: string, amount: number, datum: string) {
    await u.bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(u, amount, datum), invoiceId, amount });
  }

  /** Abweichungen im ganzen Abgleich des Jahres oder nur zwischen Rechnung und Buchung: Posten, Journal, Rechnung */
  async function genannt(bereich?: "beleg") {
    const { abgleichJahr, abweichungen } = await import("./abgleich.ts");
    const { zeilen } = await abgleichJahr(2026, "2026-11-15");
    return abweichungen(zeilen.filter((z) => !bereich || z.bereich === bereich)).map((z) => [z.posten, z.journal, z.quelle]);
  }

  /** Bemessungsgrundlagen der Zeilen ohne Betrag auf den Forderungen, die nur die Steuerumbuchung bucht */
  async function meldezeilen() {
    const zeilen = await u.sql<{ basis: number }[]>`
      select l.basis::int as basis from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_type = 'invoice' and l.account = ${ACCOUNTS[u.kr].forderungen} and l.debit = 0 and l.credit = 0 order by e.date`;
    return zeilen.map((z) => z.basis);
  }

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)("%s/%s: Photovoltaik zu 0 % ohne Abweichung zwischen Rechnung und Buchung", async (kontenrahmen, versteuerung) => {
    await firma(u, { kontenrahmen, versteuerung });
    await rechnung([{ netto: 1_450_099, satz: 0 }]);
    // Gebucht ist wirklich etwas: das Netto auf „Erlöse 0 % USt“
    const [netto] = await u.sql`select sum(credit - debit)::bigint as betrag from journal_lines where tax_code = 'USt0'`;
    expect(Number(netto!.betrag)).toBe(1_450_099);
    expect(await genannt("beleg")).toEqual([]);
  });

  describe.each(["SKR03", "SKR04"] as const)("%s, Soll: bezahlt, danach gemindert und erstattet, ohne Abweichung", (kontenrahmen) => {
    it.each([
      ["19 % und 0 %", GEMISCHT, {}, 169_000],
      ["nur 0 %", NUR_NULL, {}, 50_000],
      ["steuerfrei", NUR_NULL, STEUERFREI, 50_000],
    ] as const)("Storno, %s", async (_, zeilen, angaben, brutto) => {
      await firma(u, { kontenrahmen, versteuerung: "soll" });
      const id = await rechnung([...zeilen], angaben);
      await zahle(id, brutto, "2026-10-05");
      const storno = await u.invoices.cancelInvoice(actor, id, "2026-10-10");
      expect(await genannt(), "storniert").toEqual([]);
      await zahle(storno.id, -brutto, "2026-10-12");
      expect(await genannt(), "erstattet").toEqual([]);
      expect(await meldezeilen()).toEqual([50_000, -50_000]);
    });

    it("Korrektur nur der Position zu 0 % neben 19 %", async () => {
      await firma(u, { kontenrahmen, versteuerung: "soll" });
      const id = await rechnung(GEMISCHT);
      await zahle(id, 169_000, "2026-10-05");
      const korrektur = await rechnung([{ netto: -20_000, satz: 0 }], { correctsId: id });
      expect(await genannt(), "korrigiert").toEqual([]);
      await zahle(korrektur, -20_000, "2026-10-12");
      expect(await genannt(), "erstattet").toEqual([]);
      expect(await meldezeilen()).toEqual([20_000, -20_000]);
    });
  });

  it.each([
    // Bei Ist bucht erst die Rückzahlung die Steuer zurück, es gibt keine Umbuchung
    ["SKR03", "ist", "ohne Leistungsdatum", undefined, null],
    // Mit Leistungsdatum bucht der Anzahlungsplan die Steuer; „Rechnung gegen Buchung“ lässt solche Rechnungen aus
    ["SKR04", "soll", "mit Leistungsdatum", "2026-09-01", "deferred"],
  ] as const)("%s/%s, %s: Storno und Erstattung zu 19 % und 0 % weiter ohne Abweichung", async (kontenrahmen, versteuerung, _, serviceFrom, verfahren) => {
    await firma(u, { kontenrahmen, versteuerung });
    const id = await rechnung(GEMISCHT, { serviceFrom });
    await zahle(id, 169_000, "2026-10-05");
    const storno = await u.invoices.cancelInvoice(actor, id, "2026-10-10");
    expect(await genannt(), "storniert").toEqual([]);
    await zahle(storno.id, -169_000, "2026-10-12");
    expect(await genannt(), "erstattet").toEqual([]);
    const [invoice] = await u.sql`select advance_accounting from invoices where id = ${id}`;
    expect(invoice!.advance_accounting).toBe(verfahren);
  });

  /** Ändert mit abgeschalteten Triggern, wie jemand mit vollem Datenbankzugriff */
  async function verfaelsche(change: (tx: postgres.TransactionSql) => Promise<unknown>) {
    await u.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await change(tx);
    });
  }

  /** Bezahlte und stornierte Rechnung bei Soll: ihre Buchung und die Steuerumbuchung dazu */
  async function storniert(kontenrahmen: "SKR03" | "SKR04", zeilen: Zeile[], brutto: number) {
    await firma(u, { kontenrahmen, versteuerung: "soll" });
    const id = await rechnung(zeilen);
    await zahle(id, brutto, "2026-10-05");
    await u.invoices.cancelInvoice(actor, id, "2026-10-10");
    const eintraege = await u.sql<{ id: string }[]>`
      select id from journal_entries where source_type = 'invoice' and source_id = ${id} order by date`;
    expect(eintraege).toHaveLength(2);
    return { buchung: eintraege[0]!.id, umbuchung: eintraege[1]!.id };
  }

  it.each(["SKR03", "SKR04"] as const)("%s: meldet verfälschte Buchungen einer stornierten Rechnung mit 19 % und 0 % weiter", async (kontenrahmen) => {
    const { buchung, umbuchung } = await storniert(kontenrahmen, GEMISCHT, 169_000);
    await verfaelsche((tx) => tx`update journal_lines set credit = credit - 10000 where entry_id = ${buchung} and tax_code = 'USt0'`);
    expect(await genannt("beleg"), "Erlös zu 0 % verringert").toEqual([[NETTO, 140_000, 150_000]]);

    // Nur die Steuer der Rechnung trägt noch einen Betrag
    await verfaelsche((tx) => tx`update journal_lines set debit = 0, credit = 0 where entry_id = ${buchung} and credit <> 19000`);
    expect(await genannt("beleg"), "Erlöse ohne Betrag").toEqual([[NETTO, 0, 150_000]]);

    // Eine Umbuchung, die auf den Forderungen doch einen Betrag bucht, ist keine mehr
    await verfaelsche((tx) => tx`update journal_lines set debit = 10000 where entry_id = ${umbuchung} and tax_code = 'USt0'`);
    expect(await genannt("beleg"), "Umbuchung mit Betrag im Soll der Forderungen").toContainEqual([NETTO, -10_000, 150_000]);
    await verfaelsche((tx) => tx`update journal_lines set debit = 0, credit = 10000 where entry_id = ${umbuchung} and tax_code = 'USt0'`);
    expect(await genannt("beleg"), "Umbuchung mit Betrag im Haben der Forderungen").toContainEqual([NETTO, 10_000, 150_000]);
  });

  it.each(["SKR03", "SKR04"] as const)("%s: meldet die Buchung einer stornierten Rechnung nur zu 0 % ohne ihre Beträge", async (kontenrahmen) => {
    const { buchung } = await storniert(kontenrahmen, NUR_NULL, 50_000);
    const { forderungen } = ACCOUNTS[kontenrahmen];
    const fehlt = [[NETTO, 0, 50_000]];
    await verfaelsche((tx) => tx`update journal_lines set debit = 0, credit = 0 where entry_id = ${buchung}`);
    expect(await genannt("beleg"), "ohne Betrag").toEqual(fehlt);

    // Zeilen ohne Betrag gibt es in einer Umbuchung nur auf den Forderungen, und nur mit Bemessungsgrundlage
    await verfaelsche((tx) => tx`update journal_lines set basis = 50000 where entry_id = ${buchung}`);
    expect(await genannt("beleg"), "ohne Betrag, mit Bemessungsgrundlage").toEqual(fehlt);
    await verfaelsche((tx) => tx`delete from journal_lines where entry_id = ${buchung} and account <> ${forderungen}`);
    await verfaelsche((tx) => tx`update journal_lines set basis = null where entry_id = ${buchung}`);
    expect(await genannt("beleg"), "nur die Forderung ohne Betrag").toEqual(fehlt);

    await verfaelsche((tx) => tx`delete from journal_lines where entry_id = ${buchung}`);
    expect(await genannt("beleg"), "ohne Zeilen").toEqual(fehlt);
  });
});
