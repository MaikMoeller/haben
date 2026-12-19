import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * KOST1 an den Steuerzeilen von Zahlungen und Ausbuchungen auf eine Rechnung (#484, 2a-2): Zahlung (Bank und Kasse), Aufheben,
 * Kursdifferenz, Skonto und Forderungsausfall teilen Steuer und Bemessungsgrundlage nach den Erlösen der Rechnung je KOST1.
 * Die Summen je Konto und Steuerschlüssel sind dieselben wie ohne KOST1; ist die Rechnung bei Ist ganz bezahlt, steht
 * „Umsatzsteuer nicht fällig“ je KOST1 auf 0.
 */

type Profil = { kr: "SKR03" | "SKR04"; versteuerung: "ist" | "soll" };

describe.skipIf(!testDatabaseUrl)("KOST1 an Folgebuchungen auf Rechnungen (Postgres, #484)", () => {
  let bank: typeof import("./index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let kostenstellen: typeof import("../kostenstellen/index.ts");
  let sql: postgres.Sql;
  const actor = "zahlung-kost1";
  const iban = "DE89370400440532013000";
  let lauf = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    invoices = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    kostenstellen = await import("../kostenstellen/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(p: Profil) {
    await leeren(sql)`truncate seals, audit_log, company, invoices, invoice_number_counters, contacts, journal_entries,
      allocations, write_offs, bank_transactions, bank_imports, bank_accounts, cash_entries, cost_centers cascade`;
    await sql`insert into company (id, name, rechtsform, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, kontenrahmen, versteuerung)
      values (1, 'Testfirma', 'einzelunternehmen', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '0941 1', '198/113/10010', 'DE123456789', 'BY', ${iban},
              ${p.kr}, ${p.versteuerung})`;
  }

  async function umsatz(datum: string, zweck: string, betrag: string) {
    const [tag, monat, jahr] = datum.split(".");
    const csv =
      `"Girokonto";"${iban}"\n\n` +
      `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n` +
      `"${datum}";"${datum}";"Gebucht";"Nordwerk Software GmbH";"Testfirma";"${zweck}";"Überweisung";"DE02120300000000202051";"${betrag}";"";"";""\n`;
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(csv), filename: `${++lauf}-${tag}${monat}${jahr}.csv` }, null);
    return (await sql`select id from bank_transactions where purpose = ${zweck}`)[0]!.id as string;
  }

  /**
   * Rechnung: 19 % mit 60 € auf A und 40 € auf B, 7 % mit 10 € auf A, 0 % mit 5 € auf A und 5 € auf B; brutto 139,70 €.
   * Ohne `mitKost` dieselben Positionen ohne KOST1 (die Gegenprobe).
   */
  async function rechnung(mitKost: boolean, extra: Record<string, unknown> = {}, nurNullProzent = false) {
    const contact = await stammdaten.createContact(actor, {
      kundennummer: "",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "rechnung@nordwerk.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const a = mitKost ? await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "KOST_A", name: "A" }) : undefined;
    const b = mitKost ? await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "KOST_B", name: "B" }) : undefined;
    const zeile = (taxRate: number, preis: number, kost1Id?: string) => ({
      description: `Leistung ${taxRate}`,
      quantity: 1000,
      unit: "Psch.",
      unitPrice: preis,
      taxRate,
      ...(kost1Id ? { kost1Id } : {}),
    });
    const lines = nurNullProzent
      ? [zeile(0, 50_000, a), zeile(0, 50_000, b)]
      : [zeile(1900, 6_000, a), zeile(1900, 4_000, b), zeile(700, 1_000, a), zeile(0, 500, a), zeile(0, 500, b)];
    const draft = await invoices.createDraft(actor, {
      contactId: contact.id,
      issueDate: "2026-09-25",
      serviceFrom: "2026-09-25",
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines,
      ...extra,
    } as never);
    return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  /** Summe je Konto und Steuerschlüssel über Soll, Haben und Bemessungsgrundlage (ohne Zeilen, die sich ganz aufheben) */
  async function summen() {
    const rows = await sql<{ account: string; tax_code: string | null; debit: number; credit: number; basis: number }[]>`
      select l.account, l.tax_code, sum(l.debit)::int as debit, sum(l.credit)::int as credit, sum(coalesce(l.basis, 0))::int as basis
        from journal_lines l group by l.account, l.tax_code order by l.account, l.tax_code`;
    return rows.map((r) => `${r.account}|${r.tax_code}|${r.debit}|${r.credit}|${r.basis}`);
  }

  /** Saldo (Soll minus Haben) je Konto und KOST1 */
  async function saldoJeKost1(konten: readonly string[]) {
    const rows = await sql<{ account: string; kost1: string | null; saldo: number }[]>`
      select l.account, l.kost1, sum(l.debit - l.credit)::int as saldo from journal_lines l where l.account in ${sql([...konten])}
       group by l.account, l.kost1 having sum(l.debit - l.credit) <> 0 order by l.account, l.kost1`;
    return rows.map((r) => `${r.account}|${r.kost1}|${r.saldo}`);
  }

  async function zahlen(invoiceId: string, betraege: number[]) {
    const ids: string[] = [];
    for (const [i, betrag] of betraege.entries()) {
      const id = await umsatz(`${String(28 + i).padStart(2, "0")}.09.26`, `Zahlung ${++lauf}`, (betrag / 100).toFixed(2).replace(".", ","));
      await bank.allocate(actor, { kind: "invoice", transactionId: id, invoiceId, amount: betrag });
      ids.push(id);
    }
    return ids;
  }

  for (const p of [
    { kr: "SKR04", versteuerung: "ist" },
    { kr: "SKR03", versteuerung: "ist" },
  ] as const) {
    const a = ACCOUNTS[p.kr];
    const unf = [a.ustNichtFaellig[1900], a.ustNichtFaellig[700]];
    it(`${p.kr} Ist: drei Teilzahlungen, Summen wie ohne KOST1, danach „Umsatzsteuer nicht fällig“ je KOST1 auf 0`, async () => {
      const teile = [3_333, 4_444, 13_970 - 3_333 - 4_444];
      await firma(p);
      const ohne = await rechnung(false);
      await zahlen(ohne.id, teile);
      const ohneSummen = await summen();

      await firma(p);
      const mit = await rechnung(true);
      expect(mit.gross).toBe(13_970);
      await zahlen(mit.id, teile);
      expect(await summen()).toEqual(ohneSummen);
      expect(await saldoJeKost1(unf)).toEqual([]);

      const ust = await sql`select l.kost1, sum(l.credit - l.debit)::int as steuer from journal_lines l
        where l.account = ${a.ust[1900]} group by l.kost1 order by l.kost1`;
      expect(ust.map((r) => [r.kost1, r.steuer])).toEqual([
        ["KOST_A", 1_140],
        ["KOST_B", 760],
      ]);
      // Der Anteil zu 0 % trägt seine Bemessungsgrundlage je KOST1 an Zeilen ohne Betrag auf der Forderung
      const ust0 = await sql`select l.kost1, sum(coalesce(l.basis, 0))::int as basis from journal_lines l
        where l.tax_code = 'USt0' and l.account = ${a.forderungen} group by l.kost1 order by l.kost1`;
      expect(ust0.map((r) => [r.kost1, r.basis])).toEqual([
        ["KOST_A", 500],
        ["KOST_B", 500],
      ]);
    }, 60_000);
  }

  it("SKR03 Soll: die Zahlung bucht keine Steuerzeilen", async () => {
    await firma({ kr: "SKR03", versteuerung: "soll" });
    const mit = await rechnung(true);
    await zahlen(mit.id, [5_000, 8_970]);
    const zeilen = await sql`select l.account, l.kost1 from journal_lines l join journal_entries e on e.id = l.entry_id where e.source_type = 'allocation'`;
    expect(zeilen.map((z) => z.account).sort()).toEqual(["1200", "1200", "1400", "1400"]);
    expect(zeilen.every((z) => z.kost1 === null)).toBe(true);
  }, 60_000);

  it("Aufheben der letzten Zahlung dreht je KOST1 genau zurück (SKR04 Ist)", async () => {
    const p = { kr: "SKR04", versteuerung: "ist" } as const;
    const konten = [ACCOUNTS.SKR04.ustNichtFaellig[1900], ACCOUNTS.SKR04.ustNichtFaellig[700], ACCOUNTS.SKR04.ust[1900], ACCOUNTS.SKR04.ust[700]];
    await firma(p);
    const mit = await rechnung(true);
    const ids = await zahlen(mit.id, [3_333]);
    const davor = await saldoJeKost1(konten);
    const [zweite] = await zahlen(mit.id, [10_637]);
    const [allocation] = await sql`select id from allocations where transaction_id = ${zweite!} and reverses_id is null`;
    expect(ids).toHaveLength(1);
    await bank.reverseAllocation(actor, allocation!.id, "2026-10-05");
    expect(await saldoJeKost1(konten)).toEqual(davor);
  }, 60_000);

  it("Rechnung ohne KOST1: die Zahlung bucht wie bisher, ohne KOST1 an einer Zeile", async () => {
    await firma({ kr: "SKR04", versteuerung: "ist" });
    const ohne = await rechnung(false);
    await zahlen(ohne.id, [6_000, 7_970]);
    expect(await sql`select 1 from journal_lines where kost1 is not null`).toHaveLength(0);
  }, 60_000);

  it("Kasse bei Ist: Teilzahlungen bar, Storno dreht je KOST1 zurück, ganz bezahlt steht „nicht fällig“ auf 0", async () => {
    const p = { kr: "SKR04", versteuerung: "ist" } as const;
    const a = ACCOUNTS.SKR04;
    const cash = await import("./index.ts");
    await firma(p);
    const mit = await rechnung(true);
    const unf = [a.ustNichtFaellig[1900], a.ustNichtFaellig[700]];
    const erste = await cash.createCashInvoiceEntry(actor, { invoiceId: mit.id, date: "2026-09-28", amount: 5_000 }, "2026-10-06");
    const davor = await saldoJeKost1([...unf, a.ust[1900], a.ust[700]]);
    const zweite = await cash.createCashInvoiceEntry(actor, { invoiceId: mit.id, date: "2026-09-29", amount: 8_970 }, "2026-10-06");
    expect(await saldoJeKost1(unf)).toEqual([]);
    await cash.reverseCashEntry(actor, zweite.id, "2026-10-06");
    expect(await saldoJeKost1([...unf, a.ust[1900], a.ust[700]])).toEqual(davor);
    expect(erste.amount).toBe(5_000);
  }, 60_000);

  it.each([
    ["skonto", "SKR03"],
    ["forderungsausfall", "SKR04"],
  ] as const)(
    "%s bei Soll (%s): Steuer je KOST1, Erlösschmälerung ohne, Summen wie ohne",
    async (kind, kr) => {
      const p = { kr, versteuerung: "soll" } as const;
      const a = ACCOUNTS[kr];
      await firma(p);
      const ohne = await rechnung(false);
      await zahlen(ohne.id, [10_000]);
      await bank.writeOff(actor, { kind, invoiceId: ohne.id, date: "2026-10-05" });
      const ohneSummen = await summen();

      await firma(p);
      const mit = await rechnung(true);
      await zahlen(mit.id, [10_000]);
      const steuerkonten = [...Object.values(a.ustNichtFaellig), ...Object.values(a.ust)];
      const davor = await saldoJeKost1(steuerkonten);
      await bank.writeOff(actor, { kind, invoiceId: mit.id, date: "2026-10-05" });
      expect(await summen()).toEqual(ohneSummen);
      // Die Ausbuchung mindert die nicht fällige Steuer je KOST1, ohne KOST2; die Erlösschmälerung trägt keine KOST1
      const ausbuchung = await sql`select l.account, l.kost1, l.kost2, l.debit::int as debit from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_type = 'ausbuchung' and l.debit > 0 order by l.account, l.kost1`;
      const unfSteuer = ausbuchung.filter((l) => l.account === a.ustNichtFaellig[1900]).map((l) => [l.kost1, l.debit]);
      expect(unfSteuer).toEqual([
        ["KOST_A", 324],
        ["KOST_B", 216],
      ]);
      const aufwand = ausbuchung.filter((l) => l.account === a.skontiGewaehrt || l.account === a.forderungsverluste);
      expect(aufwand.length).toBeGreaterThan(0);
      expect(aufwand.every((l) => l.kost1 === null)).toBe(true);
      expect(ausbuchung.every((l) => l.kost2 === null)).toBe(true);
      // Aufheben: je KOST1 steht wieder, was vor der Ausbuchung stand
      const [wo] = await bank.listWriteOffs({ invoiceId: mit.id });
      await bank.reverseWriteOff(actor, wo!.id, "2026-10-06");
      expect(await saldoJeKost1(steuerkonten)).toEqual(davor);
    },
    60_000,
  );

  it("Kursdifferenz in CHF bei Ist: der Anteil zu 0 % trägt seine Bemessungsgrundlage je KOST1", async () => {
    await firma({ kr: "SKR04", versteuerung: "ist" });
    const mit = await rechnung(true, { currency: "CHF", exchangeRate: "1" }, true);
    const id = await umsatz("29.09.26", "CHF-Zahlung", "990,00");
    await bank.allocateWithRest(actor, { transactionId: id, target: { kind: "invoice", invoiceId: mit.id }, rest: "kursdifferenz" });
    const ust0 = await sql`select l.kost1, sum(coalesce(l.basis, 0))::int as basis from journal_lines l
      where l.tax_code = 'USt0' and l.account = ${ACCOUNTS.SKR04.forderungen} group by l.kost1 order by l.kost1`;
    // Zwei Positionen zu je 500 CHF: die Bemessungsgrundlage geht je KOST1 an Zeilen ohne Betrag
    expect(ust0.map((r) => [r.kost1, r.basis])).toEqual([
      ["KOST_A", 50_000],
      ["KOST_B", 50_000],
      [null, 0],
    ]);
  }, 60_000);

  it("DATEV-Stapel wie ohne KOST1 an der Steuer: Zahlungen, Skonto, Ausfall und 0-%-Anteil (SKR04 Ist, SKR03 Soll)", async () => {
    const auswertungen = await import("../auswertungen/index.ts");
    const { parseDatevBuchungsstapel } = await import("@haben/import");
    const stapel = async () => {
      await sql`update company set datev_berater_nr = '29098', datev_mandant_nr = '55003'`;
      const buchungen = parseDatevBuchungsstapel((await auswertungen.datevExport(2026)).bytes).bookings;
      // Erlös- und Aufwandskonten werden je KOST1 geteilt (2a-1); verglichen wird die Summe je Konto, Gegenkonto, Schlüssel und Datum
      const summen = new Map<string, number>();
      for (const b of buchungen) {
        const k = `${b.account}|${b.contraAccount}|${b.buKey}|${b.date}`;
        summen.set(k, (summen.get(k) ?? 0) + b.amount);
      }
      return [...summen].map(([k, v]) => `${k}|${v}`).sort();
    };
    for (const p of [
      { kr: "SKR04", versteuerung: "ist" },
      { kr: "SKR03", versteuerung: "soll" },
    ] as const) {
      const szenario = async (mitKost: boolean) => {
        await firma(p);
        const r = await rechnung(mitKost);
        await zahlen(r.id, [3_333, 4_444]);
        await bank.writeOff(actor, { kind: "skonto", invoiceId: r.id, date: "2026-10-05", amount: 1_000 });
        await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-10-06" });
        return stapel();
      };
      const ohne = await szenario(false);
      const mit = await szenario(true);
      expect(mit).toEqual(ohne);
      expect(mit.length).toBeGreaterThan(6);
    }
  }, 60_000);
});
