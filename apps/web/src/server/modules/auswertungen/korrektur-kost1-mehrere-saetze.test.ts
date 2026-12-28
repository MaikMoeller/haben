import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { FAELLE, kost1Korrektur, type Position } from "./test-kost1-korrektur.ts";
import { umgebung } from "./test-korrektur-ausbuchung.ts";

/*
 * Rechnungen mit mehreren Steuersätzen, die der Kunde nach einer Korrektur ohne sie bezahlt (#4268). Was zu einem Satz fehlt, gibt zuerst
 * ab, wem zu einem anderen schon mehr als ihr Entgelt zugefallen ist, und behält das dafür. Zu einem Satz, zu dem nichts bezahlt ist,
 * bleibt nichts stehen. Die Zahlung teilt sich wie die Rechnung, die Beträge unten sind brutto.
 */
describe.skipIf(!testDatabaseUrl)("Rechnung mit mehreren Steuersätzen, Umsatzsteuer je Kostenstelle nach einer Korrektur (Postgres)", () => {
  const u = umgebung();
  const { firma, rechnung, korrektur, zahle, verrechne, steuer } = kost1Korrektur(u);
  const pos = (kost1: Position["kost1"], satz: Position["satz"], netto: number): Position => ({ kost1, satz, netto });
  const FORMEN = FAELLE.filter((f) => f.leistung && f.versteuerung === "ist").flatMap((fall) =>
    (["einzelunternehmen", "gmbh"] as const).map((rechtsform) => ({ ...fall, rechtsform })),
  );
  const alsFirma = async ({ rechtsform, ...fall }: (typeof FORMEN)[number]) => {
    await firma(fall);
    await u.sql`update company set rechtsform = ${rechtsform}, mehrere_betriebe = ${rechtsform !== "gmbh"}`;
  };

  const ABLAEUFE = [
    // 1.208,72 € zu 19 %, 543,42 € zu 7 %, 507,87 € zu 0 %. Zu viel sind 18,72 € zu 19 % („PV“) und die 0 % („LEHRE“), zu 7 % fehlen 526,58 €.
    // „PV“ gibt dort nur 18,72 € ab, nicht so viel, wie ihr von den 19 % zugefallen ist: 2,99 € + 33,78 €. „LEHRE“: 190,00 € + 1,77 €
    {
      was: "ein Satz kaum zu viel bezahlt, „PV“ zu 19 % zurück",
      zeilen: [pos("PV", 1900, 100_000), pos("LEHRE", 1900, 100_000), pos("PV", 700, 50_000), pos("LEHRE", 700, 50_000), pos("LEHRE", 0, 100_000)],
      zurueck: [[pos("PV", 1900, -100_000), pos("LEHRE", 0, -100_000)]],
      zahlt: 226_000,
      je: { PV: 3_677, LEHRE: 19_177 },
    },
    // 611,76 € zu 19 %, 550,07 € zu 7 %, 1.028,17 € zu 0 %. Zu viel sind die 7 % („LEHRE“) und 28,17 € zu 0 % („PV“). „PV“ hat 566,83 € zu
    // 19 % (90,50 €), „LEHRE“ 44,93 € zu 19 % und die 7 % (7,17 € + 35,99 €)
    {
      was: "ein Satz kaum zu viel bezahlt, „PV“ zu 0 % zurück",
      zeilen: [pos("PV", 1900, 50_000), pos("LEHRE", 1900, 50_000), pos("LEHRE", 700, 100_000), pos("PV", 0, 100_000), pos("LEHRE", 0, 100_000)],
      zurueck: [[pos("LEHRE", 700, -100_000), pos("PV", 0, -100_000)]],
      zahlt: 219_000,
      je: { PV: 9_050, LEHRE: 4_316 },
    },
    // Zu viel sind 818,84 € zu 0 %, je 409,42 € bei „PV“ und „LEHRE“; zu 19 % fehlen 431,16 €, zu 7 % 387,68 €. „LEHRE“ kann nur zu 19 % abgeben,
    // „PV“ gibt darum dort 21,74 € und die 7 % ab: 186,53 € + 44,64 €. „LEHRE“ hat 780,58 € zu 19 %, ohne Kostenstelle bleibt alles
    {
      was: "zu 7 % kann „LEHRE“ nichts abgeben",
      zeilen: [
        pos("PV", 1900, 100_000),
        pos("LEHRE", 1900, 100_000),
        pos("PV", 700, 100_000),
        pos(undefined, 700, 100_000),
        pos("PV", 0, 50_000),
        pos("LEHRE", 0, 50_000),
      ],
      zurueck: [[pos("PV", 0, -50_000), pos("LEHRE", 0, -50_000)]],
      zahlt: 452_000,
      je: { PV: 23_117, LEHRE: 12_463, ohne: 7_000 },
    },
    // Alles ist zu 19 % bezahlt. „PV“ stehen 1.070,00 € zu (170,84 €), ohne Kostenstelle 238,00 € − 53,50 € = 184,50 € (29,46 €)
    {
      was: "„PV“ auf 7 % umgestellt, dazu ein Nachlass zu 7 % ohne Kostenstelle",
      zeilen: [pos("PV", 1900, 100_000), pos(undefined, 1900, 20_000)],
      zurueck: [[pos("PV", 1900, -100_000), pos("PV", 700, 100_000), pos(undefined, 700, -5_000)]],
      zahlt: 125_450,
      je: { PV: 17_084, ohne: 2_946 },
    },
    // 837,62 € zu 19 %, 703,88 € zu 0 %. „LEHRE“ fehlen zu 0 % 296,12 € (47,28 €), „PV“ stehen 595,00 € − 53,50 € = 541,50 € zu (86,46 €)
    {
      was: "Nachlass bei „PV“ zu 7 %, zu denen die Rechnung nichts hat",
      zeilen: [pos("PV", 1900, 100_000), pos("LEHRE", 0, 100_000)],
      zurueck: [[pos("PV", 1900, -50_000), pos("PV", 700, -5_000)]],
      zahlt: 154_150,
      je: { PV: 8_646, LEHRE: 4_728 },
    },
    // Ohne Kostenstelle gibt es nur den Nachlass: Seine 53,50 € stehen zu den 19 %, zu denen gezahlt ist (−8,54 €), „PV“ behält 1.190,00 €
    {
      was: "nur der Nachlass ohne Kostenstelle, zu 7 %",
      zeilen: [pos("PV", 1900, 100_000)],
      zurueck: [[pos(undefined, 700, -5_000)]],
      zahlt: 113_650,
      je: { PV: 19_000, ohne: -854 },
    },
  ];
  it.each(FORMEN.flatMap((fall) => ABLAEUFE.map((ablauf) => ({ ...fall, ...ablauf }))))(
    "$kontenrahmen/ist, $rechtsform: $was",
    async ({ was: _, zeilen, zurueck, zahlt, je, ...fall }) => {
      await alsFirma(fall);
      const id = await rechnung(zeilen);
      for (const positionen of zurueck) await korrektur(id, positionen);
      await zahle(id, zahlt, "2026-09-20");
      expect((await steuer()).faellig).toEqual(je);
    },
    60_000,
  );

  /*
   * „LEHRE“ nimmt 1.500,00 € zu 0 % zurück. Bezahlt sind 1.688,68 € zu 19 %, 911,03 € zu 7 % und 1.064,29 € zu 0 %. „LEHRE“ gibt dafür zu 19 %
   * die fehlenden 691,32 € ab (498,68 €, 79,62 €); zu 7 % fehlen „PV“ 310,81 € und ohne Kostenstelle 62,16 €: 190,00 € + 49,67 € und 9,93 €.
   * Danach gehen 21,40 € zu 7 % ohne Kostenstelle zurück und werden erstattet (1,40 €). Die anderen ändern sich nicht.
   */
  it.each(FORMEN)(
    "$kontenrahmen/ist, $rechtsform: Eine zweite Korrektur ohne Kostenstelle verschiebt nichts zwischen „PV“ und „LEHRE“",
    async (fall) => {
      await alsFirma(fall);
      const id = await rechnung([
        pos("PV", 1900, 100_000),
        pos("PV", 700, 100_000),
        pos("LEHRE", 1900, 100_000),
        pos("LEHRE", 0, 150_000),
        pos(undefined, 700, 20_000),
      ]);
      await korrektur(id, [pos("LEHRE", 0, -150_000)]);
      await zahle(id, 366_400, "2026-09-20");
      expect((await steuer()).faellig).toEqual({ PV: 23_967, LEHRE: 7_962, ohne: 993 });
      await zahle(await korrektur(id, [pos(undefined, 700, -2_000)]), -2_140, "2026-09-25");
      expect((await steuer()).faellig).toEqual({ PV: 23_967, LEHRE: 7_962, ohne: 853 });
    },
    60_000,
  );

  /*
   * Eine Korrektur stellt eine Position auf einen anderen Satz um, der Kunde zieht das selbst ab. Eine zweite nimmt davon zum neuen Satz etwas
   * zurück und wird erstattet. Danach hat jede Kostenstelle brutto schon ihr Entgelt: Die andere behält ihre Umsatzsteuer.
   */
  const UMGESTELLT = [
    // 1.126,81 € zu 19 % und 1.013,19 € zu 7 %. „PV“ hat 1.070,00 € zu 19 %, „LEHRE“ 56,81 € zu 19 % und die 7 %. Danach „PV“ −535,00 € zu 7 % (−35,00 €)
    {
      was: "„PV“ auf 7 % umgestellt, davon die Hälfte zurück",
      zeilen: [pos("PV", 1900, 100_000), pos("LEHRE", 700, 100_000)],
      erste: [pos("PV", 1900, -100_000), pos("PV", 700, 100_000)],
      abzug: 12_000,
      zahlt: 214_000,
      davor: { PV: 17_084, LEHRE: 7_535 },
      zweite: [pos("PV", 700, -50_000)],
      erstattet: 53_500,
      danach: { PV: 13_584, LEHRE: 7_535 },
    },
    // 1.725,61 € zu 19 %, 1.034,39 € zu 7 %. „LEHRE“ hat 535,61 € zu 19 % und die 7 % (85,52 € + 67,67 €), auch nach −500,00 € zu 0 %
    {
      was: "eine von zwei Positionen „LEHRE“ auf 0 % umgestellt, danach ganz zurück",
      zeilen: [pos("PV", 1900, 100_000), pos("LEHRE", 700, 100_000), pos("LEHRE", 1900, 50_000)],
      erste: [pos("LEHRE", 1900, -50_000), pos("LEHRE", 0, 50_000)],
      abzug: 9_500,
      zahlt: 276_000,
      davor: { PV: 19_000, LEHRE: 15_319 },
      zweite: [pos("LEHRE", 0, -50_000)],
      erstattet: 50_000,
      danach: { PV: 19_000, LEHRE: 15_319 },
    },
  ];
  it.each(FORMEN.flatMap((fall) => UMGESTELLT.flatMap((ablauf) => [true, false].map((verrechnet) => ({ ...fall, ...ablauf, verrechnet })))))(
    "$kontenrahmen/ist, $rechtsform, verrechnet $verrechnet: $was",
    async ({ was: _, zeilen, erste, abzug, zahlt, davor, zweite, erstattet, danach, verrechnet, ...fall }) => {
      await alsFirma(fall);
      const id = await rechnung(zeilen);
      const umgestellt = await korrektur(id, erste);
      await zahle(id, zahlt, "2026-09-20");
      if (verrechnet) await verrechne(id, umgestellt, abzug, "2026-09-21");
      expect((await steuer()).faellig).toEqual(davor);
      await zahle(await korrektur(id, zweite), -erstattet, "2026-09-25");
      expect((await steuer()).faellig).toEqual(danach);
    },
    60_000,
  );
});
