import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { auszugImportieren, auszugZeile, lastschriftFirma, sammelgutschriftImportieren } from "../auswertungen/test-lastschriften.ts";

/** Konten je Kontenrahmen: Bank, Forderungen, Umsatzsteuer 19 %, Nebenkosten des Geldverkehrs */
const ACCOUNTS = {
  SKR03: { bank: "1200", forderungen: "1400", ust: "1776", gebuehren: "4970" },
  SKR04: { bank: "1800", forderungen: "1200", ust: "3806", gebuehren: "6855" },
} as const;

describe.skipIf(!testDatabaseUrl)("Lastschriften im Bankabgleich: Sammelgutschrift und Rücklastschrift (Postgres, #445)", () => {
  let sql: postgres.Sql;
  let bank: typeof import("./index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    invoices = await import("../rechnungen/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function transactionOn(date: string) {
    const [tx] = await sql`select id from bank_transactions where booking_date = ${date}`;
    return tx!.id as string;
  }

  async function open(invoiceId: string) {
    const paid = (await (await import("../rechnungen/index.ts")).invoicePayments([invoiceId])).get(invoiceId) ?? 0;
    const [inv] = await sql`select gross from invoices where id = ${invoiceId}`;
    return Number(inv!.gross) - paid;
  }

  /** Summen je Konto der Buchungen zu den Zuordnungen eines Umsatzes (Soll minus Haben) */
  async function saldenFuer(transactionId: string) {
    const rows = await sql`select l.account, sum(l.debit - l.credit)::int as saldo from journal_lines l
      join journal_entries e on e.id = l.entry_id
      join allocations a on a.id = e.source_id and e.source_type = 'allocation'
      where a.transaction_id = ${transactionId} group by l.account`;
    return Object.fromEntries(rows.map((r) => [r.account, r.saldo]));
  }

  for (const kontenrahmen of ["SKR03", "SKR04"] as const) {
    for (const versteuerung of ["ist", "soll"] as const) {
      describe(`${kontenrahmen}, ${versteuerung === "ist" ? "Ist" : "Soll"}`, () => {
        const k = ACCOUNTS[kontenrahmen];
        let a: Awaited<ReturnType<typeof lastschriftFirma>>["a"];
        let b: Awaited<ReturnType<typeof lastschriftFirma>>["b"];

        beforeEach(async () => {
          ({ a, b } = await lastschriftFirma(sql, kontenrahmen, versteuerung));
        });

        it("teilt die Sammelgutschrift auf die Rechnungen auf und bucht jede Zahlung", async () => {
          await auszugImportieren([auszugZeile("16.11.26", "SEPA-Lastschrift Sammler", "416,50", true)]);
          const txId = await transactionOn("2026-11-16");
          const detail = await bank.transactionDetail(txId);
          expect(detail?.lastschrift).toMatchObject({
            kind: "sammler",
            parts: [
              { invoiceId: a.id, number: a.number, amount: 29_750 },
              { invoiceId: b.id, number: b.number, amount: 11_900 },
            ],
          });
          await bank.allocateDirectDebitBatch(actor, txId);
          expect(await open(a.id)).toBe(0);
          expect(await open(b.id)).toBe(0);
          const salden = await saldenFuer(txId);
          expect(salden[k.bank]).toBe(41_650);
          expect(salden[k.forderungen]).toBe(-41_650);
          // Ist: Mit dem Zahlungseingang wird die Umsatzsteuer fällig (umgebucht auf das Konto der fälligen Steuer)
          if (versteuerung === "ist") expect(salden[k.ust]).toBe(-(4_750 + 1_900));
          else expect(salden[k.ust]).toBeUndefined();
          expect((await bank.transactionDetail(txId))?.lastschrift).toBeNull();
        });

        it("Rücklastschrift mit Entgelt: Rechnung wieder offen, Gebühr als Nebenkosten des Geldverkehrs, danach wieder einziehbar", async () => {
          await auszugImportieren([auszugZeile("16.11.26", "SEPA-Lastschrift Sammler", "416,50", true)]);
          await bank.allocateDirectDebitBatch(actor, await transactionOn("2026-11-16"));
          await auszugImportieren([auszugZeile("20.11.26", `RUECKLASTSCHRIFT AM04 KD-1042-01 Rechnung ${a.number}`, "-300,50", false)]);
          const txId = await transactionOn("2026-11-20");
          const detail = await bank.transactionDetail(txId);
          expect(detail?.lastschrift).toMatchObject({
            kind: "ruecklastschrift",
            invoiceId: a.id,
            number: a.number,
            amount: 29_750,
            fee: 300,
            reason: { code: "AM04", text: "Rückgabe mangels Deckung" },
          });
          // Der Abgleich für rechnung.zahlung (#3551) sieht die Rückgabe als neue Zeile; GET /rechnungen/{id} nennt sie negativ
          const zeilen = async () => (await sql`select zeilen from webhook_rechnung_zahlung where invoice_id = ${a.id}`)[0]?.zeilen as number;
          await invoices.zahlungMelden();
          const vorher = await zeilen();
          await bank.allocateDirectDebitReturn(actor, txId);
          await invoices.zahlungMelden();
          expect(await zeilen()).toBeGreaterThan(vorher);
          expect((await invoices.rechnungZahlungen(a.id)).at(-1)).toMatchObject({ date: "2026-11-20", amount: -29_750, kind: "bank" });
          expect(await open(a.id)).toBe(29_750);
          expect(await open(b.id)).toBe(0);
          const salden = await saldenFuer(txId);
          expect(salden[k.bank]).toBe(-30_050);
          expect(salden[k.forderungen]).toBe(29_750);
          expect(salden[k.gebuehren]).toBe(300);
          // Ist: Die Umsatzsteuer ist mit der Rückgabe nicht mehr vereinnahmt und geht zurück
          if (versteuerung === "ist") expect(salden[k.ust]).toBe(4_750);
          else expect(salden[k.ust]).toBeUndefined();
          // Die Rechnung steht wieder unter Lastschriften, jetzt als Folgelastschrift
          const candidates = await bank.directDebitCandidates("2026-11-20");
          expect(candidates.map((c) => [c.invoiceId, c.sequence])).toEqual([[a.id, "RCUR"]]);
          expect((await bank.transactionDetail(txId))?.lastschrift).toBeNull();
        });

        it("Kundenbericht zählt eine zurückgegebene Lastschrift nicht als wirksame Teilzahlung", async () => {
          await auszugImportieren([auszugZeile("16.11.26", "SEPA-Lastschrift Sammler", "416,50", true)]);
          await bank.allocateDirectDebitBatch(actor, await transactionOn("2026-11-16"));
          await auszugImportieren([auszugZeile("20.11.26", `Rücklastschrift Rechnung ${a.number}`, "-297,50", false)]);
          await bank.allocateDirectDebitReturn(actor, await transactionOn("2026-11-20"));
          await auszugImportieren([auszugZeile("30.11.26", `Erneute Zahlung ${a.number}`, "297,50", true)]);
          await bank.allocate(actor, { kind: "invoice", transactionId: await transactionOn("2026-11-30"), invoiceId: a.id, amount: 29_750 });
          expect(await open(a.id)).toBe(0);

          const { kundenBericht } = await import("../auswertungen/index.ts");
          const bericht = await kundenBericht({ von: "2026-01-01", bis: "2026-12-31" }, "2026-12-31");
          // A: 02.11. bis 30.11. = 28 Tage; B: 02.11. bis 16.11. = 14 Tage. Mittel: 21.
          expect(bericht.zeilen[0]!.dauer).toMatchObject({ anzahl: 2, durchschnittBisZahlung: 21 });
        }, 60_000);

        it("Aufheben der Rücklastschrift: die Rechnung ist wieder bezahlt und wird nicht neu eingezogen", async () => {
          await auszugImportieren([auszugZeile("16.11.26", "SEPA-Lastschrift Sammler", "416,50", true)]);
          await bank.allocateDirectDebitBatch(actor, await transactionOn("2026-11-16"));
          await auszugImportieren([auszugZeile("20.11.26", `Rücklastschrift Rechnung ${a.number}`, "-297,50", false)]);
          const txId = await transactionOn("2026-11-20");
          await bank.allocateDirectDebitReturn(actor, txId);
          const [allocation] = await sql`select id from allocations where transaction_id = ${txId} and reverses_id is null`;
          await bank.reverseAllocation(actor, allocation!.id);
          expect(await open(a.id)).toBe(0);
          expect(await bank.directDebitCandidates("2026-11-20")).toEqual([]);
        });
      });
    }
  }

  describe("Review #481", () => {
    it("Aufheben der Sammelgutschrift nach einer Rücklastschrift öffnet die Rechnung nicht über ihren Betrag hinaus", async () => {
      const { a } = await lastschriftFirma(sql, "SKR03", "ist");
      await auszugImportieren([auszugZeile("16.11.26", "SEPA-Lastschrift Sammler", "416,50", true)]);
      const batchTx = await transactionOn("2026-11-16");
      await bank.allocateDirectDebitBatch(actor, batchTx);
      await auszugImportieren([auszugZeile("20.11.26", `RUECKLASTSCHRIFT AM04 Rechnung ${a.number}`, "-297,50", false)]);
      await bank.allocateDirectDebitReturn(actor, await transactionOn("2026-11-20"));
      const [batchPart] = await sql`select id from allocations where transaction_id = ${batchTx} and reverses_id is null limit 1`;
      await bank.reverseAllocation(actor, batchPart!.id).catch(() => {});
      // Höchstens der Rechnungsbetrag ist offen und wird neu eingezogen, nicht 595,00 €
      expect(await open(a.id)).toBeLessThanOrEqual(29_750);
      const candidates = await bank.directDebitCandidates("2026-11-20");
      expect(candidates.find((c) => c.invoiceId === a.id)?.open ?? 0).toBeLessThanOrEqual(29_750);
    });

    it("erkennt den Sammler auch mit einer vorher teilweise bezahlten Rechnung", async () => {
      // 200,00 € der Rechnung über 297,50 € kommen per Überweisung; eingezogen werden die offenen 97,50 €
      const { a, b } = await lastschriftFirma(sql, "SKR04", "soll", async (inv) => {
        await auszugImportieren([auszugZeile("05.11.26", `Rechnung ${inv.number}`, "200,00", true)]);
        await bank.allocate(actor, { kind: "invoice", transactionId: await transactionOn("2026-11-05"), invoiceId: inv.id, amount: 20_000 });
      });
      await auszugImportieren([auszugZeile("16.11.26", "SEPA-Lastschrift Sammler", "216,50", true)]);
      const txId = await transactionOn("2026-11-16");
      expect((await bank.transactionDetail(txId))?.lastschrift).toMatchObject({
        kind: "sammler",
        parts: [
          { invoiceId: a.id, amount: 9_750 },
          { invoiceId: b.id, amount: 11_900 },
        ],
      });
    });
  });

  it("liefert die Lastschriften nach Einzugstag und Rechnungsnummer, nicht in der Reihenfolge der Tabelle", async () => {
    // Zwei Dateien zum selben Einzugstag, die spätere Rechnung zuerst: Ohne festgelegte Reihenfolge kämen die Lastschriften,
    // wie Postgres sie liest, und mit ihnen die Teile eines Sammlers (wackelte in der vollen Suite)
    const { a, b } = await lastschriftFirma(sql, "SKR03", "ist", undefined, (a, b) => [[b], [a]]);
    const items = await bank.collectedDirectDebits();
    expect(new Set(items.map((i) => i.collectionDate)).size).toBe(1);
    expect(items.map((i) => i.invoiceId)).toEqual([a.id, b.id]);
  });

  it("liefert die Lastschriften eines früheren Einzugstags vor denen eines späteren, auch mit höherer Rechnungsnummer", async () => {
    // b (höhere Nummer) am 16.11. eingezogen, a (niedrigere Nummer) erst am 18.11.: Der Einzugstag geht der Nummer vor
    const { a, b } = await lastschriftFirma(sql, "SKR03", "ist", undefined, () => []);
    const [account] = await sql`select id from bank_accounts`;
    await bank.createDirectDebitFile(actor, { bankAccountId: account!.id, invoiceIds: [b.id] }, new Date("2026-11-09T08:00:00Z"));
    await bank.createDirectDebitFile(actor, { bankAccountId: account!.id, invoiceIds: [a.id] }, new Date("2026-11-16T08:00:00Z"));
    const items = await bank.collectedDirectDebits();
    expect(items.map((i) => [i.collectionDate, i.invoiceId])).toEqual([
      ["2026-11-16", b.id],
      ["2026-11-18", a.id],
    ]);
  });

  it("ordnet eine CAMT-Sammelgutschrift dem Sammler zu, den Btch/PmtInfId nennt, ohne Angabe dem ersten mit der Summe (#4079)", async () => {
    const { a, b, accountId, invoice } = await lastschriftFirma(sql, "SKR03", "ist");
    const c = await invoice(25_000);
    const d = await invoice(10_000);
    await bank.createDirectDebitFile(actor, { bankAccountId: accountId, invoiceIds: [c.id, d.id] }, new Date("2026-11-09T08:00:00Z"));
    const zweiter = (await bank.collectedDirectDebits()).find((i) => i.invoiceId === c.id)!.paymentInfoId;
    await sammelgutschriftImportieren("2026-11-16", "416.50");
    await sammelgutschriftImportieren("2026-11-17", "416.50", zweiter);
    const rechnungen = async (date: string) => {
      const match = (await bank.transactionDetail(await transactionOn(date)))?.lastschrift;
      return match?.kind === "sammler" ? match.parts.map((p) => p.invoiceId) : match;
    };
    expect(await rechnungen("2026-11-16")).toEqual([a.id, b.id]);
    expect(await rechnungen("2026-11-17")).toEqual([c.id, d.id]);
    await bank.allocateDirectDebitBatch(actor, await transactionOn("2026-11-17"));
    expect(await Promise.all([a, b, c, d].map((r) => open(r.id)))).toEqual([29_750, 11_900, 0, 0]);
  });

  it("lehnt eine Rücklastschrift ab, die nicht zum Umsatz passt", async () => {
    const { a } = await lastschriftFirma(sql, "SKR03", "ist");
    await auszugImportieren([auszugZeile("16.11.26", "Überweisung", "-50,00", false)]);
    await expect(bank.allocateDirectDebitReturn(actor, await transactionOn("2026-11-16"))).rejects.toThrow(
      "Zu diesem Umsatz passt keine zurückgegebene Lastschrift.",
    );
    expect(await open(a.id)).toBe(29_750);
  });
});
