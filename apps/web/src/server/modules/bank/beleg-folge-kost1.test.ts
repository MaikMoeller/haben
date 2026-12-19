import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * KOST1 an den Folgebuchungen auf Belege (#484, 2a-2): Freigabe der Vorsteuer aus einem Leistungszeitraum (#693), Gutschrift
 * „erstattet bereits Bezahltes“ (#786), zweites Skonto erhalten und die Freigabe der Steuer nach § 13b (#2181). Der Stand der
 * geparkten Steuer wird je KOST1 geteilt, bis zum Ende steht das Zwischenkonto je KOST1 auf 0. Die Summen je Konto und
 * Steuerschlüssel sind dieselben wie ohne KOST1.
 */

type Profil = { kr: "SKR03" | "SKR04"; versteuerung: "ist" | "soll" };

describe.skipIf(!testDatabaseUrl)("KOST1 an Folgebuchungen auf Belege (Postgres, #484)", () => {
  let documents: typeof import("../belege/documents.ts");
  let kostenstellen: typeof import("../kostenstellen/index.ts");
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "beleg-folge-kost1";
  let lauf = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("../belege/documents.ts");
    kostenstellen = await import("../kostenstellen/index.ts");
    bank = await import("./index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(p: Profil) {
    await leeren(sql)`truncate document_cancellations, document_settlements, vat_returns, year_closings, write_offs, allocations, cash_entries,
      bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, document_amounts, document_splits, documents,
      cost_centers, company cascade`;
    await sql`insert into company (id, name, rechtsform, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, kleinunternehmer)
      values (1, 'Testfirma', 'einzelunternehmen', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', ${p.versteuerung}, ${p.kr}, false)`;
  }

  /** Ein Beleg über 100,00 € netto (19 %) in zwei Positionen, 60 € auf KOST_A und 40 € auf KOST_B; ohne `mitKost` ohne KOST1 */
  async function beleg(mitKost: boolean, felder: Record<string, unknown> = {}, vorzeichen: 1 | -1 = 1) {
    lauf++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, lauf % 256, Math.floor(lauf / 256), 99]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `folge-${lauf}.jpg` });
    const a = mitKost ? await kostCode("KOST_A") : undefined;
    const b = mitKost ? await kostCode("KOST_B") : undefined;
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Stadtwerke Beispiel GmbH",
        supplierUstId: "",
        invoiceNumber: `F-${lauf}`,
        documentDate: "2026-02-10",
        dueDate: null,
        payment: "bank",
        note: "",
        amounts: [{ taxRate: 1900, net: vorzeichen * 10_000, tax: vorzeichen * 1_900 }],
        positions: [
          { category: "software", taxRate: 1900, net: vorzeichen * 6_000, ...(a ? { kost1Id: a } : {}) },
          { category: "software", taxRate: 1900, net: vorzeichen * 4_000, ...(b ? { kost1Id: b } : {}) },
        ],
        ...felder,
      } as never),
    );
    await documents.bookDocument(actor, id);
    return id;
  }

  async function kostCode(code: string) {
    const [vorhanden] = await sql`select id from cost_centers where code = ${code}`;
    return (vorhanden?.id as string | undefined) ?? (await kostenstellen.createCostCenter(actor, { dimension: "kost1", code, name: code }));
  }

  async function umsatz(datum: string, betrag: number) {
    const euro = (Math.abs(betrag) / 100).toFixed(2).replace(".", ",");
    const [jahr, monat, tag] = datum.split("-");
    const csv =
      `"Girokonto";"DE89 3704 0044 0532 0130 00"\n\n` +
      `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n` +
      `"${tag}.${monat}.${jahr!.slice(2)}";"${tag}.${monat}.${jahr!.slice(2)}";"Gebucht";"Stadtwerke Beispiel GmbH";"Testfirma";"Zahlung ${++lauf}";"${betrag < 0 ? "Ausgang" : "Eingang"}";"DE02100100100006820101";"${betrag < 0 ? "-" : ""}${euro}";"";"";""\n`;
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(csv), filename: `folge-${lauf}.csv` }, null);
    const [row] = await sql`select id from bank_transactions order by created_at desc limit 1`;
    return row!.id as string;
  }

  async function zahlung(documentId: string, betrag: number, datum: string) {
    await bank.allocate(actor, { kind: "document", transactionId: await umsatz(datum, betrag), documentId, amount: betrag });
  }

  async function summen() {
    const rows = await sql<{ account: string; tax_code: string | null; debit: number; credit: number; basis: number }[]>`
      select l.account, l.tax_code, sum(l.debit)::int as debit, sum(l.credit)::int as credit, sum(coalesce(l.basis, 0))::int as basis
        from journal_lines l group by l.account, l.tax_code order by l.account, l.tax_code`;
    return rows.map((r) => `${r.account}|${r.tax_code}|${r.debit}|${r.credit}|${r.basis}`);
  }

  async function saldoJeKost1(konten: readonly string[]) {
    const rows = await sql<{ account: string; kost1: string | null; saldo: number }[]>`
      select l.account, l.kost1, sum(l.debit - l.credit)::int as saldo from journal_lines l where l.account in ${sql([...konten])}
       group by l.account, l.kost1 having sum(l.debit - l.credit) <> 0 order by l.account, l.kost1`;
    return rows.map((r) => `${r.account}|${r.kost1}|${r.saldo}`);
  }

  const profile = [
    { kr: "SKR03", versteuerung: "soll" },
    { kr: "SKR04", versteuerung: "ist" },
  ] as const;

  describe.each(profile)("$kr, $versteuerung", (p) => {
    const a = ACCOUNTS[p.kr];
    const vorsteuer = a.vorsteuer[1900];
    const zwischen = a.vorsteuerNochNichtAbziehbar;

    it("Vorsteuer-Freigabe: Leistung im März, Teilzahlung im Februar; das Zwischenkonto endet je KOST1 bei 0, Summen wie ohne", async () => {
      const szenario = async (mitKost: boolean) => {
        await firma(p);
        const id = await beleg(mitKost, { serviceFrom: "2026-03-01", serviceTo: "2026-03-31" });
        await zahlung(id, -4_759, "2026-02-20");
        return id;
      };
      await szenario(false);
      const ohne = await summen();
      await szenario(true);
      expect(await summen()).toEqual(ohne);
      expect(await saldoJeKost1([zwischen])).toEqual([]);
      expect(await saldoJeKost1([vorsteuer])).toEqual([`${vorsteuer}|KOST_A|1140`, `${vorsteuer}|KOST_B|760`]);
    }, 60_000);

    it("Gutschrift „erstattet bereits Bezahltes“: zwei Teilerstattungen; je KOST1 Zwischenkonto 0 und die Vorsteuer gemindert", async () => {
      const szenario = async (mitKost: boolean) => {
        await firma(p);
        const id = await beleg(mitKost, { erstattetBezahltes: true, documentDate: "2026-02-16" }, -1);
        // Vor der Erstattung steht die Minderung ganz auf dem Zwischenkonto, je KOST1
        if (mitKost) expect(await saldoJeKost1([zwischen])).toEqual([`${zwischen}|KOST_A|-1140`, `${zwischen}|KOST_B|-760`]);
        await zahlung(id, 4_759, "2026-02-20");
        await zahlung(id, 7_141, "2026-02-21");
      };
      await szenario(false);
      const ohne = await summen();
      await szenario(true);
      expect(await summen()).toEqual(ohne);
      expect(await saldoJeKost1([zwischen])).toEqual([]);
      expect(await saldoJeKost1([vorsteuer])).toEqual([`${vorsteuer}|KOST_A|-1140`, `${vorsteuer}|KOST_B|-760`]);
    }, 60_000);

    it("zweites Skonto erhalten: die Minderung der Vorsteuer folgt dem Stand je KOST1, Summen wie ohne", async () => {
      const szenario = async (mitKost: boolean) => {
        await firma(p);
        const id = await beleg(mitKost);
        await zahlung(id, -5_000, "2026-02-20");
        await bank.writeOff(actor, { kind: "skontoErhalten", documentId: id, date: "2026-02-25", amount: -1_190 });
        await bank.writeOff(actor, { kind: "skontoErhalten", documentId: id, date: "2026-02-26", amount: -5_710 });
      };
      await szenario(false);
      const ohne = await summen();
      await szenario(true);
      expect(await summen()).toEqual(ohne);
      // Jedes Skonto mindert die Vorsteuer je KOST1; am Ende steht je KOST1 nur noch der Rest
      const minderung = await sql`select e.date::text as datum, l.kost1 from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.source_type = 'ausbuchung' and l.account = ${vorsteuer} order by e.date, l.kost1`;
      expect(minderung.map((r) => [r.datum, r.kost1])).toEqual([
        ["2026-02-25", "KOST_A"],
        ["2026-02-25", "KOST_B"],
        ["2026-02-26", "KOST_A"],
        ["2026-02-26", "KOST_B"],
      ]);
      expect((await saldoJeKost1([vorsteuer])).length).toBe(2);
    }, 60_000);

    it("Beleg ohne KOST1: die Folgebuchungen bleiben ohne KOST1", async () => {
      await firma(p);
      const id = await beleg(false, { serviceFrom: "2026-03-01", serviceTo: "2026-03-31" });
      await zahlung(id, -4_759, "2026-02-20");
      expect(await sql`select 1 from journal_lines where kost1 is not null`).toHaveLength(0);
    }, 60_000);
  });

  it.each(profile)(
    "§ 13b-Freigabe ($kr, $versteuerung): die geparkte Steuer und Vorsteuer enden je KOST1 bei 0",
    async (p) => {
      const a = ACCOUNTS[p.kr];
      const szenario = async (mitKost: boolean) => {
        await firma(p);
        await beleg(mitKost, {
          reverseCharge: "eu",
          supplierUstId: "ATU12345678",
          documentDate: "2026-10-05",
          serviceFrom: "2026-12-01",
          serviceTo: "2026-12-31",
        });
      };
      await szenario(false);
      const ohne = await summen();
      await szenario(true);
      expect(await summen()).toEqual(ohne);
      expect(await saldoJeKost1([a.ustRcNochNichtEntstanden, a.vorsteuerNochNichtAbziehbar])).toEqual([]);
      const ust =
        await sql`select l.kost1, sum(l.credit - l.debit)::int as steuer from journal_lines l where l.account = ${a.ustRc} group by l.kost1 order by l.kost1`;
      expect(ust.map((r) => [r.kost1, r.steuer])).toEqual([
        ["KOST_A", 1_140],
        ["KOST_B", 760],
      ]);
    },
    60_000,
  );
});
