import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { FAELLE, kost1Korrektur, LEHRE, minus, type Position, PV, SIEBEN } from "./test-kost1-korrektur.ts";
import { actor, umgebung } from "./test-korrektur-ausbuchung.ts";

/*
 * Der Kunde zieht die Korrektur von „LEHRE“ (−119,00 €) selbst ab und erledigt mit seiner Zahlung den Rest von Rechnung und
 * Korrektur, bevor sie verrechnet ist (#4268): Die 1.190,00 € sind ganz für „PV“, also 190,00 € Umsatzsteuer, auch nach allem, was folgt.
 */
describe.skipIf(!testDatabaseUrl)("Korrektur schon beim Bezahlen abgezogen, Umsatzsteuer je Kostenstelle (Postgres)", () => {
  const u = umgebung();
  const { firma, rechnung, korrektur, verrechne, zahle, steuer, kennzahlen } = kost1Korrektur(u);
  const IST = FAELLE.filter((f) => f.versteuerung === "ist");
  const MIT_LEISTUNG_ODER_IST = FAELLE.filter((f) => f.leistung || f.versteuerung === "ist");
  const wenigerPv: Position[] = [{ ...PV, netto: -5_000 }];

  const bezahlt = {
    "auf einmal, danach verrechnet": async (id: string) => {
      const erste = await korrektur(id);
      await zahle(id, 119_000, "2026-09-12");
      await verrechne(id, erste, 11_900);
    },
    "in zwei Teilen, danach verrechnet": async (id: string) => {
      await zahle(id, 65_450, "2026-09-10");
      const erste = await korrektur(id);
      await zahle(id, 53_550, "2026-09-12");
      await verrechne(id, erste, 11_900);
    },
    "auf einmal, nie verrechnet": async (id: string) => {
      await korrektur(id);
      await zahle(id, 119_000, "2026-09-12");
    },
    // 654,50 € und 595,00 € bezahlt, 59,50 € erstattet: zusammen ebenfalls 1.190,00 €
    "nach halber Erstattung der Korrektur": async (id: string) => {
      await zahle(id, 65_450, "2026-09-10");
      await zahle(await korrektur(id), -5_950, "2026-09-11");
      await zahle(id, 59_500, "2026-09-12");
    },
  };
  const ABLAEUFE = IST.flatMap((fall) => (Object.keys(bezahlt) as (keyof typeof bezahlt)[]).map((wie) => ({ ...fall, wie })));

  // Die zweite Korrektur nimmt „PV“ 59,50 € zurück, davon ist die Hälfte erstattet: 190,00 € − 4,75 € = 185,25 €
  it.each(ABLAEUFE)(
    "$kontenrahmen/ist, Leistung $leistung, $wie: Die halbe Erstattung einer zweiten Korrektur lässt „LEHRE“ bei null",
    async ({ wie, ...fall }) => {
      await firma(fall);
      const id = await rechnung();
      await bezahlt[wie](id);
      expect((await steuer()).faellig).toEqual({ PV: 19_000 });
      const erstattung = await zahle(await korrektur(id, wenigerPv), -2_975, "2026-10-03");
      expect((await steuer()).faellig).toEqual({ PV: 18_525 });
      expect(await kennzahlen()).toEqual({ PV: [97_500, 18_525], LEHRE: [0, 0], zusammen: [97_500, 18_525] });
      const [zeile] = await u.sql<{ id: string }[]>`select id from allocations where transaction_id = ${erstattung}`;
      await u.bank.reverseAllocation(actor, zeile!.id, "2026-10-04");
      expect((await steuer()).faellig).toEqual({ PV: 19_000 });
    },
    60_000,
  );

  // Von den 1.190,00 € ist die Hälfte erstattet: 95,00 €
  it.each(MIT_LEISTUNG_ODER_IST)(
    "$kontenrahmen/$versteuerung, Leistung $leistung: Verrechnung aufgehoben, storniert und zum Teil erstattet, „LEHRE“ bleibt bei null",
    async (fall) => {
      await firma(fall);
      const id = await rechnung();
      const erste = await korrektur(id);
      await zahle(id, 119_000, "2026-09-12");
      await u.invoices.reverseInvoiceSettlement(actor, await verrechne(id, erste, 11_900), "2026-10-08");
      const storno = await u.invoices.cancelInvoice(actor, id, "2026-10-10");
      await zahle(storno.id, -59_500, "2026-10-12");
      expect((await steuer()).faellig).toEqual({ PV: 9_500 });
      await zahle(storno.id, -59_500, "2026-10-13");
      expect(await steuer()).toEqual({ faellig: {}, nichtFaellig: {} });
    },
    60_000,
  );

  /*
   * Dazu 100,00 € „PV“ zu 7 % (1.416,00 €): Eine Zahlung vor der Verrechnung behält die Sätze der Rechnung und trifft den Rest darum
   * nur zusammen, nicht je Satz. Bezahlt sind 1.297,00 € mit 191,44 € und 6,41 € Umsatzsteuer, alles „PV“, davon gehen 4,75 € ab.
   */
  const ZWEI_SAETZE = MIT_LEISTUNG_ODER_IST.filter((f) => f.leistung && f.versteuerung === "ist").flatMap((fall) =>
    [true, false].flatMap((verrechnet) => ["einzelunternehmen", "gmbh"].map((rechtsform) => ({ ...fall, verrechnet, rechtsform }))),
  );
  it.each(ZWEI_SAETZE)(
    "$rechtsform, $kontenrahmen/ist, verrechnet $verrechnet: Auch bei zwei Steuersätzen bleibt „LEHRE“ bei null",
    async ({ verrechnet, rechtsform, ...fall }) => {
      await firma(fall);
      if (rechtsform === "gmbh") await u.sql`update company set rechtsform = 'gmbh', mehrere_betriebe = false`;
      const id = await rechnung([PV, LEHRE, SIEBEN]);
      const erste = await korrektur(id);
      await zahle(id, 129_700, "2026-09-12");
      if (verrechnet) await verrechne(id, erste, 11_900);
      const zweite = await korrektur(id, wenigerPv);
      await zahle(zweite, -2_975, "2026-10-03");
      expect((await steuer()).faellig).toEqual({ PV: 19_310 });
      await zahle(zweite, -2_975, "2026-10-04");
      expect((await steuer()).faellig).toEqual({ PV: 18_835 });
    },
    60_000,
  );

  // Die Hälfte von „LEHRE“ bleibt berechnet: 1.356,50 € von 1.416,00 € bezahlt, 206,92 € Umsatzsteuer. Davon 59,50 € für „LEHRE“ mit
  // 9,50 €, der Rest ist „PV“; dort gehen 4,75 € ab
  it.each(IST.filter((f) => f.leistung))(
    "$kontenrahmen/ist: Bei zwei Steuersätzen teilt die Zahlung nach dem, was nach der Korrektur berechnet bleibt",
    async (fall) => {
      await firma(fall);
      const id = await rechnung([PV, LEHRE, SIEBEN]);
      await korrektur(id, [{ ...LEHRE, netto: -5_000 }]);
      await zahle(id, 135_650, "2026-09-12");
      await zahle(await korrektur(id, wenigerPv), -2_975, "2026-10-03");
      expect((await steuer()).faellig).toEqual({ PV: 19_267, LEHRE: 950 });
    },
    60_000,
  );

  /*
   * Rechnung wie oben mit 216,00 € Umsatzsteuer, die Zahlung erledigt immer alles. „LEHRE“ ist zurückgenommen, ihre Umsatzsteuer steht
   * also ganz bei „PV“: 216,00 € im Verhältnis von Zahlung und 1.416,00 €.
   */
  it.each(
    IST.filter((f) => f.leistung).flatMap((fall) => [
      { ...fall, was: "auch der Satz von 7 % ganz zurückgenommen", vorher: 0, nimmt: [minus(LEHRE), minus(SIEBEN)], zahlt: 119_000, PV: 18_153 },
      { ...fall, was: "die Hälfte schon vor der Korrektur bezahlt", vorher: 70_800, nimmt: [minus(LEHRE)], zahlt: 58_900, PV: 19_785 },
    ]),
  )(
    "$kontenrahmen/ist, zwei Steuersätze, $was: „LEHRE“ bleibt bei null",
    async ({ was: _, vorher, nimmt, zahlt, PV: pv, ...fall }) => {
      await firma(fall);
      const id = await rechnung([PV, LEHRE, SIEBEN]);
      if (vorher) await zahle(id, vorher, "2026-09-10");
      await korrektur(id, nimmt);
      await zahle(id, zahlt, "2026-09-12");
      expect((await steuer()).faellig).toEqual({ PV: pv });
      await zahle(await korrektur(id, wenigerPv), -2_975, "2026-10-03");
      expect((await steuer()).faellig).toEqual({ PV: pv - 475 });
    },
    60_000,
  );

  // 1.523,00 € mit 223,00 €: Der Kunde zieht nur die 119,00 € ab und bekommt die 107,00 € zurück. 223,00 € × 1.404 / 1.523 − 7,00 € = 198,58 €
  it.each(IST.filter((f) => f.leistung))(
    "$kontenrahmen/ist, zwei Steuersätze: Eine Korrektur abgezogen, die andere erstattet, „LEHRE“ bleibt zu beiden Sätzen bei null",
    async (fall) => {
      await firma(fall);
      const siebenLehre: Position = { ...LEHRE, satz: 700 };
      const id = await rechnung([PV, LEHRE, SIEBEN, siebenLehre]);
      await korrektur(id);
      const erstattet = await korrektur(id, [minus(siebenLehre)]);
      await zahle(id, 140_400, "2026-09-12");
      await zahle(erstattet, -10_700, "2026-10-03");
      expect((await steuer()).faellig).toEqual({ PV: 19_858 });
    },
    60_000,
  );

  /*
   * Stellt die Korrektur „LEHRE“ auf 7 % um (−12,00 €), behält die Zahlung die Sätze der Rechnung: In den 1.404,00 € stecken 1.297,91 € zu
   * 19 % und 106,09 € zu 7 %. „LEHRE“ behält davon ihre 107,00 € zu 19 % (17,08 €), alles andere ist „PV“. Ohne Leistungsdatum bleibt es
   * bei den Erlösen der Rechnung.
   * Die Erstattung der Korrektur nimmt 19,00 € zu 19 % und gibt 7,00 € zu 7 %.
   */
  it.each(IST)(
    "$kontenrahmen/ist, Leistung $leistung: Bei der Umstellung auf einen Satz der Rechnung hat „LEHRE“ brutto, was für sie bezahlt ist",
    async (fall) => {
      await firma(fall);
      const id = await rechnung([PV, LEHRE, SIEBEN]);
      const umstellung = await korrektur(id, [minus(LEHRE), { ...LEHRE, satz: 700 }]);
      await zahle(id, 140_400, "2026-09-12");
      const [pv, lehre] = fall.leistung ? [19_709, 1_708] : [19_533, 1_884];
      expect((await steuer()).faellig).toEqual({ PV: pv, LEHRE: lehre });
      await zahle(umstellung, -1_200, "2026-10-03");
      expect((await steuer()).faellig).toEqual({ PV: pv, LEHRE: lehre! - 1_200 });
    },
    60_000,
  );

  // Nach Storno und voller Erstattung platzt die Zahlung: Der Kunde schuldet die Erstattung, −190,00 €, alles „PV“
  it.each(FAELLE.filter((f) => f.leistung))(
    "$kontenrahmen/$versteuerung: Zahlung nach der Erstattung des Stornos aufgehoben, „LEHRE“ bleibt bei null",
    async (fall) => {
      await firma(fall);
      const id = await rechnung();
      await korrektur(id);
      const zahlung = await zahle(id, 119_000, "2026-09-12");
      await zahle((await u.invoices.cancelInvoice(actor, id, "2026-10-10")).id, -119_000, "2026-10-12");
      const [zeile] = await u.sql<{ id: string }[]>`select id from allocations where transaction_id = ${zahlung}`;
      await u.bank.reverseAllocation(actor, zeile!.id, "2026-10-13");
      expect((await steuer()).faellig).toEqual({ PV: -19_000 });
    },
    60_000,
  );
});
