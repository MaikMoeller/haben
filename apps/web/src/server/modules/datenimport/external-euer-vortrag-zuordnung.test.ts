import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { ExternalImport } from "./external-schema.ts";

/*
 * Das übernommene Journal sagt nicht, zu welcher Rechnung eine Umbuchung der Umsatzsteuer oder ein nachgebuchter Erlös gehört. Gezahltes
 * Geld zählt trotzdem genau einmal, im Jahr des Zuflusses (§ 11 Abs. 1 Satz 1 EStG): Der Gewinn ist hier immer die Summe der Zahlungen.
 */
describe.skipIf(!testDatabaseUrl)("Vorgetragene Rechnungen neben anderen in der EÜR (Postgres)", () => {
  let sql: postgres.Sql;
  let imports: typeof import("./external-import.ts");
  let reports: typeof import("../auswertungen/index.ts");
  let abgleich: typeof import("../auswertungen/abgleich.ts");
  let database: typeof import("../../db/index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    imports = await import("./external-import.ts");
    reports = await import("../auswertungen/index.ts");
    abgleich = await import("../auswertungen/abgleich.ts");
    database = await import("../../db/index.ts");
  }, 30_000);
  afterAll(async () => {
    await database?.closeDatabase();
    await sql?.end();
  });

  type ExternalJournal = Extract<ExternalImport["entries"][number], { kind: "journal" }>;
  /** Beträge je Konto, Soll positiv */
  const buchung = (externalId: string, date: string, betraege: [string, number][], settles?: string): ExternalJournal => ({
    kind: "journal",
    externalId,
    date,
    description: `Erfunden: ${externalId}`,
    lines: betraege.map(([account, betrag]) => ({ account, debit: Math.max(betrag, 0), credit: Math.max(-betrag, 0) })),
    ...(settles ? { settles } : {}),
  });

  describe.each([
    ["SKR03", "ist", "1760"],
    ["SKR04", "soll", "3810"],
  ] as const)("%s/%s", (kr, mode, nichtFaellig) => {
    const a = ACCOUNTS[kr];
    const zahlung = (id: string, date: string, betrag: number, settles: string) =>
      buchung(
        id,
        date,
        [
          [a.bank, betrag],
          [a.forderungen, -betrag],
        ],
        settles,
      );
    const erloes = (id: string, date: string, netto: number) =>
      buchung(id, date, [
        ["9000", netto],
        [a.erloese[1900], -netto],
      ]);
    const umbuchung = (id: string, date: string, steuer: number) =>
      buchung(id, date, [
        [nichtFaellig, steuer],
        [a.ust[1900], -steuer],
      ]);
    /** Forderung und Steuer in einer Buchung: Die Rechnung ergibt sich daraus, ihre Zahlung zählt ganz */
    const vortrag = (id: string, date: string, netto: number, steuer: number) =>
      buchung(id, date, [
        [a.forderungen, netto + steuer],
        ["9000", -netto],
        [nichtFaellig, -steuer],
      ]);
    /** Forderung und Steuer je in einer eigenen Buchung: Es zählen der nachgebuchte Erlös und die umgebuchte Steuer */
    const jeKonto = (id: string, date: string, netto = 10_000, steuer = 1_900) => [
      buchung(id, date, [
        [a.forderungen, netto + steuer],
        ["9000", -netto - steuer],
      ]),
      buchung(`${id}-steuer`, date, [
        ["9000", steuer],
        [nichtFaellig, -steuer],
      ]),
    ];
    /** Bezahlt, Erlös nachgebucht, Steuer umgebucht */
    const abgewickelt = (id: string, jahr: number, netto = 10_000, steuer = 1_900) => [
      zahlung(`${id}-zahlung`, `${jahr}-06-02`, netto + steuer, id),
      erloes(`${id}-erloes`, `${jahr}-06-02`, netto),
      umbuchung(`${id}-umbuchung`, `${jahr}-06-30`, steuer),
    ];
    // Eine gewöhnliche Rechnung des Journals: Ihre Steuer zählt mit der Zahlung
    const gewoehnlich = (id: string, date: string, netto = 30_000, steuer = 5_700) =>
      buchung(id, date, [
        [a.forderungen, netto + steuer],
        [a.erloese[1900], -netto],
        [nichtFaellig, -steuer],
      ]);
    const rechnung = gewoehnlich("rechnung", "2026-01-10");
    /** Zahlung, die die Steuer in derselben Buchung umbucht */
    const zahlungMitSteuer = (id: string, date: string, betrag: number, steuer: number, settles: string) =>
      buchung(
        id,
        date,
        [
          [a.bank, betrag],
          [a.forderungen, -betrag],
          [nichtFaellig, steuer],
          [a.ust[1900], -steuer],
        ],
        settles,
      );
    // Offen aus dem Vorjahr, im Folgejahr nur neu eröffnet; daneben eine neue Rechnung
    const offenUndNeu = [gewoehnlich("offen", "2026-12-10"), ...jeKonto("eb", "2027-01-01", 30_000, 5_700), gewoehnlich("neue", "2027-03-01")];
    const neueInRaten = [zahlung("rate-1", "2027-04-01", 17_850, "neue"), zahlung("rate-2", "2027-05-01", 17_850, "neue"), umbuchung("u", "2027-05-31", 5_700)];
    const nachgebucht = (id: string, date: string, vorzeichen = 1) =>
      buchung(id, date, [
        ["9000", vorzeichen * 11_900],
        [a.erloese[1900], vorzeichen * -10_000],
        [a.ust[1900], vorzeichen * -1_900],
      ]);
    const brutto = buchung("brutto", "2026-01-01", [
      [a.forderungen, 11_900],
      ["9000", -11_900],
    ]);
    const gross = vortrag("gross", "2026-01-01", 100_000, 19_000);

    const umbuchungen: [string, ExternalJournal[], number[]][] = [
      [
        "andere Rechnung umgebucht, während der Vortrag offen ist",
        [...jeKonto("alt", "2026-01-01"), rechnung, zahlung("z", "2026-03-02", 35_700, "rechnung"), umbuchung("u", "2026-03-31", 5_700)],
        [35_700],
      ],
      [
        "andere Rechnung umgebucht, der Vortrag erst im Folgejahr bezahlt",
        [
          ...jeKonto("alt", "2026-01-01"),
          rechnung,
          zahlung("z", "2026-03-02", 35_700, "rechnung"),
          umbuchung("u", "2026-03-31", 5_700),
          ...abgewickelt("alt", 2027),
        ],
        [35_700, 11_900],
      ],
      [
        "andere Rechnung in Raten, je Rate umgebucht",
        [
          ...jeKonto("alt", "2026-01-01"),
          ...abgewickelt("alt", 2026),
          rechnung,
          zahlung("rate-1", "2026-03-02", 17_850, "rechnung"),
          umbuchung("u-1", "2026-03-31", 2_850),
          zahlung("rate-2", "2027-03-02", 17_850, "rechnung"),
          umbuchung("u-2", "2027-03-31", 2_850),
        ],
        [29_750, 17_850],
      ],
      [
        "andere Rechnung erst nach der Umbuchung bezahlt",
        [
          ...jeKonto("alt", "2026-01-01"),
          ...abgewickelt("alt", 2026),
          rechnung,
          zahlung("z", "2027-01-10", 35_700, "rechnung"),
          umbuchung("u", "2027-01-31", 5_700),
        ],
        [11_900, 35_700],
      ],
      [
        "gleich hohe Rechnung erst im Folgejahr bezahlt",
        [
          ...jeKonto("alt", "2026-01-01"),
          gewoehnlich("gleich", "2026-01-10", 10_000, 1_900),
          ...abgewickelt("alt", 2026),
          zahlung("z", "2027-03-02", 11_900, "gleich"),
          umbuchung("u", "2027-03-31", 1_900),
        ],
        [11_900, 11_900],
      ],
      [
        "andere Rechnung vorher bezahlt, aber erst im Folgejahr umgebucht",
        [
          ...jeKonto("alt", "2026-01-01"),
          ...abgewickelt("alt", 2026),
          rechnung,
          zahlung("z", "2026-05-20", 35_700, "rechnung"),
          umbuchung("u", "2027-01-31", 5_700),
        ],
        [47_600, 0],
      ],
      [
        "Umbuchung zurückgenommen und wiederholt",
        [
          ...jeKonto("alt", "2026-01-01"),
          rechnung,
          zahlung("z", "2026-03-02", 35_700, "rechnung"),
          umbuchung("u-1", "2026-03-31", 5_700),
          umbuchung("zurueck", "2026-04-30", -5_700),
          umbuchung("u-2", "2026-05-31", 5_700),
        ],
        [35_700],
      ],
      [
        "Barverkauf umgebucht",
        [
          ...jeKonto("alt", "2026-01-01"),
          buchung("bar", "2026-03-02", [
            [a.bank, 5_950],
            [a.erloese[1900], -5_000],
            [nichtFaellig, -950],
          ]),
          umbuchung("u", "2026-03-31", 950),
        ],
        [5_950],
      ],
      [
        "Rest einer halb bezahlten Rechnung im Folgejahr je Konto vorgetragen",
        [
          vortrag("alt", "2026-01-01", 10_000, 1_900),
          zahlung("rate-1", "2026-02-02", 5_950, "alt"),
          erloes("e-1", "2026-02-02", 5_000),
          umbuchung("u-1", "2026-02-28", 950),
          ...jeKonto("rest", "2027-01-01", 5_000, 950),
          ...abgewickelt("rest", 2027, 5_000, 950),
        ],
        [5_950, 5_950],
      ],
      [
        "offene Rechnung im Folgejahr je Konto vorgetragen, die Zahlung nennt die neue Eröffnung",
        [vortrag("alt", "2026-01-01", 10_000, 1_900), ...jeKonto("neu", "2027-01-01"), ...abgewickelt("neu", 2027)],
        [0, 11_900],
      ],
      [
        "der Vortrag nennt zwei Steuersätze und ist erst im Folgejahr bezahlt, andere Rechnung vor ihrer Zahlung umgebucht",
        [
          buchung("alt", "2026-01-01", [
            [a.forderungen, 22_600],
            ["9000", -20_000],
            [nichtFaellig, -2_600],
          ]),
          rechnung,
          umbuchung("u", "2026-03-31", 5_700),
          zahlung("z", "2026-04-15", 35_700, "rechnung"),
          zahlung("alt-zahlung", "2027-06-02", 22_600, "alt"),
          erloes("alt-erloes", "2027-06-02", 20_000),
          umbuchung("alt-umbuchung", "2027-06-30", 2_600),
        ],
        [35_700, 22_600],
      ],
      [
        "andere Rechnung bucht ihre Steuer mit der Zahlung um, der Vortrag ist zum Teil bezahlt",
        [...jeKonto("alt", "2026-01-01", 20_000, 3_800), rechnung, zahlungMitSteuer("z", "2026-03-02", 35_700, 5_700, "rechnung"), ...abgewickelt("alt", 2026)],
        [47_600],
      ],
      [
        "Rest einer halb bezahlten Rechnung im Folgejahr je Konto vorgetragen, die erste Zahlung bucht ihre Steuer um",
        [
          vortrag("alt", "2026-01-01", 10_000, 1_900),
          zahlungMitSteuer("rate-1", "2026-02-02", 5_950, 950, "alt"),
          erloes("e-1", "2026-02-02", 5_000),
          ...jeKonto("rest", "2027-01-01", 5_000, 950),
          ...abgewickelt("rest", 2027, 5_000, 950),
        ],
        [5_950, 5_950],
      ],
      [
        "Rest einer halb bezahlten Rechnung im Folgejahr je Konto vorgetragen, daneben eine bezahlte Rechnung",
        [
          rechnung,
          zahlung("z", "2026-03-02", 35_700, "rechnung"),
          umbuchung("u", "2026-03-31", 5_700),
          vortrag("alt", "2026-01-01", 10_000, 1_900),
          zahlung("rate-1", "2026-02-02", 5_950, "alt"),
          erloes("e-1", "2026-02-02", 5_000),
          umbuchung("u-1", "2026-02-28", 950),
          ...jeKonto("rest", "2027-01-01", 5_000, 950),
          ...abgewickelt("rest", 2027, 5_000, 950),
        ],
        [41_650, 5_950],
      ],
      [
        "am Tag des Vortrags umgebucht",
        [...jeKonto("alt", "2026-01-01"), umbuchung("u", "2026-01-01", 1_900), zahlung("z", "2026-06-02", 11_900, "alt"), erloes("e", "2026-06-02", 10_000)],
        [11_900],
      ],
      ["offene Rechnung neu eröffnet, eine neue in zwei Raten bezahlt und einmal umgebucht", [...offenUndNeu, ...neueInRaten], [0, 35_700]],
      [
        "offene Rechnung irrtümlich umgebucht und zurückgenommen, dann neu eröffnet, eine neue in zwei Raten bezahlt",
        [...offenUndNeu, umbuchung("irrtum", "2026-12-20", 5_700), umbuchung("zurueck", "2026-12-21", -5_700), ...neueInRaten],
        [0, 35_700],
      ],
      [
        "Gutschrift vor ihrer Auszahlung umgebucht, offene Rechnung neu eröffnet, eine neue in zwei Raten bezahlt",
        [
          gewoehnlich("gutschrift", "2026-02-01", -10_000, -1_900),
          umbuchung("gu", "2026-02-28", -1_900),
          zahlung("gz", "2026-03-02", -11_900, "gutschrift"),
          ...offenUndNeu,
          ...neueInRaten,
        ],
        [-11_900, 35_700],
      ],
      [
        "andere Rechnung vor ihrer Zahlung umgebucht, der Vortrag im Folgejahr bezahlt und in zwei Teilen umgebucht",
        [
          vortrag("alt", "2026-01-01", 20_000, 2_600),
          rechnung,
          umbuchung("u", "2026-01-31", 5_700),
          zahlung("z", "2026-03-02", 35_700, "rechnung"),
          zahlung("alt-zahlung", "2027-06-02", 22_600, "alt"),
          erloes("alt-erloes", "2027-06-02", 20_000),
          umbuchung("alt-1", "2027-06-30", 1_300),
          umbuchung("alt-2", "2027-07-31", 1_300),
        ],
        [35_700, 22_600],
      ],
      [
        "andere Rechnung in zwei Teilen vorab umgebucht und in zwei Raten bezahlt, dazwischen eine Gutschrift aus dem Vortrag",
        [
          vortrag("gutschrift", "2026-01-01", -20_000, -2_600),
          rechnung,
          umbuchung("u-1", "2026-01-31", 2_850),
          umbuchung("u-2", "2026-02-28", 2_850),
          zahlung("rate-1", "2026-05-02", 17_850, "rechnung"),
          zahlung("gz", "2026-06-02", -22_600, "gutschrift"),
          erloes("ge", "2026-06-02", -20_000),
          umbuchung("gu-1", "2026-06-30", -1_300),
          umbuchung("gu-2", "2026-07-31", -1_300),
          zahlung("rate-2", "2026-08-02", 17_850, "rechnung"),
        ],
        [13_100],
      ],
      [
        "Rechnung vorab umgebucht und erst 2028 bezahlt, der Gewinn 2027 ändert sich dadurch nicht",
        [
          vortrag("alt", "2026-01-01", 40_000, 5_200),
          rechnung,
          umbuchung("u", "2026-01-31", 5_700),
          gewoehnlich("andere", "2027-02-01", 10_000, 1_900),
          zahlung("andere-zahlung", "2027-03-02", 11_900, "andere"),
          umbuchung("andere-umbuchung", "2027-03-31", 1_900),
          zahlung("alt-zahlung", "2027-06-02", 22_600, "alt"),
          erloes("alt-erloes", "2027-06-02", 20_000),
          umbuchung("alt-umbuchung", "2027-06-30", 2_600),
          zahlung("z", "2028-03-02", 35_700, "rechnung"),
        ],
        [0, 34_500, 35_700],
      ],
      [
        "offene Rechnung neu eröffnet, eine neue vor ihrer Zahlung umgebucht",
        [...offenUndNeu, umbuchung("u", "2027-03-31", 5_700), zahlung("z", "2027-04-10", 35_700, "neue")],
        [0, 35_700],
      ],
      [
        "Barverkauf und Umbuchung am selben Tag, achtmal",
        [
          ...jeKonto("alt", "2026-01-01", 80_000, 15_200),
          ...Array.from({ length: 8 }, (_, i) => `2026-0${i + 2}-28`).flatMap((tag, i) => [
            buchung(`bar-${i}`, tag, [
              [a.bank, 11_900],
              [a.erloese[1900], -10_000],
              [nichtFaellig, -1_900],
            ]),
            umbuchung(`u-${i}`, tag, 1_900),
          ]),
        ],
        [95_200],
      ],
      [
        "Zahlung bucht ihre Steuer selbst um, am selben Tag die Umbuchung des Vortrags, achtmal",
        [
          ...jeKonto("alt", "2026-01-01", 80_000, 15_200),
          ...Array.from({ length: 8 }, (_, i) => `2026-0${i + 2}`).flatMap((monat, i) => [
            gewoehnlich(`r-${i}`, `${monat}-01`, 10_000, 1_900),
            zahlungMitSteuer(`rz-${i}`, `${monat}-28`, 11_900, 1_900, `r-${i}`),
            zahlung(`z-${i}`, `${monat}-28`, 11_900, "alt"),
            erloes(`e-${i}`, `${monat}-28`, 10_000),
            umbuchung(`u-${i}`, `${monat}-28`, 1_900),
          ]),
        ],
        [190_400],
      ],
      [
        "Vortrag zu zwei Steuersätzen neu eröffnet und dann bezahlt, andere Rechnung im Vorjahr vor ihrer Zahlung umgebucht",
        [
          vortrag("alt", "2026-01-01", 20_000, 2_600),
          rechnung,
          umbuchung("u", "2026-01-31", 5_700),
          zahlung("z", "2026-03-02", 35_700, "rechnung"),
          vortrag("eb", "2027-01-01", 20_000, 2_600),
          ...abgewickelt("eb", 2027, 20_000, 2_600),
        ],
        [35_700, 22_600],
      ],
      [
        "am 31.12. umgebucht und abgeschlossen, daneben eine offene Rechnung",
        [
          ...jeKonto("alt", "2026-01-01"),
          zahlung("alt-zahlung", "2026-06-02", 11_900, "alt"),
          erloes("alt-erloes", "2026-06-02", 10_000),
          rechnung,
          umbuchung("alt-umbuchung", "2026-12-31", 1_900),
          ...jeKonto("abschluss", "2026-12-31", -30_000, -5_700),
          ...jeKonto("eb", "2027-01-01", 30_000, 5_700),
          zahlung("z", "2027-03-02", 35_700, "rechnung"),
          umbuchung("u", "2027-03-31", 5_700),
        ],
        [11_900, 35_700],
      ],
    ];

    const nachbuchungen: [string, ExternalJournal[], number[]][] = [
      [
        "zwölf Raten, je Rate der Erlös nachgebucht und die Steuer umgebucht",
        [
          gross,
          ...Array.from({ length: 12 }, (_, i) => {
            const [betrag, netto] = i === 11 ? [9_913, 8_330] : [9_917, 8_334];
            const tag = `2026-${String(i + 1).padStart(2, "0")}-05`;
            return [zahlung(`rate-${i}`, tag, betrag, "gross"), erloes(`e-${i}`, tag, netto), umbuchung(`u-${i}`, tag, betrag - netto)];
          }).flat(),
        ],
        [119_000],
      ],
      [
        "zwei Raten, der Rest offen",
        [
          gross,
          ...["02", "03"].flatMap((monat) => [
            zahlung(`rate-${monat}`, `2026-${monat}-02`, 11_000, "gross"),
            erloes(`e-${monat}`, `2026-${monat}-02`, 9_244),
            umbuchung(`u-${monat}`, `2026-${monat}-28`, 1_756),
          ]),
        ],
        [22_000],
      ],
      [
        "gleich hohe Gutschrift je Konto, beide bezahlt",
        [
          vortrag("alt", "2026-01-01", 10_000, 1_900),
          ...abgewickelt("alt", 2026),
          ...jeKonto("gutschrift", "2026-01-01", -10_000, -1_900),
          ...abgewickelt("gutschrift", 2026, -10_000, -1_900),
        ],
        [0],
      ],
      [
        "Rechnung brutto vorgetragen, gleich hohe Gutschrift, beide bezahlt und samt Steuer nachgebucht",
        [
          brutto,
          zahlung("z", "2026-02-02", 11_900, "brutto"),
          nachgebucht("e", "2026-02-02"),
          vortrag("gutschrift", "2026-01-01", -10_000, -1_900),
          zahlung("gz", "2026-03-02", -11_900, "gutschrift"),
          nachgebucht("ge", "2026-03-03", -1),
        ],
        [0],
      ],
      [
        "eine Rechnung zu 19 % samt Steuer, eine zu 7 % nur mit dem Erlös",
        [
          vortrag("voll", "2026-01-01", 10_000, 1_900),
          zahlung("voll-zahlung", "2026-02-02", 11_900, "voll"),
          nachgebucht("voll-erloes", "2026-02-02"),
          vortrag("ermaessigt", "2026-01-01", 10_000, 700),
          zahlung("ermaessigt-zahlung", "2026-02-02", 10_700, "ermaessigt"),
          buchung("ermaessigt-erloes", "2026-02-02", [
            ["9000", 10_000],
            [a.erloese[700], -10_000],
          ]),
          buchung("ermaessigt-umbuchung", "2026-02-28", [
            [nichtFaellig, 700],
            [a.ust[700], -700],
          ]),
        ],
        [22_600],
      ],
      [
        "Nachbuchung zurückgenommen, daneben eine Rechnung und eine höhere Gutschrift bezahlt",
        [
          vortrag("alt", "2026-01-01", 10_000, 1_900),
          nachgebucht("e", "2026-02-02"),
          nachgebucht("zurueck", "2026-12-31", -1),
          vortrag("klein", "2026-01-01", 5_000, 950),
          zahlung("kz", "2026-03-02", 5_950, "klein"),
          vortrag("gutschrift", "2026-01-01", -10_000, -1_900),
          zahlung("gz", "2026-03-02", -11_900, "gutschrift"),
        ],
        [-5_950],
      ],
      [
        "steuerfreie Rechnung daneben",
        [
          buchung("frei", "2026-01-01", [
            [a.forderungen, 10_000],
            ["9000", -10_000],
          ]),
          vortrag("alt", "2026-01-02", 10_000, 1_900),
          zahlung("frei-zahlung", "2026-02-02", 10_000, "frei"),
          buchung("frei-erloes", "2026-02-02", [
            ["9000", 10_000],
            [a.erloeseSonder.steuerfrei, -10_000],
          ]),
          ...abgewickelt("alt", 2026),
        ],
        [21_900],
      ],
      [
        "Nachbuchung einer offenen Rechnung zurückgenommen, daneben eine Gutschrift ausgezahlt",
        [
          vortrag("alt", "2026-01-01", 10_000, 1_900),
          nachgebucht("e", "2026-02-02"),
          nachgebucht("zurueck", "2026-03-03", -1),
          vortrag("gutschrift", "2026-01-01", -10_000, -1_900),
          zahlung("gz", "2026-04-02", -11_900, "gutschrift"),
        ],
        [-11_900],
      ],
    ];

    /** Gewinn und Abweichungen im Abgleich je Jahr ab 2026 */
    async function jeJahr(entries: ExternalJournal[], jahre: number) {
      await leeren(sql)`truncate company, audit_log, audit_chain, journal_entries, external_imports, lexoffice_imports cascade`;
      await sql`insert into company (id,name,versteuerung,kontenrahmen,rechtsform)
        values (1,'Erfundener Testbetrieb',${mode},${kr},'einzelunternehmen')`;
      await imports.runExternalImport("zuordnung-test", { version: 2, source: "kanzlei", kontenrahmen: kr, entries }, async () => new Uint8Array());
      const ergebnis: unknown[] = [];
      for (let jahr = 2026; jahr < 2026 + jahre; jahr++) {
        const { gewinn } = await reports.euerForYear(jahr);
        ergebnis.push([gewinn, abgleich.abweichungen((await abgleich.euerAbgleich(jahr)).zeilen)]);
      }
      return ergebnis;
    }
    const pruefen = async (entries: ExternalJournal[], gewinne: number[]) =>
      expect(await jeJahr(entries, gewinne.length)).toEqual(gewinne.map((gewinn) => [gewinn, []]));

    it.each(umbuchungen)("Umbuchung bei einem je Konto geführten Vortrag, %s: Jede Zahlung zählt einmal, der Abgleich stimmt", (_, entries, gewinne) =>
      pruefen(entries, gewinne),
    );
    it.each(nachbuchungen)("Nachgebuchte Erlöse, %s: Jede Zahlung zählt einmal, der Abgleich stimmt", (_, entries, gewinne) => pruefen(entries, gewinne));

    it("Andere Rechnung ohne Zahlungsbezug bezahlt und umgebucht: Die Steuer des neu eröffneten Vortrags zählt im Jahr seiner Zahlung", async () => {
      const [alt, neu] = ["10001", "10002"];
      const eroeffnet = (id: string, date: string) =>
        buchung(id, date, [
          [alt, 22_600],
          ["9000", -20_000],
          [nichtFaellig, -2_600],
        ]);
      const bezahlt = (id: string, date: string, konto: string, betrag: number, settles?: string) =>
        buchung(
          id,
          date,
          [
            [a.bank, betrag],
            [konto, -betrag],
          ],
          settles,
        );
      const entries = [
        eroeffnet("alt", "2026-01-01"),
        buchung("neu", "2026-02-10", [
          [neu, 35_700],
          [a.erloese[1900], -30_000],
          [nichtFaellig, -5_700],
        ]),
        bezahlt("neu-zahlung", "2026-03-02", neu, 35_700),
        umbuchung("neu-umbuchung", "2026-03-31", 5_700),
        eroeffnet("eb", "2027-01-01"),
        bezahlt("alt-zahlung", "2027-02-05", alt, 22_600, "eb"),
        erloes("alt-erloes", "2027-02-05", 20_000),
        umbuchung("alt-umbuchung", "2027-02-28", 2_600),
      ];
      expect((await jeJahr(entries, 2))[1]).toEqual([22_600, []]);
    });

    it("Gutschrift neben einer höheren offenen Rechnung, je Konto vorgetragen: Ihre Steuer fehlt mit Abweichung, im Folgejahr stimmt die Rechnung", async () => {
      const entries = [
        ...jeKonto("alt", "2026-01-01"),
        ...jeKonto("gutschrift", "2026-01-01", -5_000, -950),
        ...abgewickelt("gutschrift", 2026, -5_000, -950),
        ...jeKonto("eb", "2027-01-01"),
        ...abgewickelt("eb", 2027),
      ];
      expect(await jeJahr(entries, 2)).toEqual([
        [-5_000, [expect.objectContaining({ journal: -5_950, quelle: -5_000 })]],
        [11_900, []],
      ]);
    });
  });
});
