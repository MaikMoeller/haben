import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { FAELLE, kost1Korrektur, LEHRE, minus, type Position } from "./test-kost1-korrektur.ts";
import { actor, umgebung, umsatz } from "./test-korrektur-ausbuchung.ts";

/*
 * Zahlungen je KOST1, wenn danach etwas aufgehoben wird (#4268): Jede bleibt nach den Erlösen verteilt, die bei ihr galten. Maßstab
 * ist dieselbe Rechnung ohne Leistungsdatum, dort bucht jede Zahlung für sich.
 */
describe.skipIf(!testDatabaseUrl)("Verrechnung, Zahlung oder Ausfall aufgehoben, Umsatzsteuer je Kostenstelle (Postgres)", () => {
  const u = umgebung();
  const { firma, beleg, rechnung, korrektur, verrechne, zahle, steuer, kennzahlen } = kost1Korrektur(u);
  const IST = FAELLE.filter((f) => f.versteuerung === "ist");
  const MIT_LEISTUNG_ODER_IST = FAELLE.filter((f) => f.leistung || f.versteuerung === "ist");
  const aufSieben: Position[] = [minus(LEHRE), { ...LEHRE, satz: 700 }];

  async function storniere(id: string, ...erstattet: number[]) {
    const storno = await u.invoices.cancelInvoice(actor, id, "2026-10-10");
    for (const [i, betrag] of erstattet.entries()) await zahle(storno.id, -betrag, `2026-10-${12 + i}`);
    return storno.id;
  }
  const hebeZahlungAuf = async (transactionId: string, datum: string) => {
    const [zeile] = await u.sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId}`;
    await u.bank.reverseAllocation(actor, zeile!.id, datum);
  };

  /** Umsatz auf die Rechnung, der Rest wird mit ihm ausgebucht */
  async function zahleMitRest(id: string, betrag: number, rest: "skonto" | "forderungsausfall", korrekturen?: string[]) {
    const { allocateWithRest } = await import("../bank/allocation-rest.ts");
    const transactionId = await umsatz(u, betrag, "2026-10-05");
    await allocateWithRest(actor, { transactionId, offen: betrag, target: { kind: "invoice", invoiceId: id }, rest, korrekturen });
    return transactionId;
  }

  // 190,00 € bei „PV“ aus 1.190,00 €, davon bleiben nach 500,00 € Erstattung 110,17 €
  it.each(MIT_LEISTUNG_ODER_IST)(
    "$kontenrahmen/$versteuerung, Leistung $leistung: Auch ohne neuen Steuersatz nimmt die Teilerstattung nach dem Storno die Steuer bei der richtigen KOST1 zurück",
    async (fall) => {
      await firma(fall);
      const id = await rechnung();
      const verrechnung = await verrechne(id, await korrektur(id), 11_900);
      await zahle(id, 119_000, "2026-10-05");
      await u.invoices.reverseInvoiceSettlement(actor, verrechnung, "2026-10-08");
      const storno = await storniere(id, 50_000);
      expect((await steuer()).faellig).toEqual({ PV: 11_017 });
      await zahle(storno, -69_000, "2026-10-14");
      expect(await steuer()).toEqual({ faellig: {}, nichtFaellig: {} });
    },
    60_000,
  );

  // Die zweite Korrektur nimmt 100,00 € zu 7 % zurück; von den 107,00 € sind 50,00 € erstattet, also 3,27 € von 7,00 €
  it.each(IST)(
    "$kontenrahmen/ist, Leistung $leistung: Eine zweite Korrektur nimmt den neuen Satz zurück und wird zum Teil erstattet",
    async (fall) => {
      await firma(fall);
      const id = await rechnung();
      const verrechnung = await verrechne(id, await korrektur(id, aufSieben), 1_200);
      await zahle(id, 129_700, "2026-10-05");
      await u.invoices.reverseInvoiceSettlement(actor, verrechnung, "2026-10-08");
      const zweite = await beleg([{ ...LEHRE, netto: -10_000, satz: 700 }], "2026-10-09", id);
      await zahle(zweite, -5_000, "2026-10-12");
      expect((await steuer()).faellig).toEqual({ PV: 19_000, LEHRE: 373 });
      await zahle(zweite, -5_700, "2026-10-13");
      expect((await steuer()).faellig).toEqual({ PV: 19_000 });
    },
    60_000,
  );

  // 648,50 € der 1.297,00 € bezahlt: 95,00 € und 3,50 €. Nach 250,00 € Erstattung bleiben 398,50 €, also 58,38 € und 2,15 €
  it.each(IST)(
    "$kontenrahmen/ist, Leistung $leistung: Ein Forderungsausfall, den man erst nach der Verrechnung aufhebt, zählt nicht als letzte Zahlung",
    async (fall) => {
      await firma(fall);
      const id = await rechnung();
      const verrechnung = await verrechne(id, await korrektur(id, aufSieben), 1_200);
      await zahle(id, 64_850, "2026-10-05");
      await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-10-06" });
      await u.invoices.reverseInvoiceSettlement(actor, verrechnung, "2026-10-08");
      const [ausfall] = await u.sql<{ id: string }[]>`select id from write_offs where invoice_id = ${id}`;
      await u.bank.reverseWriteOff(actor, ausfall!.id, "2026-10-09");
      const storno = await storniere(id, 25_000);
      expect((await steuer()).faellig).toEqual({ PV: 5_838, LEHRE: 215 });
      await zahle(storno, -39_850, "2026-10-14");
      expect(await steuer()).toEqual({ faellig: {}, nichtFaellig: {} });
    },
    60_000,
  );

  it.each(IST)(
    "$kontenrahmen/ist, Leistung $leistung: Wird die Zahlung nach der Verrechnung aufgehoben, bleibt die davor verteilt, wie sie gebucht ist",
    async (fall) => {
      await firma(fall);
      const id = await rechnung();
      await zahle(id, 65_450, "2026-09-10");
      await verrechne(id, await korrektur(id), 11_900);
      const spaeter = await zahle(id, 23_800, "2026-10-05");
      expect((await steuer()).faellig).toEqual({ PV: 14_250 });
      await hebeZahlungAuf(spaeter, "2026-10-06");
      expect((await steuer()).faellig).toEqual({ PV: 9_500, LEHRE: 950 });
      await zahle(id, 53_550, "2026-10-07");
      expect(await steuer()).toEqual({ faellig: { PV: 19_000 }, nichtFaellig: {} });
    },
    60_000,
  );

  // Das Skonto mindert auch den Satz der Korrektur; die Zahlung nach dem Aufheben gleicht das aus
  it.each(MIT_LEISTUNG_ODER_IST)(
    "$kontenrahmen/$versteuerung, Leistung $leistung: Skonto nach der Verrechnung, beides aufgehoben, storniert und erstattet",
    async (fall) => {
      await firma(fall);
      const id = await rechnung();
      const verrechnung = await verrechne(id, await korrektur(id, aufSieben), 1_200);
      await u.bank.writeOff(actor, { kind: "skonto", invoiceId: id, date: "2026-10-05", amount: 2_597 });
      await u.invoices.reverseInvoiceSettlement(actor, verrechnung, "2026-10-06");
      await zahle(id, 53_432, "2026-10-07");
      const [skonto] = await u.sql<{ id: string }[]>`select id from write_offs where invoice_id = ${id}`;
      await u.bank.reverseWriteOff(actor, skonto!.id, "2026-10-08");
      await storniere(id, 20_000, 33_432);
      expect(await steuer()).toEqual({ faellig: {}, nichtFaellig: {} });
    },
    60_000,
  );

  it.each(IST)(
    "$kontenrahmen/ist, Leistung $leistung: Wird eine Bareinnahme nach der Verrechnung aufgehoben, bleibt die Zahlung davor verteilt, wie sie gebucht ist",
    async (fall) => {
      await firma(fall);
      const id = await rechnung();
      await zahle(id, 65_450, "2026-09-10");
      await verrechne(id, await korrektur(id), 11_900);
      const bar = await u.bank.createCashInvoiceEntry(actor, { invoiceId: id, date: "2026-10-05", amount: 23_800 }, "2026-10-05");
      expect((await steuer()).faellig).toEqual({ PV: 14_250 });
      await u.bank.reverseCashEntry(actor, bar.id, "2026-10-06");
      expect((await steuer()).faellig).toEqual({ PV: 9_500, LEHRE: 950 });
    },
    60_000,
  );

  // 654,50 € und 119,00 € bleiben, 123,50 € Umsatzsteuer, nach der Verrechnung ganz für „PV“. Ohne Leistungsdatum nimmt die Aufhebung ihre
  // Buchung genau zurück, auch die 9,50 €, die sie von „LEHRE“ zu „PV“ gebracht hatte
  it.each(IST.flatMap((fall) => [true, false].map((aufgehoben) => ({ ...fall, aufgehoben }))))(
    "$kontenrahmen/ist, Leistung $leistung, Verrechnung aufgehoben $aufgehoben: Wird die erste von zwei Zahlungen nach der Verrechnung aufgehoben, bleibt verteilt, was die zweite verteilt hat",
    async ({ aufgehoben, ...fall }) => {
      await firma(fall);
      const id = await rechnung();
      await zahle(id, 65_450, "2026-09-10");
      const verrechnung = await verrechne(id, await korrektur(id), 11_900);
      const erste = await zahle(id, 23_800, "2026-10-01");
      await zahle(id, 11_900, "2026-10-02");
      if (aufgehoben) await u.invoices.reverseInvoiceSettlement(actor, verrechnung, "2026-10-03");
      await hebeZahlungAuf(erste, "2026-10-04");
      expect((await steuer()).faellig).toEqual(fall.leistung ? { PV: 12_350 } : { PV: 11_400, LEHRE: 950 });
    },
    60_000,
  );

  // Vor der Verrechnung 119,00 € bezahlt, 17,27 € und 1,73 €, oder 654,50 €, 95,00 € und 9,50 €
  it.each(
    IST.flatMap((fall) => [
      { ...fall, rest: "forderungsausfall" as const, davor: 11_900, betrag: 11_900, erwartet: { PV: 1_727, LEHRE: 173 } },
      { ...fall, rest: "skonto" as const, davor: 65_450, betrag: 52_479, erwartet: { PV: 9_500, LEHRE: 950 } },
    ]),
  )(
    "$kontenrahmen/ist, Leistung $leistung: Wird die Zahlung samt $rest aufgehoben, bleibt die davor verteilt, wie sie gebucht ist",
    async ({ rest, davor, betrag, erwartet, ...fall }) => {
      await firma(fall);
      const id = await rechnung();
      await zahle(id, davor, "2026-09-10");
      await verrechne(id, await korrektur(id), 11_900);
      await hebeZahlungAuf(await zahleMitRest(id, betrag, rest), "2026-10-06");
      expect((await steuer()).faellig).toEqual(erwartet);
    },
    60_000,
  );

  it.each(IST)(
    "$kontenrahmen/ist, Leistung $leistung: Bleibt der Rest nach der aufgehobenen Zahlung ausgefallen, mindert er nur die KOST1, auf die er gebucht ist",
    async (fall) => {
      await firma(fall);
      const id = await rechnung();
      await zahle(id, 11_900, "2026-09-10");
      await verrechne(id, await korrektur(id), 11_900);
      const zweite = await zahle(id, 11_900, "2026-10-01");
      await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-10-05" });
      await hebeZahlungAuf(zweite, "2026-10-06");
      expect((await steuer()).faellig).toEqual({ PV: 1_727, LEHRE: 173 });
      const { PV, LEHRE } = await kennzahlen();
      expect([PV[1], LEHRE[1]]).toEqual([1_727, 173]);
    },
    60_000,
  );

  // 238,00 €: 34,55 € und 3,45 €; die zweite Korrektur nimmt 9,50 € bei „PV“ zurück
  it.each(IST)(
    "$kontenrahmen/ist, Leistung $leistung: Ein Forderungsausfall nach der Verrechnung verschiebt nichts, wenn eine zweite Korrektur erstattet wird",
    async (fall) => {
      await firma(fall);
      const id = await rechnung();
      await zahle(id, 23_800, "2026-09-10");
      await verrechne(id, await korrektur(id), 11_900);
      await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-10-01", amount: 59_500 });
      await zahle(await korrektur(id, [{ netto: -5_000, satz: 1900, kost1: "PV" }]), -5_950, "2026-10-05");
      expect((await steuer()).faellig).toEqual({ PV: 2_505, LEHRE: 345 });
    },
    60_000,
  );

  // 1.178,10 € sind 188,10 € bei „PV“; die zweite Korrektur nimmt dort 9,50 € zurück, erst zur Hälfte
  it.each(MIT_LEISTUNG_ODER_IST)(
    "$kontenrahmen/$versteuerung, Leistung $leistung: Zahlung nach Abzug von Korrektur und Skonto, eine zweite Korrektur zum Teil erstattet",
    async (fall) => {
      await firma(fall);
      const id = await rechnung();
      await zahleMitRest(id, 117_810, "skonto", [await korrektur(id)]);
      expect((await steuer()).faellig).toEqual({ PV: 18_810 });
      const zweite = await korrektur(id, [{ netto: -5_000, satz: 1900, kost1: "PV" }]);
      await zahle(zweite, -2_975, "2026-10-12");
      expect((await steuer()).faellig).toEqual({ PV: 18_335 });
      await zahle(zweite, -2_975, "2026-10-13");
      expect(await steuer()).toEqual({ faellig: { PV: 17_860 }, nichtFaellig: {} });
    },
    60_000,
  );
});
