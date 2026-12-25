import type { Kontenrahmen } from "@haben/core";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import { actor, firma, type Umgebung, umgebung, umsatz } from "./test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/*
 * Dieselben Buchungen ergeben dieselbe EÜR, gleich in welcher Reihenfolge ihre Zeilen in der Datenbank liegen (#3437). Zeilen
 * tragen nur eine zufällige ID; bei gleich hohen Beträgen, und wenn mehrere Zeilen Konto und Steuerschlüssel teilen, wanderte
 * ein Rundungscent mit der Reihenfolge zwischen den Zeilen der EÜR und zwischen den Kostenstellen.
 */

/** Legt alle Journalzeilen in der Reihenfolge `ordnung` neu ab, mit aufsteigenden IDs: Auch eine Sortierung nach der ID fiele auf */
async function legeUm(u: Umgebung, ordnung: string) {
  const spalten = "entry_id, account, debit, credit, tax_code, basis, kost1, kost2, euer_gruppierung";
  await u.sql.begin(async (tx) => {
    // Festgeschriebene Zeilen lehnen das Löschen sonst ab, wie in leeren (test-db.ts)
    await tx`set local session_replication_role = replica`;
    await tx`create temp table umgelegt on commit drop as select * from journal_lines`;
    await tx`delete from journal_lines`;
    await tx.unsafe(`insert into journal_lines (id, ${spalten})
      select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, ${spalten}
      from (select row_number() over (order by ${ordnung}) as n, u.* from umgelegt u) nummeriert order by n`);
  });
}

/**
 * Gibt allen Buchungen neue IDs, auf- oder absteigend in der Reihenfolge ihrer Entstehung: Buchungen einer Transaktion haben
 * dasselbe created_at, eine Sortierung nach der ID wäre bei ihnen Zufall
 */
async function neueBuchungsIds(u: Umgebung, richtung: "asc" | "desc") {
  await u.sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await tx.unsafe(`create temp table neue_ids on commit drop as select row_id::uuid as alt,
      ('${richtung === "asc" ? "a" : "d"}0000000-0000-4000-8000-' || lpad((row_number() over (order by id ${richtung}))::text, 12, '0'))::uuid as neu
      from audit_log where table_name = 'journal_entries' and action = 'INSERT'`);
    await tx`update journal_entries set reverses_id = neu from neue_ids where reverses_id = alt`;
    await tx`update journal_entries set id = neu from neue_ids where id = alt`;
    await tx`update journal_lines set entry_id = neu from neue_ids where entry_id = alt`;
    await tx`update audit_log set row_id = neu::text from neue_ids where table_name = 'journal_entries' and row_id = alt::text`;
  });
}

const INHALT = ["account", "tax_code", "euer_gruppierung", "kost1", "kost2", "debit", "credit"];
/** Vorwärts, rückwärts und fünfmal gemischt; das Mischen hängt nur vom Inhalt ab und ist in jedem Lauf gleich */
const ORDNUNGEN = [
  INHALT.join(", "),
  INHALT.map((spalte) => `${spalte} desc`).join(", "),
  ...[1, 2, 3, 4, 5].map((n) => `md5(concat_ws('|', '${n}', ${INHALT.join(", ")}))`),
];

describe.skipIf(!testDatabaseUrl)("EÜR unabhängig von der Reihenfolge der Journalzeilen (Postgres, #3437)", () => {
  const u = umgebung();

  /** Kennungen lassen sich nicht löschen, die zweite Verwendung nimmt deshalb die vorhandene */
  async function kostenstelle(code: string): Promise<string> {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const [vorhanden] = await u.sql<{ id: string }[]>`select id from cost_centers where dimension = 'kost1' and code = ${code}`;
    return vorhanden?.id ?? createCostCenter(actor, { dimension: "kost1", code, name: code });
  }

  async function rechnung(zeilen: { netto: number; satz: number; kost1Id: string | null }[], datum: string, correctsId?: string) {
    const eingabe = {
      contactId: u.contactId,
      issueDate: datum,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd" as const,
      note: "",
      lines: zeilen.map((z) => ({
        description: "Leistung",
        quantity: 1000,
        unit: "Psch." as const,
        unitPrice: z.netto,
        taxRate: z.satz as 1900 | 700 | 0,
        kost1Id: z.kost1Id,
      })),
    };
    const draft = await u.invoices.createDraft(actor, eingabe, correctsId ? { kind: "korrektur", correctsId } : {});
    return u.invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand, { nullsatz: true });
  }

  async function zahle(invoiceId: string, amount: number, datum: string) {
    await u.bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(u, amount, datum), invoiceId, amount });
  }

  /** Zeilen der EÜR und Beträge je KOST1, nur mit Betrag */
  async function stand(jahr: number) {
    const euer = await u.reports.euerForYear(jahr);
    const { gruppen } = await u.reports.kostenstellenBericht({ von: `${jahr}-01-01`, bis: `${jahr}-12-31`, seite: 1, modus: "euer" });
    return {
      zeilen: Object.fromEntries([...euer.einnahmen, ...euer.ausgaben].filter((z) => z.amount !== 0).map((z) => [z.key, z.amount])),
      kost1: Object.fromEntries(gruppen.filter((g) => g.ertrag !== g.betrag).map((g) => [g.kost1 ?? "ohne", g.ertrag - g.betrag])),
    };
  }

  /** Der Stand der Jahre und die Zeilen, wie die EÜR sie lädt, je Reihenfolge */
  async function jeReihenfolge(jahre: number[]) {
    const { buchungen } = await import("./euer-journal-buchungen.ts");
    const { db } = await import("../../db/index.ts");
    const ergebnisse = [];
    for (const ordnung of ORDNUNGEN) {
      await legeUm(u, ordnung);
      const jeJahr = [];
      for (const jahr of jahre) jeJahr.push(await stand(jahr));
      ergebnisse.push({ jeJahr, geladen: (await buchungen(db, undefined, true)).map((b) => [b.sourceType, b.zeilen]) });
    }
    return ergebnisse;
  }

  const faelle = (["SKR03", "SKR04"] as const).flatMap((kontenrahmen) => (["ist", "soll"] as const).map((versteuerung) => ({ kontenrahmen, versteuerung })));

  // 219,00 €, bezahlt 50,03 €: Steuer 19,00 × 50,03 / 219,00 = 4,34 €, netto 45,69 €. Je Satz 22,84 €, der übrige Cent geht wie im
  // gespeicherten Anteil der Zahlung (paidTaxShares) an den ersten der beiden gleich hohen, den höheren Satz.
  it.each(faelle)(
    "Teilzahlung auf gleich hohe Beträge zu 19 % und 0 % wie der Anteil der Zahlung, $kontenrahmen, $versteuerung",
    async (fall) => {
      await firma(u, fall);
      const [a, b] = [await kostenstelle("A"), await kostenstelle("B")];
      const r = await rechnung(
        [
          { netto: 10_000, satz: 0, kost1Id: a },
          { netto: 10_000, satz: 1900, kost1Id: b },
        ],
        "2026-03-01",
      );
      await zahle(r.id, 5_003, "2026-03-05");
      const [zahlung] = await u.sql`select tax_shares from allocations`;
      expect(zahlung!.tax_shares).toEqual([
        { rate: 1900, base: 2_285, tax: 434 },
        { rate: 0, base: 2_284, tax: 0 },
      ]);
      const erwartet = {
        zeilen: { einnahmenSteuerpflichtig: 2_285, einnahmenSteuerfrei: 2_284, vereinnahmteUst: 434 },
        kost1: { A: 2_284, B: 2_719 },
      };
      const ergebnisse = await jeReihenfolge([2026]);
      expect(ergebnisse.map((e) => e.jeJahr)).toEqual(ORDNUNGEN.map(() => [erwartet]));
      expect(new Set(ergebnisse.map((e) => JSON.stringify(e.geladen))).size).toBe(1);
    },
    60_000,
  );

  /** Der Ablauf aus #3437: Position B verrechnet, Rest teilweise bezahlt, im Folgejahr Verrechnung aufgehoben und Rechnung storniert */
  async function verrechnetUndStorniert([zuNull, mitB, ohne]: [number, number, number], bezahlt: number) {
    const [a, b] = [await kostenstelle("A"), await kostenstelle("B")];
    const r = await rechnung(
      [
        { netto: zuNull, satz: 0, kost1Id: a },
        { netto: mitB, satz: 1900, kost1Id: b },
        { netto: ohne, satz: 1900, kost1Id: null },
      ],
      "2025-10-01",
    );
    const k = await rechnung([{ netto: -mitB, satz: 1900, kost1Id: b }], "2025-10-10", r.id);
    const { ids } = await u.invoices.settleInvoices(actor, {
      invoiceId: r.id,
      counterInvoiceId: k.id,
      amount: -k.gross,
      date: "2025-10-15",
      note: "berichtigt",
    });
    await zahle(r.id, bezahlt, "2025-11-05");
    await u.invoices.reverseInvoiceSettlement(actor, ids[0]!, "2026-03-10", "aufgehoben");
    return u.invoices.cancelInvoice(actor, r.id, "2026-03-10");
  }

  // Nach Aufhebung und Storno liegen mehrere Zeilen mit demselben Konto und Steuerschlüssel an der Rechnung.
  // 2025 sind 943,02 € auf den Rest von 979,08 € bezahlt (727,60 € zu 0 %, 211,33 € und 40,15 € Steuer): Steuer 38,67 €, zu 0 %
  // 700,80 €, zu 19 % die übrigen 203,55 €. Die Position mit B war da schon zurückgenommen und bekommt nichts, in beiden Rahmen.
  it.each(faelle)(
    "Verrechnung, Storno und Erstattung im Folgejahr, $kontenrahmen, $versteuerung",
    async (fall) => {
      await firma(u, fall);
      const storno = await verrechnetUndStorniert([72_760, 37_512, 21_133], 94_302);
      for (const teil of [60_526, 33_776]) await zahle(storno.id, -teil, "2026-03-12");
      const ergebnisse = await jeReihenfolge([2025, 2026]);
      expect(new Set(ergebnisse.map((e) => JSON.stringify(e.jeJahr))).size).toBe(1);
      expect(new Set(ergebnisse.map((e) => JSON.stringify(e.geladen))).size).toBe(1);
      const [erstes, zweites] = ergebnisse[0]!.jeJahr;
      expect(erstes).toEqual({
        zeilen: { einnahmenSteuerpflichtig: 20_355, einnahmenSteuerfrei: 70_080, vereinnahmteUst: 3_867 },
        kost1: { A: 70_080, ohne: 24_222 },
      });
      const summe = (betraege: Record<string, number>) => Object.values(betraege).reduce((s, v) => s + v, 0);
      expect([summe(zweites!.zeilen), summe(zweites!.kost1)]).toEqual([-94_302, -94_302]);
    },
    60_000,
  );

  // Storno und Aufhebung buchen bei Soll je eine Umbuchung auf die Rechnung, in einer Transaktion. 239,18 € auf den Rest von
  // 275,25 € (203,20 € zu 0 %, 60,55 € und 11,50 € Steuer): Steuer 9,99 €, zu 0 % 176,57 €, zu 19 % 52,62 €. B ist zurückgenommen.
  it.each(["SKR03", "SKR04"] as const)(
    "Buchungen derselben Transaktion in der Reihenfolge ihrer Entstehung, %s",
    async (kontenrahmen) => {
      await firma(u, { kontenrahmen, versteuerung: "soll" });
      await verrechnetUndStorniert([20_320, 7_771, 6_055], 23_918);
      const ergebnisse = [];
      for (const richtung of ["asc", "desc"] as const) {
        await neueBuchungsIds(u, richtung);
        ergebnisse.push(await stand(2025));
      }
      const erwartet = {
        zeilen: { einnahmenSteuerpflichtig: 5_262, einnahmenSteuerfrei: 17_657, vereinnahmteUst: 999 },
        kost1: { A: 17_657, ohne: 6_261 },
      };
      expect(ergebnisse).toEqual([erwartet, erwartet]);
    },
    60_000,
  );

  /** Ersetzt die Zeilen der einzigen Buchung: Konto, Soll, Haben, Steuerschlüssel, KOST1, KOST2, Gruppierung */
  async function ersetzeZeilen(zeilen: readonly (readonly [string, number, number, string | null, string | null, string | null, number | null])[]) {
    await u.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      const [entry] = await tx`select id from journal_entries`;
      await tx`delete from journal_lines`;
      for (const [account, debit, credit, taxCode, kost1, kost2, gruppierung] of zeilen)
        await tx`insert into journal_lines (entry_id, account, debit, credit, tax_code, kost1, kost2, euer_gruppierung)
          values (${entry!.id}, ${account}, ${debit}, ${credit}, ${taxCode}, ${kost1}, ${kost2}, ${gruppierung})`;
    });
  }

  // Je zwei Zeilen, die sich nur in einem Merkmal unterscheiden; bei der Gruppierung entscheidet es, welche Gruppe vorn steht
  it("lädt Zeilen, die sich nur in einem Merkmal unterscheiden, immer gleich", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    await rechnung([{ netto: 10_000, satz: 1900, kost1Id: null }], "2026-03-01");
    await ersetzeZeilen([
      ["8400", 0, 100, "USt19", null, null, null],
      ["8300", 0, 100, "USt19", null, null, null],
      ["8300", 0, 100, "USt7", null, null, null],
      ["8300", 0, 100, "USt7", "A", null, null],
      ["8300", 0, 100, "USt7", "B", null, null],
      ["8300", 0, 100, "USt7", "B", "X", null],
      ["8300", 0, 100, "USt7", "B", "Y", null],
      ["8300", 0, 200, "USt7", "B", "Y", null],
      ["8300", 100, 0, "USt7", "B", "Y", null],
      ["8300", 200, 0, "USt7", "B", "Y", null],
      ["8200", 0, 100, null, "A", null, 0],
      ["8200", 0, 50, null, "B", null, 0],
      ["8200", 0, 100, null, "A", null, 1],
      ["8200", 0, 80, null, "B", null, 1],
    ]);
    const { buchungen } = await import("./euer-journal-buchungen.ts");
    const { db } = await import("../../db/index.ts");
    const geladen: unknown[][] = [];
    for (const ordnung of ORDNUNGEN) {
      await legeUm(u, ordnung);
      geladen.push((await buchungen(db, undefined, true))[0]!.zeilen);
    }
    // Zwölf Zeilen: Die vier der Gruppierung ergeben zwei
    expect(geladen[0]).toHaveLength(12);
    expect(geladen).toEqual(ORDNUNGEN.map(() => geladen[0]));
  });

  // Unter en_US.utf8 (Standard der Images und der CI) stünde „A_1“ vor „AB“. Mit Sortierregel C beweist der Test nichts
  it("ordnet Kostenstellen nach Zeichencode, nicht nach der Sortierregel der Datenbank", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    await rechnung([{ netto: 10_000, satz: 1900, kost1Id: null }], "2026-03-01");
    await ersetzeZeilen([
      ["8400", 0, 100, "USt19", "A_1", null, null],
      ["8400", 0, 100, "USt19", "AB", null, null],
    ]);
    const { buchungen } = await import("./euer-journal-buchungen.ts");
    const { db } = await import("../../db/index.ts");
    const zeilen = (await buchungen(db, undefined, true))[0]!.zeilen;
    expect(zeilen.map((z) => z.kostenanteile![0]!.kost1)).toEqual(["AB", "A_1"]);
  });

  async function beleg(kontenrahmen: Kontenrahmen) {
    await firma(u, { kontenrahmen, versteuerung: "soll" });
    const [a, b] = [await kostenstelle("A"), await kostenstelle("B")];
    const documents = await import("../belege/index.ts");
    const kennung = kontenrahmen === "SKR03" ? 3 : 4;
    const { id } = await documents.uploadDocument(actor, {
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x34, 0x37, kennung]),
      filename: "beleg.jpg",
    });
    const eingabe = mitKontierung({
      supplierName: "Bürohaus Beispiel GmbH",
      supplierUstId: "",
      invoiceNumber: "E-1",
      documentDate: "2026-03-01",
      dueDate: null,
      category: "software",
      payment: "bank",
      note: "",
      amounts: [{ taxRate: 1900, net: 20_000, tax: 3_800 }],
      positions: [
        { category: "software", taxRate: 1900, net: 10_000, kost1Id: a },
        { category: "geldverkehr", taxRate: 1900, net: 10_000, kost1Id: b },
      ],
    } as never);
    await documents.updateDocument(actor, id, eingabe);
    await documents.bookDocument(actor, id);
    return id;
  }

  // 238,00 €, bezahlt 50,02 €: Vorsteuer 7,99 €, netto 42,03 €. Je Position gerundet wären es zweimal 21,02 €, eine trägt den Cent
  it.each([{ kontenrahmen: "SKR03" as const }, { kontenrahmen: "SKR04" as const }])(
    "Teilzahlung auf einen Beleg mit zwei gleich hohen Positionen, $kontenrahmen",
    async ({ kontenrahmen }) => {
      const documentId = await beleg(kontenrahmen);
      await u.bank.allocate(actor, { kind: "document", transactionId: await umsatz(u, -5_002, "2026-03-05"), documentId, amount: -5_002 });
      const ergebnisse = await jeReihenfolge([2026]);
      expect(new Set(ergebnisse.map((e) => JSON.stringify(e))).size).toBe(1);
      const { "ausgabe:software": software, "ausgabe:geldverkehr": geldverkehr, vorsteuer } = ergebnisse[0]!.jeJahr[0]!.zeilen;
      expect(vorsteuer).toBe(799);
      expect([software, geldverkehr].sort()).toEqual([2_101, 2_102]);
    },
    60_000,
  );
});
