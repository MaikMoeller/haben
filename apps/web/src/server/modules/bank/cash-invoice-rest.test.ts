import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { ACTOR, sperrtest } from "../../testdaten/test-banksperren.ts";

/*
 * „Rest als Skonto ausbuchen“ bei einer Bareinnahme, deren Rechnung sich inzwischen geändert hat, wie im Bankabgleich
 * (veralteter-rest-posten.test.ts): Das Formular schickt den Rest mit, den es nennt. Wäre jetzt ein anderer auszubuchen, bucht
 * der Server nichts, auch nicht die Bareinnahme. Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Bareinnahme mit dem angezeigten Rest als Skonto (Postgres)", { timeout: 30_000 }, () => {
  let sql: postgres.Sql;
  let bank: typeof import("./index.ts");
  const { einrichten, zeile, kontoMit, gleichzeitig, festeRechnung, zuordnung } = sperrtest();
  const HEUTE = "2026-10-20";

  beforeAll(async () => {
    ({ sql, bank } = await einrichten("SKR03", "ist"));
  }, 60_000);
  afterAll(() => sql?.end());

  const bar = async (invoiceId: string, amount: number) => (await bank.createCashInvoiceEntry(ACTOR, { invoiceId, date: HEUTE, amount }, HEUTE)).id;
  const ueberwiesen = async (invoiceId: string, amount: number) => {
    const transactionId = (await kontoMit("fints", [zeile("2026-10-19", crypto.randomUUID(), amount)])).ids[0]!;
    await bank.allocate(ACTOR, { transactionId, kind: "invoice", invoiceId, amount });
    return transactionId;
  };

  /** 60,00 € bar auf die Rechnung, der Rest als Skonto */
  const kassieren = (invoiceId: string, restBetrag?: number) =>
    bank.createCashInvoiceEntry(ACTOR, { invoiceId, date: HEUTE, amount: 60_00, skonto: true, restBetrag }, HEUTE);
  const ausgebucht = async (invoiceId: string) =>
    (await sql<{ amount: number }[]>`select amount from write_offs where invoice_id = ${invoiceId}`).map((z) => Number(z.amount));
  /** Alles, was eine Bareinnahme schreibt: Kassenbuch, Ausbuchungen und Journal */
  const gebucht = async () =>
    (
      await sql`select (select count(*) from cash_entries)::int as kasse, (select count(*) from write_offs)::int as ausbuchungen,
      (select count(*) from journal_entries)::int as journal`
    )[0];

  /** Von 119,00 € sind 50,00 € gezahlt; 60,00 € bar lassen 9,00 € Rest, den das Formular nennt. Dann ändert sich die Rechnung. */
  it.each<[string, (id: string) => Promise<() => Promise<unknown>>, string, number]>([
    [
      "Überweisung aufgehoben",
      async (id) => {
        const umsatz = await ueberwiesen(id, 50_00);
        return async () => bank.reverseAllocation(ACTOR, await zuordnung(umsatz));
      },
      "59,00",
      59_00,
    ],
    [
      "Barzahlung storniert",
      async (id) => {
        const erste = await bar(id, 50_00);
        return () => bank.reverseCashEntry(ACTOR, erste, HEUTE);
      },
      "59,00",
      59_00,
    ],
    [
      "weitere Zahlung über 5,00 €",
      async (id) => {
        await ueberwiesen(id, 50_00);
        return () => ueberwiesen(id, 5_00);
      },
      "4,00",
      4_00,
    ],
  ])("%s: mit dem alten Rest abgewiesen, mit dem neuen gebucht", async (_, zahlen, euro, jetzt) => {
    const invoiceId = await festeRechnung(100_00);
    await (await zahlen(invoiceId))();
    const vorher = await gebucht();
    await expect(kassieren(invoiceId, 9_00)).rejects.toThrow(new RegExp(`Auszubuchen wären jetzt ${euro}\\s€, nicht 9,00\\s€\\. Gebucht wurde nichts`));
    expect(await gebucht()).toEqual(vorher);
    await kassieren(invoiceId, jetzt);
    expect(await ausgebucht(invoiceId)).toEqual([jetzt]);
  });

  it("den Rest hat inzwischen jemand gezahlt: Die Meldung nennt die Änderung", async () => {
    const invoiceId = await festeRechnung(100_00);
    await ueberwiesen(invoiceId, 59_00);
    await expect(kassieren(invoiceId, 9_00)).rejects.toThrow(/Auszubuchen wären jetzt 0,00\s€, nicht 9,00\s€/);
  });

  it("ohne den angezeigten Rest, etwa aus einem Formular von vor dem Update, wird nichts gebucht", async () => {
    const invoiceId = await festeRechnung(100_00);
    const vorher = await gebucht();
    await expect(kassieren(invoiceId)).rejects.toThrow(/Der Rest fehlt.*Lade die Seite neu/);
    expect(await gebucht()).toEqual(vorher);
  });

  it("abgewiesen, wenn die andere Zahlung gerade aufgehoben wird", async () => {
    const invoiceId = await festeRechnung(100_00);
    const andere = await zuordnung(await ueberwiesen(invoiceId, 50_00));
    const fehler = await gleichzeitig(
      (halter) => halter`select id from invoices where id = ${invoiceId} for update`,
      () => bank.reverseAllocation(ACTOR, andere),
      () => kassieren(invoiceId, 9_00),
    );
    expect(fehler).toEqual([expect.stringMatching(/Auszubuchen wären jetzt 59,00\s€/)]);
    expect(await ausgebucht(invoiceId)).toEqual([]);
  });
});
