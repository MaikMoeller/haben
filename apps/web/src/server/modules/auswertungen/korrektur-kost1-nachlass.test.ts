import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { FAELLE, kost1Korrektur, LEHRE, minus, OHNE, type Position, PV, SIEBEN } from "./test-kost1-korrektur.ts";
import { actor, umgebung } from "./test-korrektur-ausbuchung.ts";

/*
 * Ein Nachlass ohne Kostenstelle, in der Rechnung oder als Korrektur: Das Entgelt ohne Kostenstelle ist negativ. Der Kunde zieht eine
 * weitere Korrektur selbst ab und zahlt den Rest. Dann hat auch hier jede Kostenstelle brutto ihr Entgelt, und der Nachlass bleibt ohne (#4268).
 */
describe.skipIf(!testDatabaseUrl)("Nachlass ohne Kostenstelle, Umsatzsteuer je Kostenstelle (Postgres, #4268)", () => {
  const u = umgebung();
  const { firma, rechnung, korrektur, verrechne, zahle, steuer } = kost1Korrektur(u);
  const FORMEN = FAELLE.filter((f) => f.leistung && f.versteuerung === "ist").flatMap((fall) =>
    (["einzelunternehmen", "gmbh"] as const).map((rechtsform) => ({ ...fall, rechtsform })),
  );
  const alsFirma = async ({ rechtsform, ...fall }: (typeof FORMEN)[number]) => {
    await firma(fall);
    if (rechtsform === "gmbh") await u.sql`update company set rechtsform = 'gmbh', mehrere_betriebe = false`;
  };

  /*
   * „PV“ 1.000,00 € zu 19 % und 1.000,00 € zu 7 %, „LEHRE“ 100,00 € zu 7 %, Nachlass 50,00 € zu 7 %: 2.313,50 €. Die Korrektur nimmt „PV“
   * 595,00 € zurück, bezahlt sind 1.718,50 €. Die Zahlung behält die Sätze der Rechnung, das sind 195,73 € Umsatzsteuer: „LEHRE“ hat 107,00 €
   * zu 7 % (7,00 €), der Nachlass −53,50 € (−3,50 €), der Rest ist „PV“.
   */
  const siebenPv: Position = { ...PV, satz: 700 };
  const siebenLehre: Position = { ...LEHRE, satz: 700 };
  const nachlass: Position = { netto: -5_000, satz: 700 };
  const mitNachlass = {
    "als Zeile der Rechnung": () => rechnung([PV, siebenPv, siebenLehre, nachlass]),
    "als verrechnete Korrektur": async () => {
      const id = await rechnung([PV, siebenPv, siebenLehre]);
      await verrechne(id, await korrektur(id, [nachlass]), 5_350);
      return id;
    },
  };
  const WEGE = FORMEN.flatMap((fall) => (Object.keys(mitNachlass) as (keyof typeof mitNachlass)[]).map((wie) => ({ ...fall, wie })));
  it.each(WEGE)(
    "$rechtsform, $kontenrahmen/ist, Nachlass $wie: „LEHRE“ behält ihre Umsatzsteuer, der Nachlass seine Minderung",
    async ({ wie, ...fall }) => {
      await alsFirma(fall);
      const id = await mitNachlass[wie]();
      await korrektur(id, [{ ...PV, netto: -50_000 }]);
      await zahle(id, 171_850, "2026-09-20");
      expect((await steuer()).faellig).toEqual({ PV: 19_223, LEHRE: 700, ohne: -350 });
    },
    60_000,
  );

  /*
   * „PV“ 1.190,00 € zu 19 %, „LEHRE“ 535,00 € zu 7 %, Nachlass 119,00 € zu 19 % verrechnet. „LEHRE“ gehen 53,50 € ab, bezahlt sind 1.552,50 €:
   * 1.035,33 € zu 19 % und 517,17 € zu 7 %. „LEHRE“ hat 481,50 € zu 7 % (31,50 €). Zu 19 % fehlen 35,67 €, das trifft
   * „PV“, die dafür den Rest zu 7 % bekommt: 1.154,33 € und 35,67 € (184,31 € + 2,33 €). Der Nachlass zählt ganz: −119,00 € (−19,00 €).
   */
  it.each(FORMEN)(
    "$rechtsform, $kontenrahmen/ist: Der Nachlass mindert zuerst zu seinem Satz",
    async (fall) => {
      await alsFirma(fall);
      const id = await rechnung([PV, { ...siebenLehre, netto: 50_000 }]);
      await verrechne(id, await korrektur(id, [{ netto: -10_000, satz: 1900 }]), 11_900);
      await korrektur(id, [{ ...siebenLehre, netto: -5_000 }]);
      await zahle(id, 155_250, "2026-09-20");
      expect((await steuer()).faellig).toEqual({ PV: 18_664, LEHRE: 3_150, ohne: -1_900 });
    },
    60_000,
  );

  /*
   * „PV“ 1.190,00 € und „LEHRE“ 119,00 € zu 19 %, „LEHRE“ und ohne Kostenstelle je 107,00 € zu 7 %, Nachlass 59,50 € zu 19 %: 1.463,50 €. Die
   * 7 % sind ganz zurückgenommen, bezahlt sind 1.249,50 €: 1.066,79 € zu 19 % und 182,71 € zu 7 %. Davon behält „LEHRE“ ihre 91,36 €; die
   * anderen 91,35 € bekommt nicht der Nachlass, sondern wer zu 19 % etwas berechnet hat, 1.190,00 € „PV“ und bei „LEHRE“ noch 27,64 €.
   * „LEHRE“: 93,43 € zu 7 % und 25,57 € zu 19 % (6,11 € + 4,08 €), Nachlass: −59,50 € zu 19 % (−9,50 €), der Rest ist „PV“.
   */
  it.each(FORMEN)(
    "$rechtsform, $kontenrahmen/ist: Der Nachlass bleibt bei seinem Satz, auch wenn ohne Kostenstelle schon etwas zu einem anderen bezahlt ist",
    async (fall) => {
      await alsFirma(fall);
      const siebenOhne: Position = { ...OHNE, satz: 700 };
      const id = await rechnung([PV, LEHRE, siebenLehre, siebenOhne, { netto: -5_000, satz: 1900 }]);
      await korrektur(id, [minus(siebenLehre), minus(siebenOhne)]);
      await zahle(id, 124_950, "2026-09-20");
      expect((await steuer()).faellig).toEqual({ PV: 18_159, LEHRE: 1_019, ohne: -950 });
    },
    60_000,
  );

  /*
   * Wer den Nachlass trägt, hat zu einem anderen Satz auch eine eigene Position. Zu jedem Satz zählt zuerst das Entgelt, der Nachlass also zu
   * seinem Satz und die Position zu ihrem. Nur bezahlte Umsatzsteuer: Umsatzsteuer der Rechnung × bezahlt / Rechnung.
   */
  const pos = (kost1: Position["kost1"], satz: Position["satz"], netto: number): Position => ({ kost1, satz, netto });
  const EIGENE_POSITION = [
    // 174,92 €, davon 123,66 € zu 19 %. Ohne: 595,00 € zu 19 % und −107,00 € zu 7 % (95,00 € − 7,00 €), beide Sätze gehen auf
    {
      was: "Nachlass zu 7 %, Position zu 19 %",
      zeilen: [pos(undefined, 1900, 50_000), pos("PV", 1900, 30_000), pos("PV", 700, 100_000), pos(undefined, 700, -10_000)],
      zurueck: [[pos("PV", 1900, -30_000)]],
      zahlt: 155_800,
      je: { PV: 8_692, ohne: 8_800 },
    },
    {
      was: "ebenso, der Nachlass bei „LEHRE“",
      zeilen: [pos("LEHRE", 1900, 50_000), pos("PV", 1900, 30_000), pos("PV", 700, 100_000), pos("LEHRE", 700, -10_000)],
      zurueck: [[pos("PV", 1900, -30_000)]],
      zahlt: 155_800,
      je: { PV: 8_692, LEHRE: 8_800 },
    },
    // 165,96 €. Ohne: 535,50 € zu 19 % und −107,00 € zu 7 % (85,50 € − 7,00 €)
    {
      was: "Nachlass zu beiden Sätzen",
      zeilen: [pos(undefined, 1900, 50_000), pos("PV", 1900, 30_000), pos("PV", 700, 100_000), pos(undefined, 700, -10_000), pos(undefined, 1900, -5_000)],
      zurueck: [[pos("PV", 1900, -30_000)]],
      zahlt: 149_850,
      je: { PV: 8_746, ohne: 7_850 },
    },
    // 158,69 €. Ohne: 595,00 € zu 19 % (95,00 €)
    {
      was: "Nachlass zu 0 %, Position zu 19 %",
      zeilen: [pos(undefined, 1900, 50_000), PV, pos("PV", 0, 100_000), pos(undefined, 0, -10_000)],
      zurueck: [[minus(PV)]],
      zahlt: 149_500,
      je: { PV: 6_369, ohne: 9_500 },
    },
    // 111,60 €. Ohne: 119,00 € zu 19 % und −107,00 € zu 7 % (19,00 € − 7,00 €)
    {
      was: "Nachlass als zweite Korrektur, beide selbst abgezogen",
      zeilen: [pos("PV", 1900, 50_000), pos("PV", 700, 100_000), OHNE],
      zurueck: [[pos("PV", 1900, -50_000)], [pos(undefined, 700, -10_000)]],
      zahlt: 108_200,
      je: { PV: 9_960, ohne: 1_200 },
    },
    // 132,28 €: 787,06 € zu 19 %, 101,10 € zu 7 %, 944,84 € zu 0 %. Zu 0 % fehlen „PV“ 55,16 €, zu 19 % ohne Kostenstelle 45,94 €; dafür
    // bekommen sie die 7 % (3,61 € und 3,01 €). „PV“: −57,00 € + 3,61 €, ohne: 1.144,06 € zu 19 % (182,67 €) + 3,01 €
    {
      was: "Nachlass bei „PV“ zu 19 %, der zu 0 % noch etwas fehlt",
      zeilen: [pos(undefined, 1900, 100_000), SIEBEN, pos("PV", 0, 100_000), pos("PV", 1900, -30_000)],
      zurueck: [[minus(SIEBEN)]],
      zahlt: 183_300,
      je: { PV: -5_339, ohne: 18_567 },
    },
    // 215,46 €. Zu 19 % sind 378,04 € zu viel bezahlt, alle bei „PV“; sie gibt dafür ab, was zu 7 % und 0 % fehlt. „LEHRE“ behält 107,00 € zu
    // 7 % (7,00 €), der Nachlass −53,50 € (−3,50 €)
    {
      was: "drei Sätze, Nachlass zu 7 % und 0 %",
      zeilen: [PV, siebenPv, pos("PV", 0, 100_000), siebenLehre, nachlass, pos(undefined, 0, -5_000)],
      zurueck: [[pos("PV", 1900, -50_000)]],
      zahlt: 266_850,
      je: { PV: 21_196, LEHRE: 700, ohne: -350 },
    },
    // 164,14 €. Zu viel bezahlt sind die 19 %, bei „PV“. Ohne: 595,00 € zu 19 %, −26,75 € zu 7 % und −40,00 € zu 0 % (95,00 € − 1,75 €)
    {
      was: "drei Sätze, „PV“ zum Teil auf 7 % umgestellt",
      zeilen: [
        pos("PV", 1900, 20_000),
        pos("PV", 700, 50_000),
        pos("PV", 0, 40_000),
        pos(undefined, 1900, 50_000),
        pos(undefined, 700, -2_500),
        pos(undefined, 0, -4_000),
      ],
      zurueck: [[pos("PV", 1900, -18_000), pos("PV", 700, 18_000)]],
      zahlt: 167_965,
      je: { PV: 7_089, ohne: 9_325 },
    },
  ];
  it.each(FORMEN.flatMap((fall) => EIGENE_POSITION.map((ablauf) => ({ ...fall, ...ablauf }))))(
    "$rechtsform, $kontenrahmen/ist, $was: Der Nachlass zählt zu seinem Satz",
    async ({ zeilen, zurueck, zahlt, je, was: _, ...fall }) => {
      await alsFirma(fall);
      const id = await rechnung(zeilen);
      for (const positionen of zurueck) await korrektur(id, positionen);
      await zahle(id, zahlt, "2026-09-20");
      expect((await steuer()).faellig).toEqual(je);
    },
    60_000,
  );

  // 10 % Skonto auf 3.390,00 €, danach nimmt die Korrektur „PV“ zu 19 % und „LEHRE“ zu 7 % ganz zurück. Bei „LEHRE“ bleiben 535,50 € zu 19 % und
  // zu 7 % nur ihr Skonto, −53,50 €: 85,50 € − 3,50 €
  it.each(FAELLE.filter((f) => f.leistung && f.versteuerung === "ist"))(
    "$kontenrahmen/ist: Skonto zu einem Satz, den die Korrektur danach ganz zurücknimmt",
    async (fall) => {
      await firma(fall);
      const lehre = pos("LEHRE", 700, 50_000);
      const id = await rechnung([{ ...lehre, satz: 1900 }, lehre, PV, siebenPv]);
      await u.bank.writeOff(actor, { kind: "skonto", invoiceId: id, amount: 33_900, date: "2026-09-05" });
      await korrektur(id, [minus(PV), minus(lehre)]);
      await zahle(id, 132_600, "2026-09-20");
      expect((await steuer()).faellig.LEHRE).toBe(8_200);
    },
    60_000,
  );

  /*
   * „PV“ 500,00 € zu 0 % und 119,00 € zu 19 %. Davon gehen 250,00 € zu 0 % zurück, dazu ein Nachlass von 357,00 € zu 19 %, mehr als der Satz
   * hatte. Bezahlt sind 262,00 € (50,37 € zu 19 %), erstattet 250,00 € zu 0 %: 8,04 €. Der Nachlass hat −357,00 € (−57,00 €); „PV“ stehen
   * 369,00 € zu, zu 0 % hat sie −38,37 €, zu 19 % also 407,37 € (65,04 €).
   */
  it.each(FORMEN)(
    "$rechtsform, $kontenrahmen/ist: Ein Nachlass über mehr als seinen Satz bläht bei wenig Bezahltem nichts auf",
    async (fall) => {
      await alsFirma(fall);
      const id = await rechnung([pos("PV", 0, 50_000), pos("PV", 1900, 10_000)]);
      const zurueck = await korrektur(id, [pos("PV", 0, -25_000)]);
      await korrektur(id, [pos(undefined, 1900, -30_000)]);
      await zahle(id, 26_200, "2026-09-20");
      await zahle(zurueck, -25_000, "2026-09-25");
      expect((await steuer()).faellig).toEqual({ PV: 6_504, ohne: -5_700 });
    },
    60_000,
  );
});
