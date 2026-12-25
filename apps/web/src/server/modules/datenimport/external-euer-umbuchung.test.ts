import { ACCOUNTS, type Kontenrahmen, type Versteuerung } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { ExternalImport } from "./external-schema.ts";

describe.skipIf(!testDatabaseUrl)("Umbuchungen auf Steuerkonten im importierten Journal in der EÜR (Postgres)", () => {
  let sql: postgres.Sql;
  let imports: typeof import("./external-import.ts");
  let reports: typeof import("../auswertungen/index.ts");
  let database: typeof import("../../db/index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    imports = await import("./external-import.ts");
    reports = await import("../auswertungen/index.ts");
    database = await import("../../db/index.ts");
  }, 30_000);
  afterAll(async () => {
    await database?.closeDatabase();
    await sql?.end();
  });

  async function reset(kr: Kontenrahmen, mode: Versteuerung, rechtsform = "einzelunternehmen") {
    await leeren(sql)`truncate company, audit_log, audit_chain, journal_entries, external_imports, lexoffice_imports cascade`;
    await sql`insert into company (id,name,versteuerung,kontenrahmen,rechtsform)
      values (1,'Erfundener Testbetrieb',${mode},${kr},${rechtsform})`;
  }

  type ExternalJournal = Extract<ExternalImport["entries"][number], { kind: "journal" }>;
  const buchung = (externalId: string, date: string, lines: ExternalJournal["lines"], settles?: string): ExternalJournal => ({
    kind: "journal",
    externalId,
    date,
    description: `Erfunden: ${externalId}`,
    lines,
    ...(settles ? { settles } : {}),
  });
  const satz = (soll: string, haben: string, betrag: number) => [
    { account: soll, debit: betrag, credit: 0 },
    { account: haben, debit: 0, credit: betrag },
  ];
  const importieren = (kontenrahmen: Kontenrahmen, entries: ExternalJournal[]) =>
    imports.runExternalImport("euer-test", { version: 2, source: "kanzlei", kontenrahmen, entries }, async () => new Uint8Array());

  /*
   * Die Kanzlei bucht die Steuer eigens vom Sammelkonto „nicht fällig“ auf „Umsatzsteuer 19 %“ um. Dabei fließt kein Geld: Die Steuer
   * zählt im Zeitpunkt der Vereinnahmung (Anleitung zur Anlage EÜR 2026, Zeile 17), bei Ist wie bei Soll, gleich, wann umgebucht wird.
   */
  describe.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s/%s: Umbuchung der Umsatzsteuer als eigene Buchung", (kr, mode) => {
    const a = ACCOUNTS[kr];
    const nichtFaellig = kr === "SKR03" ? "1760" : "3810";
    const rechnungMitSteuerAuf = (konto: string) =>
      buchung("rechnung", "2026-10-01", [
        { account: a.forderungen, debit: 11_900, credit: 0 },
        { account: a.erloese[1900], debit: 0, credit: 10_000 },
        { account: konto, debit: 0, credit: 1_900 },
      ]);
    const rate = (id: string, date: string) => buchung(id, date, satz(a.bank, a.forderungen, 5_950), "rechnung");
    const umbuchung = (id: string, date: string) => buchung(id, date, satz(nichtFaellig, a.ust[1900], 950));

    /** Gewinn und vereinnahmte Umsatzsteuer je Monat, ohne Monate mit 0, dazu die Gegenprobe nach der DATEV-Formel, wenn sie abweicht */
    async function mitGegenprobe(year: number) {
      const { euerAusJournal } = await import("../auswertungen/euer-journal.ts");
      const { abweichungen, euerAbgleich } = await import("../auswertungen/abgleich.ts");
      const monate = (await euerAusJournal(year)).monate.map((m, i) => [i + 1, m.zeilen.vereinnahmteUst ?? 0]);
      return {
        gewinn: (await reports.euerForYear(year)).gewinn,
        ustJeMonat: monate.filter(([, betrag]) => betrag !== 0),
        abweichungen: abweichungen((await euerAbgleich(year)).zeilen).map((z) => ({ posten: z.posten, formel: z.journal, euer: z.quelle })),
      };
    }
    const abweichung = (formel: number, euer: number) => [{ posten: "EÜR: Gewinn nach der DATEV-Formel", formel, euer }];

    /** Wie mitGegenprobe, wenn beide übereinstimmen */
    async function jahr(year: number) {
      const { abweichungen, ...rest } = await mitGegenprobe(year);
      expect(abweichungen).toEqual([]);
      return rest;
    }

    it.each([
      ["vor der Zahlung", "2026-10-31"],
      ["am Zahlungstag", "2026-11-02"],
      ["später im selben Jahr", "2026-12-31"],
      ["im Folgejahr", "2027-01-31"],
    ])("%s: Die Steuer zählt einmal, im Monat der Zahlung", async (_, date) => {
      await reset(kr, mode);
      await importieren(kr, [rechnungMitSteuerAuf(nichtFaellig), rate("zahlung", "2026-11-02"), umbuchung("umbuchung", date)]);
      expect(await jahr(2026)).toEqual({ gewinn: 5_950, ustJeMonat: [[11, 950]] });
      expect(await jahr(2027)).toEqual({ gewinn: 0, ustJeMonat: [] });
    });

    it("zwei Raten in zwei Jahren, beide erst im Januar umgebucht: jede zählt in ihrem Jahr", async () => {
      await reset(kr, mode);
      await importieren(kr, [
        rechnungMitSteuerAuf(nichtFaellig),
        rate("rate-1", "2026-12-30"),
        rate("rate-2", "2027-01-15"),
        umbuchung("umbuchung-1", "2027-01-31"),
        umbuchung("umbuchung-2", "2027-01-31"),
      ]);
      expect(await jahr(2026)).toEqual({ gewinn: 5_950, ustJeMonat: [[12, 950]] });
      expect(await jahr(2027)).toEqual({ gewinn: 5_950, ustJeMonat: [[1, 950]] });
    });

    it("Umbuchung in einer Sammelbuchung ohne Geld: Die Steuer zählt einmal, das Übrige wie sonst", async () => {
      await reset(kr, mode);
      const privatBezahlt = satz(a.nebenkostenGeldverkehr, a.privateinlagen, 1_000);
      await importieren(kr, [
        rechnungMitSteuerAuf(nichtFaellig),
        rate("zahlung", "2026-11-02"),
        buchung("sammelbuchung", "2026-11-30", [...satz(nichtFaellig, a.ust[1900], 950), ...privatBezahlt]),
      ]);
      expect(await jahr(2026)).toEqual({ gewinn: 4_950, ustJeMonat: [[11, 950]] });
    });

    /*
     * Auch ohne Geldkonto zählt die Steuer auf dem Sammelkonto mit der Einnahme, die spätere Umbuchung ändert nichts mehr: 59,50 € sind
     * vereinnahmt (§ 11 Abs. 1 Satz 1 EStG), 9,50 € davon Umsatzsteuer; bei der unentgeltlichen Wertabgabe zählt sie mit ihrer
     * Entstehung (Anleitung zur Anlage EÜR 2026, Zeile 17).
     */
    it.each([
      ["Verkauf über Geldtransit", a.geldtransit, a.erloese[1900], nichtFaellig],
      ["Verkauf auf ein privates Konto", a.privatentnahmen, a.erloese[1900], nichtFaellig],
      ["Schlussrechnung aus einer Anzahlung", a.erhalteneAnzahlungen, a.erloese[1900], nichtFaellig],
      ["Unentgeltliche Wertabgabe", a.privatentnahmen, kr === "SKR03" ? "8910" : "4620", kr === "SKR03" ? "1770" : "3800"],
    ])("%s ohne Geldkonto: Die Steuer zählt mit der Einnahme, nicht mit der Umbuchung", async (_, gegenkonto, erloes, sammelkonto) => {
      await reset(kr, mode);
      await importieren(kr, [
        buchung("einnahme", "2026-11-02", [
          { account: gegenkonto, debit: 5_950, credit: 0 },
          { account: erloes, debit: 0, credit: 5_000 },
          { account: sammelkonto, debit: 0, credit: 950 },
        ]),
        buchung("umbuchung", "2026-12-31", satz(sammelkonto, a.ust[1900], 950)),
      ]);
      expect(await jahr(2026)).toEqual({ gewinn: 5_950, ustJeMonat: [[11, 950]] });
    });

    /*
     * Aufzuteilende Vorsteuer (SKR03 1566, SKR04 1416) hat keine Zeile in der EÜR, erst die Umbuchung bringt den abziehbaren Teil hinein.
     * Gezahlt sind 119,00 €, alles Betriebsausgabe (§ 11 Abs. 2 Satz 1 EStG), gleich, wie die Kanzlei die 19,00 € aufteilt.
     */
    it.each([
      ["voll abziehbar", 1_900],
      ["zu 10,00 € abziehbar, 9,00 € Aufwand", 1_000],
    ])("Aufzuteilende Vorsteuer aus einem bezahlten Einkauf (%s): Ausgabe bleibt 119,00 €", async (_, abziehbar) => {
      await reset(kr, mode);
      const aufzuteilen = kr === "SKR03" ? "1566" : "1416";
      await importieren(kr, [
        buchung("einkauf", "2026-05-04", [
          { account: a.nebenkostenGeldverkehr, debit: 10_000, credit: 0 },
          { account: aufzuteilen, debit: 1_900, credit: 0 },
          { account: a.bank, debit: 0, credit: 11_900 },
        ]),
        buchung("abziehbar", "2026-12-31", satz(a.vorsteuer[1900], aufzuteilen, abziehbar)),
        ...(abziehbar < 1_900 ? [buchung("nicht-abziehbar", "2026-12-31", satz(a.nebenkostenGeldverkehr, aufzuteilen, 1_900 - abziehbar))] : []),
      ]);
      expect((await jahr(2026)).gewinn).toBe(-11_900);
    });

    it("Unrichtig ausgewiesene Steuer (Kz 69) umgebucht und dem Kunden erstattet: Es bleiben 100,00 €", async () => {
      await reset(kr, mode);
      const kz69 = kr === "SKR03" ? "1783" : "3851";
      await importieren(kr, [
        buchung("verkauf", "2026-05-04", [
          { account: a.bank, debit: 11_900, credit: 0 },
          { account: a.erloese[1900], debit: 0, credit: 10_000 },
          { account: a.ust[1900], debit: 0, credit: 1_900 },
        ]),
        buchung("umbuchung", "2026-06-30", satz(a.ust[1900], kz69, 1_900)),
        buchung("erstattung", "2026-07-15", satz(kz69, a.bank, 1_900)),
      ]);
      expect(await jahr(2026)).toEqual({
        gewinn: 10_000,
        ustJeMonat: [
          [5, 1_900],
          [6, -1_900],
        ],
      });
    });

    /* Es fließt kein Geld, also zählt auch keine Seite allein. */
    it.each(
      kr === "SKR03"
        ? [
            ["Nicht fällige auf unrichtig ausgewiesene Steuer (Kz 69)", nichtFaellig, "1783"],
            ["Berichtigung nach § 15a UStG", "1556", "1576"],
            ["Berichtigung nach § 15a UStG aus Vorsteuer nach § 13b", "1577", "1557"],
          ]
        : [
            ["Nicht fällige auf unrichtig ausgewiesene Steuer (Kz 69)", nichtFaellig, "3851"],
            ["Berichtigung nach § 15a UStG", "1396", "1406"],
            ["Berichtigung nach § 15a UStG aus Vorsteuer nach § 13b", "1407", "1397"],
          ],
    )("%s: Die Umbuchung ändert den Gewinn nicht", async (_, soll, haben) => {
      await reset(kr, mode);
      await importieren(kr, [buchung("steuer", "2026-12-31", satz(soll, haben, 1_900))]);
      expect((await jahr(2026)).gewinn).toBe(0);
    });

    /* „Abziehbare Vorsteuer“ hat nur mit ihrem Schlüssel eine Zeile in der EÜR (isLegacyLineOnNewInputTaxAccount). */
    it("Berichtigung nach § 15a UStG auf „Abziehbare Vorsteuer“ mit eigenem Satz: Die Umbuchung ändert den Gewinn nicht", async () => {
      await reset(kr, mode);
      const [soll, haben] = satz(a.vorsteuer.custom, kr === "SKR03" ? "1556" : "1396", 1_900);
      await importieren(kr, [buchung("steuer", "2026-12-31", [{ ...soll!, taxCode: "VStAndere" }, haben!])]);
      expect((await jahr(2026)).gewinn).toBe(0);
    });

    it("BWA (Form 43) und ihr Kontennachweis nennen die Steuer einmal", async () => {
      await reset(kr, mode);
      await importieren(kr, [rechnungMitSteuerAuf(nichtFaellig), rate("zahlung", "2026-11-02"), umbuchung("umbuchung", "2026-11-30")]);
      const bwa = await reports.bwaExport({ zeitraum: { von: "2026-11-01", bis: "2026-11-30" }, vergleich: "keiner", leer: false }, "2027-01-01");
      expect(bwa.zeilen.find((z) => z.key === "umsatzsteuer")?.betrag).toBe(950);
      expect(bwa.nachweis.find((z) => z.key === "umsatzsteuer")?.posten.reduce((summe, p) => summe + p.betrag, 0)).toBe(950);
    });

    it("Umbuchung auf die Steuer eines anderen EU-Landes ändert die Zeile, nicht den Gewinn", async () => {
      await reset(kr, mode);
      const eu = kr === "SKR03" ? "1767" : "3817";
      await importieren(kr, [rechnungMitSteuerAuf(a.ust[1900]), rate("zahlung", "2026-11-02"), buchung("umbuchung", "2026-12-31", satz(a.ust[1900], eu, 950))]);
      expect((await jahr(2026)).gewinn).toBe(5_950);
      const { einnahmen } = await reports.euerForYear(2026);
      expect(einnahmen.filter((z) => z.amount !== 0).map((z) => [z.key, z.amount])).toEqual([
        ["einnahmenSteuerpflichtig", 5_000],
        ["einnahmenSteuerfrei", 950],
      ]);
    });

    it("Umbuchung in einer Sammelbuchung mit der Steuer nach § 13b: Die Steuer zählt einmal", async () => {
      await reset(kr, mode);
      await importieren(kr, [
        rechnungMitSteuerAuf(nichtFaellig),
        rate("zahlung", "2026-11-02"),
        buchung("sammelbuchung", "2026-11-30", [...satz(nichtFaellig, a.ust[1900], 950), ...satz(a.vorsteuerRc, a.ustRc, 1_900)]),
      ]);
      expect(await jahr(2026)).toEqual({ gewinn: 5_950, ustJeMonat: [[11, 950]] });
    });

    /*
     * Die Steuer wandert nur in der Bilanz weiter, noch ohne Zahlung ans Finanzamt (§ 11 Abs. 2 Satz 1 EStG): Vereinnahmt bleibt sie. Die
     * DATEV-Formel zieht sie ab, der Abgleich zeigt das.
     */
    it.each(
      kr === "SKR03"
        ? [
            ["Umsatzsteuer auf „Verbindlichkeiten aus Steuern“", "1770", "1736"],
            ["Umsatzsteuer eines anderen EU-Landes auf die Abführung (OSS)", "1767", "1729"],
          ]
        : [
            ["Umsatzsteuer auf „Verbindlichkeiten aus Steuern“", "3800", "3700"],
            ["Umsatzsteuer eines anderen EU-Landes auf die Abführung (OSS)", "3817", "3799"],
          ],
    )("%s umgebucht, noch nicht gezahlt: Die Einnahme bleibt 119,00 €, der Abgleich meldet es", async (_, steuer, verbindlichkeit) => {
      await reset(kr, mode);
      await importieren(kr, [
        buchung("verkauf", "2026-05-04", [
          { account: a.bank, debit: 11_900, credit: 0 },
          { account: a.erloese[1900], debit: 0, credit: 10_000 },
          { account: steuer, debit: 0, credit: 1_900 },
        ]),
        buchung("umbuchung", "2026-12-31", satz(steuer, verbindlichkeit, 1_900)),
      ]);
      expect(await mitGegenprobe(2026)).toMatchObject({ gewinn: 11_900, abweichungen: abweichung(10_000, 11_900) });
    });

    it("dasselbe in einer Sammelbuchung mit einer privat bezahlten Ausgabe: Der Abgleich meldet es", async () => {
      await reset(kr, mode);
      const [steuer, verbindlichkeit] = kr === "SKR03" ? ["1770", "1736"] : ["3800", "3700"];
      await importieren(kr, [
        buchung("verkauf", "2026-05-04", [
          { account: a.bank, debit: 11_900, credit: 0 },
          { account: a.erloese[1900], debit: 0, credit: 10_000 },
          { account: steuer, debit: 0, credit: 1_900 },
        ]),
        buchung("abschluss", "2026-12-31", [...satz(steuer, verbindlichkeit, 1_900), ...satz(a.nebenkostenGeldverkehr, a.privateinlagen, 1_000)]),
      ]);
      expect(await mitGegenprobe(2026)).toMatchObject({ gewinn: 10_900, abweichungen: abweichung(9_000, 10_900) });
    });

    /*
     * Geldeingang und Erlös sind gleich hoch, die Steuer steht gegen ein anderes Bilanzkonto: Die Rechtsschutzversicherung zahlt netto und
     * der Mandant später die Umsatzsteuer, oder der Kunde tritt sein Vorsteuerguthaben ab (gezahlte Umsatzsteuer von 19,00 €).
     */
    it.each([
      ["der Mandant zahlt die Steuer später", kr === "SKR03" ? "1500" : "1300", true, 11_900],
      ["der Kunde tritt sein Guthaben beim Finanzamt ab", kr === "SKR03" ? "1545" : "1420", false, 10_000],
    ])("Verkauf, Geldeingang nur netto, %s: Der Gewinn stimmt", async (_, gegenkonto, nachgezahlt, gewinn) => {
      await reset(kr, mode);
      await importieren(kr, [
        buchung("verkauf", "2026-02-10", [
          { account: a.bank, debit: 10_000, credit: 0 },
          { account: gegenkonto, debit: 1_900, credit: 0 },
          { account: a.erloese[1900], debit: 0, credit: 10_000 },
          { account: nichtFaellig, debit: 0, credit: 1_900 },
        ]),
        ...(nachgezahlt ? [buchung("steuer", "2026-03-10", satz(a.bank, gegenkonto, 1_900))] : []),
      ]);
      expect((await jahr(2026)).gewinn).toBe(gewinn);
    });

    it("Umsatzsteuer über Geldtransit ans Finanzamt gezahlt: Sie mindert den Gewinn", async () => {
      await reset(kr, mode);
      await importieren(kr, [buchung("zahlung", "2026-02-10", satz(kr === "SKR03" ? "1770" : "3800", a.geldtransit, 1_900))]);
      expect((await jahr(2026)).gewinn).toBe(-1_900);
    });

    it.each([
      ["nur neu eröffnet", false],
      ["abgeschlossen und neu eröffnet", true],
    ])("im Folgejahr umgebucht, das Steuerkonto dazwischen %s: Die Steuer zählt einmal, im Jahr der Zahlung", async (_, abgeschlossen) => {
      await reset(kr, mode);
      await importieren(kr, [
        rechnungMitSteuerAuf(nichtFaellig),
        rate("rate-1", "2026-11-02"),
        rate("rate-2", "2026-12-15"),
        ...(abgeschlossen ? [buchung("abschluss", "2026-12-31", satz(nichtFaellig, "9000", 1_900))] : []),
        buchung("eroeffnung", "2027-01-01", satz("9000", nichtFaellig, 1_900)),
        buchung("umbuchung", "2027-01-31", satz(nichtFaellig, a.ust[1900], 1_900)),
      ]);
      expect((await jahr(2026)).gewinn).toBe(11_900);
      expect(await jahr(2027)).toEqual({ gewinn: 0, ustJeMonat: [] });
    });

    /*
     * Die Zahlung einer Rechnung, die nur als Saldenvortrag im Journal steht, zählt nicht. Hat die Kanzlei den Erlös netto nachgebucht, kommt
     * die Steuer erst mit der Umbuchung in die EÜR. Bei jeder anderen Rechnung steht sie dort schon mit der Zahlung.
     */
    describe("Rechnung aus dem Saldenvortrag", () => {
      const vortrag = buchung("vortrag", "2026-01-01", [
        { account: a.forderungen, debit: 11_900, credit: 0 },
        { account: "9000", debit: 0, credit: 10_000 },
        { account: nichtFaellig, debit: 0, credit: 1_900 },
      ]);
      const bezahlt = buchung("vortrag-bezahlt", "2026-02-02", satz(a.bank, a.forderungen, 11_900), "vortrag");
      const erloes = satz("9000", a.erloese[1900], 10_000);
      const steuer = satz(nichtFaellig, a.ust[1900], 1_900);

      it.each(["einzelunternehmen", "gmbh"])("bezahlt, Erlös nachgebucht, Steuer umgebucht (%s): 119,00 €", async (rechtsform) => {
        await reset(kr, mode, rechtsform);
        await importieren(kr, [vortrag, bezahlt, buchung("erloes", "2026-02-02", erloes), buchung("steuer", "2026-02-28", steuer)]);
        expect(await mitGegenprobe(2026)).toEqual({
          gewinn: 11_900,
          ustJeMonat: [[2, 1_900]],
          abweichungen: rechtsform === "gmbh" ? [] : abweichung(10_000, 11_900),
        });
      });

      /* Jedes Jahr gegen 9000 abgeschlossen und neu eröffnet: Die Steuer ist danach dieselbe wie vorher. */
      const steuerAbgeschlossen = buchung("abschluss-steuer", "2026-12-31", satz(nichtFaellig, "9000", 1_900));
      const steuerEroeffnet = buchung("eroeffnung-steuer", "2027-01-01", satz("9000", nichtFaellig, 1_900));

      it("im Dezember bezahlt, abgeschlossen, neu eröffnet und im Januar umgebucht: Der Abgleich meldet die Steuer", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          vortrag,
          { ...bezahlt, date: "2026-12-10" },
          buchung("erloes", "2026-12-10", erloes),
          steuerAbgeschlossen,
          steuerEroeffnet,
          buchung("steuer", "2027-01-31", steuer),
        ]);
        expect(await mitGegenprobe(2027)).toEqual({ gewinn: 1_900, ustJeMonat: [[1, 1_900]], abweichungen: abweichung(0, 1_900) });
      });

      it("je Konto vorgetragen, abgeschlossen, neu eröffnet und erst dann bezahlt: 119,00 €, der Abgleich meldet es", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          buchung("vortrag-2026", "2026-01-01", satz(a.forderungen, "9000", 11_900)),
          buchung("vortrag-steuer", "2026-01-01", satz("9000", nichtFaellig, 1_900)),
          buchung("abschluss", "2026-12-31", satz("9000", a.forderungen, 11_900)),
          steuerAbgeschlossen,
          buchung("vortrag", "2027-01-01", satz(a.forderungen, "9000", 11_900)),
          steuerEroeffnet,
          { ...bezahlt, date: "2027-02-02" },
          buchung("erloes", "2027-02-02", erloes),
          buchung("steuer", "2027-02-28", steuer),
        ]);
        expect(await mitGegenprobe(2027)).toEqual({ gewinn: 11_900, ustJeMonat: [[2, 1_900]], abweichungen: abweichung(10_000, 11_900) });
      });

      it("in einer Buchung abgeschlossen und neu eröffnet, ohne Zahlungsbezug bezahlt: 119,00 €, der Abgleich meldet es", async () => {
        await reset(kr, mode);
        const { settles: _bezug, ...ohneBezug } = bezahlt;
        await importieren(kr, [
          vortrag,
          buchung("abschluss", "2026-12-31", [...satz("9000", a.forderungen, 11_900), ...satz(nichtFaellig, "9000", 1_900)]),
          { ...vortrag, externalId: "eroeffnung", date: "2027-01-01" },
          { ...ohneBezug, date: "2027-02-02" },
          buchung("erloes", "2027-02-02", erloes),
          buchung("steuer", "2027-02-28", steuer),
        ]);
        expect(await mitGegenprobe(2027)).toEqual({ gewinn: 11_900, ustJeMonat: [[2, 1_900]], abweichungen: abweichung(10_000, 11_900) });
      });

      it("Journal beginnt ohne Eröffnung, je Konto erst im zweiten Jahr vorgetragen: 119,00 €, der Abgleich meldet es", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          buchung("verkauf", "2026-11-02", satz(a.bank, a.erloese[0], 1_000)),
          buchung("vortrag", "2027-01-01", satz(a.forderungen, "9000", 11_900)),
          steuerEroeffnet,
          { ...bezahlt, date: "2027-02-02" },
          buchung("erloes", "2027-02-02", erloes),
          buchung("steuer", "2027-02-28", steuer),
        ]);
        expect(await mitGegenprobe(2027)).toEqual({ gewinn: 11_900, ustJeMonat: [[2, 1_900]], abweichungen: abweichung(10_000, 11_900) });
      });

      it("Journal beginnt ohne Eröffnung mit einer umgebuchten Rechnung, im zweiten Jahr je Konto vorgetragen: 119,00 €, der Abgleich meldet es", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          rechnungMitSteuerAuf(nichtFaellig),
          rate("rate-1", "2026-10-15"),
          rate("rate-2", "2026-11-02"),
          buchung("umbuchung", "2026-11-30", steuer),
          buchung("vortrag", "2027-01-01", satz(a.forderungen, "9000", 11_900)),
          steuerEroeffnet,
          { ...bezahlt, date: "2027-02-02" },
          buchung("erloes", "2027-02-02", erloes),
          buchung("steuer", "2027-02-28", steuer),
        ]);
        expect(await mitGegenprobe(2027)).toEqual({ gewinn: 11_900, ustJeMonat: [[2, 1_900]], abweichungen: abweichung(10_000, 11_900) });
      });

      /* Der zweite Vortrag ist die ältere Rechnung, der erste wiederholt, was schon im Journal steht. */
      it("Journal beginnt ohne Eröffnung, im zweiten Jahr eine Rechnung daraus und eine ältere vorgetragen: Die ältere meldet der Abgleich", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          rechnungMitSteuerAuf(nichtFaellig),
          buchung("eroeffnung-rechnung", "2027-01-01", satz("9000", nichtFaellig, 1_900)),
          buchung("vortrag", "2027-01-01", satz(a.forderungen, "9000", 11_900)),
          steuerEroeffnet,
          { ...bezahlt, date: "2027-02-02" },
          buchung("erloes", "2027-02-02", erloes),
          buchung("steuer", "2027-02-28", steuer),
        ]);
        expect(await mitGegenprobe(2027)).toMatchObject({ gewinn: 11_900, ustJeMonat: [[2, 1_900]] });
      });

      it("Rechnung aus dem Journal im zweiten Jahr wiederholt und umgebucht, im dritten eine ältere vorgetragen: Die ältere meldet der Abgleich", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          rechnungMitSteuerAuf(nichtFaellig),
          rate("rate-1", "2026-11-02"),
          rate("rate-2", "2026-12-15"),
          steuerEroeffnet,
          buchung("umbuchung", "2027-01-31", steuer),
          buchung("vortrag", "2028-01-01", satz(a.forderungen, "9000", 11_900)),
          buchung("vortrag-steuer", "2028-01-01", satz("9000", nichtFaellig, 1_900)),
          { ...bezahlt, date: "2028-02-02" },
          buchung("erloes", "2028-02-02", erloes),
          buchung("steuer", "2028-02-28", steuer),
        ]);
        expect((await jahr(2027)).gewinn).toBe(0);
        expect(await mitGegenprobe(2028)).toEqual({ gewinn: 11_900, ustJeMonat: [[2, 1_900]], abweichungen: abweichung(10_000, 11_900) });
      });

      it.each([
        ["mit Zahlungsbezug", "vortrag"],
        ["ohne Zahlungsbezug", undefined],
      ])("Gutschrift erst im zweiten Jahr vorgetragen, %s: −119,00 €, der Abgleich meldet es", async (_, bezug) => {
        await reset(kr, mode);
        await importieren(kr, [
          rechnungMitSteuerAuf(nichtFaellig),
          rate("rate-1", "2026-11-02"),
          rate("rate-2", "2026-12-15"),
          buchung("umbuchung", "2026-12-31", steuer),
          buchung("vortrag", "2027-01-01", [...satz("9000", a.forderungen, 11_900), ...satz(nichtFaellig, "9000", 1_900)]),
          buchung("ausgezahlt", "2027-02-02", satz(a.forderungen, a.bank, 11_900), bezug),
          buchung("erloes", "2027-02-02", satz(a.erloese[1900], "9000", 10_000)),
          buchung("steuer", "2027-02-28", satz(a.ust[1900], nichtFaellig, 1_900)),
        ]);
        expect(await mitGegenprobe(2027)).toEqual({ gewinn: -11_900, ustJeMonat: [[2, -1_900]], abweichungen: abweichung(-10_000, -11_900) });
      });

      it("Gutschrift vorgetragen, vor ihrer Umbuchung eine andere Rechnung umgebucht: Deren Steuer zählt nicht noch einmal", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          buchung("vortrag", "2026-01-01", [...satz("9000", a.forderungen, 11_900), ...satz(nichtFaellig, "9000", 1_900)]),
          buchung("ausgezahlt", "2026-02-02", satz(a.forderungen, a.bank, 11_900), "vortrag"),
          buchung("erloes", "2026-02-02", satz(a.erloese[1900], "9000", 10_000)),
          rechnungMitSteuerAuf(nichtFaellig),
          rate("zahlung", "2026-11-02"),
          umbuchung("umbuchung", "2026-11-30"),
          buchung("steuer", "2026-12-15", satz(a.ust[1900], nichtFaellig, 1_900)),
        ]);
        expect(await mitGegenprobe(2026)).toMatchObject({
          gewinn: -5_950,
          ustJeMonat: [
            [11, 950],
            [12, -1_900],
          ],
        });
      });

      it("Vortrag und eine andere Rechnung zusammen umgebucht: Jede Steuer zählt einmal", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          vortrag,
          bezahlt,
          buchung("erloes", "2026-02-02", erloes),
          rechnungMitSteuerAuf(nichtFaellig),
          rate("zahlung", "2026-11-02"),
          buchung("umbuchung", "2026-11-30", satz(nichtFaellig, a.ust[1900], 2_850)),
        ]);
        expect(await mitGegenprobe(2026)).toMatchObject({ gewinn: 17_850, ustJeMonat: [[11, 2_850]] });
      });

      it("Eröffnung erst nach einer anderen Buchung auf das Steuerkonto gebucht: 119,00 €, der Abgleich meldet es", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          buchung("verkauf", "2026-01-05", [
            { account: a.bank, debit: 11_900, credit: 0 },
            { account: a.erloese[1900], debit: 0, credit: 10_000 },
            { account: nichtFaellig, debit: 0, credit: 1_900 },
          ]),
          buchung("umbuchung", "2026-01-31", steuer),
          buchung("vortrag", "2026-01-31", satz(a.forderungen, "9000", 11_900)),
          buchung("vortrag-steuer", "2026-01-31", satz("9000", nichtFaellig, 1_900)),
          { ...bezahlt, date: "2026-02-02" },
          buchung("erloes", "2026-02-02", erloes),
          buchung("steuer", "2026-02-28", steuer),
        ]);
        expect(await mitGegenprobe(2026)).toMatchObject({ gewinn: 23_800, abweichungen: abweichung(21_900, 23_800) });
      });

      it.each([
        ["Rechnung", 1, 11_900],
        ["Gutschrift", -1, -11_900],
      ] as const)("Rechnung und Gutschrift vorgetragen, die %s erst 2027 beglichen: Der Abgleich meldet die Steuer", async (_name, spaeter, gewinn) => {
        await reset(kr, mode);
        const gedreht = (zeilen: ExternalJournal["lines"]) => zeilen.map((z) => ({ ...z, debit: z.credit, credit: z.debit }));
        const satzJe = (seite: number, zeilen: ExternalJournal["lines"]) => (seite === 1 ? zeilen : gedreht(zeilen));
        const beglichen = (seite: number, year: number) => [
          { ...vortrag, externalId: `vortrag-${year}`, lines: satzJe(seite, vortrag.lines) },
          buchung(`zahlung-${year}`, `${year}-02-02`, satzJe(seite, bezahlt.lines), `vortrag-${year}`),
          buchung(`erloes-${year}`, `${year}-02-02`, satzJe(seite, erloes)),
          buchung(`steuer-${year}`, `${year}-02-28`, satzJe(seite, steuer)),
        ];
        await importieren(kr, [
          ...beglichen(-spaeter, 2026),
          ...beglichen(spaeter, 2027),
          buchung("eroeffnung", "2027-01-01", satzJe(spaeter, satz(a.forderungen, "9000", 11_900))),
          buchung("eroeffnung-steuer", "2027-01-01", satzJe(spaeter, satz("9000", nichtFaellig, 1_900))),
          buchung("eroeffnung-ust", "2027-01-01", satzJe(spaeter, satz(a.ust[1900], "9000", 1_900))),
        ]);
        expect((await mitGegenprobe(2026)).gewinn).toBe(-gewinn);
        expect(await mitGegenprobe(2027)).toMatchObject({ gewinn, abweichungen: abweichung((gewinn / 119) * 100, gewinn) });
      });

      it("Gutschrift, je Konto einzeln vorgetragen: −119,00 €, der Abgleich meldet es", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          buchung("vortrag", "2026-01-01", satz("9000", a.forderungen, 11_900)),
          buchung("vortrag-steuer", "2026-01-01", satz(nichtFaellig, "9000", 1_900)),
          buchung("ausgezahlt", "2026-02-02", satz(a.forderungen, a.bank, 11_900), "vortrag"),
          buchung("erloes", "2026-02-02", satz(a.erloese[1900], "9000", 10_000)),
          buchung("steuer", "2026-02-28", satz(a.ust[1900], nichtFaellig, 1_900)),
        ]);
        expect(await mitGegenprobe(2026)).toEqual({ gewinn: -11_900, ustJeMonat: [[2, -1_900]], abweichungen: abweichung(-10_000, -11_900) });
      });

      it("Erlös und Steuer in einer Buchung nachgebucht: 119,00 €, der Abgleich meldet es", async () => {
        await reset(kr, mode);
        await importieren(kr, [vortrag, bezahlt, buchung("nachbuchung", "2026-02-02", [...erloes, ...steuer])]);
        expect(await mitGegenprobe(2026)).toEqual({ gewinn: 11_900, ustJeMonat: [[2, 1_900]], abweichungen: abweichung(10_000, 11_900) });
      });

      it("je Konto einzeln vorgetragen, neben einer anderen Rechnung: Der Vortrag zählt mit der Umbuchung, die andere Rechnung einmal", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          buchung("vortrag", "2026-01-01", satz(a.forderungen, "9000", 11_900)),
          buchung("vortrag-steuer", "2026-01-01", satz("9000", nichtFaellig, 1_900)),
          bezahlt,
          buchung("erloes", "2026-02-02", erloes),
          buchung("steuer", "2026-02-28", steuer),
          rechnungMitSteuerAuf(nichtFaellig),
          rate("zahlung", "2026-11-02"),
          umbuchung("umbuchung", "2026-11-30"),
        ]);
        expect(await mitGegenprobe(2026)).toEqual({
          gewinn: 17_850,
          ustJeMonat: [
            [2, 1_900],
            [11, 950],
          ],
          abweichungen: abweichung(15_950, 17_850),
        });
      });

      it("Umbuchung zurückgenommen und wiederholt: Die Steuer bleibt einmal gezählt", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          vortrag,
          bezahlt,
          buchung("erloes", "2026-02-02", erloes),
          buchung("steuer", "2026-02-28", steuer),
          buchung("zurueck", "2026-03-31", satz(a.ust[1900], nichtFaellig, 1_900)),
          buchung("noch-einmal", "2026-04-30", steuer),
        ]);
        expect(await mitGegenprobe(2026)).toEqual({
          gewinn: 11_900,
          ustJeMonat: [[2, 1_900]],
          abweichungen: abweichung(10_000, 11_900),
        });
      });

      it("daneben eine Rechnung bezahlt, erstattet und ihre Steuer zurückgebucht: Die Steuer aus dem Vortrag bleibt gezählt", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          vortrag,
          bezahlt,
          buchung("erloes", "2026-02-02", erloes),
          buchung("steuer", "2026-02-28", steuer),
          rechnungMitSteuerAuf(nichtFaellig),
          rate("rate-1", "2026-10-15"),
          rate("rate-2", "2026-11-02"),
          buchung("umbuchung", "2026-11-30", steuer),
          buchung("erstattung", "2026-12-10", [
            { account: a.erloese[1900], debit: 10_000, credit: 0 },
            { account: nichtFaellig, debit: 1_900, credit: 0 },
            { account: a.bank, debit: 0, credit: 11_900 },
          ]),
          buchung("rueckbuchung", "2026-12-31", satz(a.ust[1900], nichtFaellig, 1_900)),
        ]);
        expect(await mitGegenprobe(2026)).toMatchObject({ gewinn: 11_900, abweichungen: abweichung(10_000, 11_900) });
      });

      /* Eine Eröffnungsbuchung mit Forderungen und Verbindlichkeiten lässt kein `settles` zu (externalSettlementProblem). */
      it.each([
        ["Forderung und Steuer", vortrag.lines, []],
        [
          "alle Konten in einer Buchung",
          [...vortrag.lines, ...satz(a.bank, "9000", 50_000), ...satz("9000", a.verbindlichkeiten, 5_000)],
          [buchung("lieferant", "2026-02-02", satz(a.verbindlichkeiten, a.bank, 5_000))],
        ],
      ])("Zahlung ohne Zahlungsbezug (Vortrag: %s): 119,00 €, der Abgleich meldet es", async (_, lines, weitere) => {
        await reset(kr, mode);
        const { settles: _bezug, ...ohneBezug } = bezahlt;
        await importieren(kr, [{ ...vortrag, lines }, ohneBezug, ...weitere, buchung("erloes", "2026-02-02", erloes), buchung("steuer", "2026-02-28", steuer)]);
        expect(await mitGegenprobe(2026)).toEqual({ gewinn: 11_900, ustJeMonat: [[2, 1_900]], abweichungen: abweichung(10_000, 11_900) });
      });

      it("noch nicht bezahlt, nur ein Lieferant ohne Zahlungsbezug: Die Umbuchung einer anderen Rechnung zählt nicht noch einmal", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          { ...vortrag, lines: [...vortrag.lines, ...satz("9000", a.verbindlichkeiten, 5_000)] },
          buchung("lieferant", "2026-02-02", satz(a.verbindlichkeiten, a.bank, 5_000)),
          rechnungMitSteuerAuf(nichtFaellig),
          rate("zahlung", "2026-11-02"),
          umbuchung("umbuchung", "2026-11-30"),
        ]);
        expect(await mitGegenprobe(2026)).toMatchObject({ gewinn: 5_950, ustJeMonat: [[11, 950]] });
      });

      it("Rechnung aus dem Vorjahr im Journal, dann noch einmal vorgetragen und bezahlt: Der Abgleich meldet die Steuer", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          rechnungMitSteuerAuf(nichtFaellig),
          { ...vortrag, date: "2027-01-01" },
          { ...bezahlt, date: "2027-02-02" },
          buchung("steuer", "2027-02-28", steuer),
        ]);
        expect(await mitGegenprobe(2027)).toEqual({ gewinn: 1_900, ustJeMonat: [[2, 1_900]], abweichungen: abweichung(0, 1_900) });
      });

      it("zwei Rechnungen vorgetragen, eine ohne Zahlungsbezug bezahlt: Die offene zählt nicht als bezahlt", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          vortrag,
          buchung("vortrag-debitor", "2026-01-01", [
            { account: "10001", debit: 5_950, credit: 0 },
            { account: "9000", debit: 0, credit: 5_000 },
            { account: nichtFaellig, debit: 0, credit: 950 },
          ]),
          buchung("bezahlt-debitor", "2026-02-02", satz(a.bank, "10001", 5_950)),
          buchung("erloes", "2026-02-02", satz("9000", a.erloese[1900], 5_000)),
          umbuchung("umbuchung-1", "2026-02-28"),
          rechnungMitSteuerAuf(nichtFaellig),
          rate("zahlung", "2026-11-02"),
          umbuchung("umbuchung-2", "2026-11-30"),
        ]);
        expect(await mitGegenprobe(2026)).toMatchObject({
          gewinn: 11_900,
          ustJeMonat: [
            [2, 950],
            [11, 950],
          ],
        });
      });

      it("Umsatz- und Vorsteuer gleich hoch, zum Jahresende in einer Buchung abgeschlossen: Der Abschluss ist keine Umbuchung", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          buchung("vortrag", "2026-01-01", [...satz(a.vorsteuer[1900], "9000", 1_900), ...satz("9000", nichtFaellig, 1_900)]),
          buchung("abschluss", "2026-12-31", [...satz("9000", a.vorsteuer[1900], 1_900), ...satz(nichtFaellig, "9000", 1_900)]),
        ]);
        expect(await jahr(2026)).toEqual({ gewinn: 0, ustJeMonat: [] });
      });

      it("nicht umgebucht, zum Jahresende mit der Bank in einer Buchung abgeschlossen: Die Steuer zählt nicht", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          buchung("vortrag", "2026-01-01", [...satz(a.bank, "9000", 5_000), ...satz("9000", nichtFaellig, 1_900)]),
          buchung("abschluss", "2026-12-31", [...satz("9000", a.bank, 5_000), ...satz(nichtFaellig, "9000", 1_900)]),
        ]);
        expect(await jahr(2026)).toEqual({ gewinn: 0, ustJeMonat: [] });
      });

      it("daneben eine offene Rechnung, zum Jahresende alles gegen den Saldenvortrag abgeschlossen: Der Vortrag bleibt gezählt", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          buchung("vortrag", "2026-01-01", satz(a.forderungen, "9000", 11_900)),
          buchung("vortrag-steuer", "2026-01-01", satz("9000", nichtFaellig, 1_900)),
          bezahlt,
          buchung("erloes", "2026-02-02", erloes),
          buchung("steuer", "2026-02-28", steuer),
          rechnungMitSteuerAuf(nichtFaellig),
          buchung("abschluss", "2026-12-31", satz(nichtFaellig, "9000", 1_900)),
        ]);
        expect(await mitGegenprobe(2026)).toMatchObject({ gewinn: 11_900, ustJeMonat: [[2, 1_900]] });
      });

      it("daneben eine Zahlung mit Umbuchung in derselben Buchung: Ihre Steuer zählt nicht noch einmal", async () => {
        await reset(kr, mode);
        const { lines } = rate("zahlung", "2026-11-02");
        await importieren(kr, [
          vortrag,
          bezahlt,
          buchung("erloes", "2026-02-02", erloes),
          rechnungMitSteuerAuf(nichtFaellig),
          buchung("zahlung", "2026-11-02", [...lines, ...satz(nichtFaellig, a.ust[1900], 950)], "rechnung"),
        ]);
        expect(await jahr(2026)).toEqual({ gewinn: 15_950, ustJeMonat: [[11, 950]] });
      });

      it("Zahllast des Vorjahres vorgetragen und privat ans Finanzamt gezahlt: 19,00 € Ausgabe", async () => {
        await reset(kr, mode);
        const zahllast = kr === "SKR03" ? "1770" : "3800";
        await importieren(kr, [
          buchung("vortrag", "2026-01-01", satz("9000", zahllast, 1_900)),
          buchung("finanzamt", "2026-02-10", satz(zahllast, a.privateinlagen, 1_900)),
        ]);
        expect((await jahr(2026)).gewinn).toBe(-1_900);
      });

      it("Steuer auf „Umsatzsteuer 19 %“ vorgetragen und auf „Umsatzsteuer“ umgebucht: Die Umbuchung ändert nichts", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          { ...vortrag, lines: vortrag.lines.map((z) => (z.account === nichtFaellig ? { ...z, account: a.ust[1900] } : z)) },
          bezahlt,
          buchung("umbuchung", "2026-12-31", satz(a.ust[1900], kr === "SKR03" ? "1770" : "3800", 1_900)),
        ]);
        expect(await jahr(2026)).toEqual({ gewinn: 0, ustJeMonat: [] });
      });

      it("Gutschrift aus dem Saldenvortrag ausgezahlt und nachgebucht: −119,00 €, der Abgleich meldet es", async () => {
        await reset(kr, mode);
        const umgekehrt = (id: string, date: string, lines: typeof steuer, settles?: string) =>
          buchung(
            id,
            date,
            [...lines].reverse().map((z) => ({ ...z, debit: z.credit, credit: z.debit })),
            settles,
          );
        await importieren(kr, [
          umgekehrt("gutschrift", "2026-01-01", vortrag.lines),
          umgekehrt("ausgezahlt", "2026-02-02", bezahlt.lines, "gutschrift"),
          umgekehrt("erloes", "2026-02-02", erloes),
          umgekehrt("steuer", "2026-02-28", steuer),
        ]);
        expect(await mitGegenprobe(2026)).toEqual({ gewinn: -11_900, ustJeMonat: [[2, -1_900]], abweichungen: abweichung(-10_000, -11_900) });
      });

      it("Steuer erst im Folgejahr umgebucht: Der Abgleich meldet es dort", async () => {
        await reset(kr, mode);
        await importieren(kr, [vortrag, bezahlt, buchung("erloes", "2026-02-02", erloes), buchung("steuer", "2027-01-31", steuer)]);
        expect(await jahr(2026)).toEqual({ gewinn: 10_000, ustJeMonat: [] });
        expect(await mitGegenprobe(2027)).toEqual({ gewinn: 1_900, ustJeMonat: [[1, 1_900]], abweichungen: abweichung(0, 1_900) });
        expect(await jahr(2028)).toEqual({ gewinn: 0, ustJeMonat: [] });
      });

      it("daneben eine andere Rechnung: Nur die Steuer aus dem Vortrag zählt mit der Umbuchung", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          vortrag,
          bezahlt,
          buchung("erloes", "2026-02-02", erloes),
          buchung("steuer", "2026-02-28", steuer),
          rechnungMitSteuerAuf(nichtFaellig),
          rate("zahlung", "2026-11-02"),
          umbuchung("umbuchung", "2026-11-30"),
          rate("zahlung-2", "2027-01-15"),
          umbuchung("umbuchung-2", "2027-01-31"),
        ]);
        expect(await mitGegenprobe(2026)).toEqual({
          gewinn: 17_850,
          ustJeMonat: [
            [2, 1_900],
            [11, 950],
          ],
          abweichungen: abweichung(15_950, 17_850),
        });
        expect(await jahr(2027)).toEqual({ gewinn: 5_950, ustJeMonat: [[1, 950]] });
      });

      it("erst im Folgejahr bezahlt: Die Umbuchung einer anderen Rechnung im Vorjahr löst den Vortrag nicht auf", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          vortrag,
          rechnungMitSteuerAuf(nichtFaellig),
          rate("zahlung", "2026-11-02"),
          umbuchung("umbuchung", "2026-11-30"),
          { ...bezahlt, date: "2027-01-15" },
          buchung("erloes", "2027-01-15", erloes),
          buchung("steuer", "2027-02-28", steuer),
        ]);
        // Solange der Vortrag offen ist, weicht die DATEV-Formel ohnehin ab; hier geht es nur um die EÜR
        expect(await mitGegenprobe(2026)).toMatchObject({ gewinn: 5_950, ustJeMonat: [[11, 950]] });
        expect(await mitGegenprobe(2027)).toMatchObject({ gewinn: 11_900, ustJeMonat: [[2, 1_900]] });
      });

      it("mit Erlös in der Eröffnungsbuchung: Die Steuer zählt mit der Zahlung, nicht noch einmal mit der Umbuchung", async () => {
        await reset(kr, mode);
        const mitErloes = buchung("vortrag", "2026-01-01", [
          { account: a.forderungen, debit: 11_900, credit: 0 },
          { account: "9000", debit: 0, credit: 5_000 },
          { account: a.erloese[1900], debit: 0, credit: 5_000 },
          { account: nichtFaellig, debit: 0, credit: 1_900 },
        ]);
        await importieren(kr, [mitErloes, bezahlt, buchung("steuer", "2026-02-28", steuer)]);
        expect(await jahr(2026)).toEqual({ gewinn: 6_900, ustJeMonat: [[2, 1_900]] });
      });

      it("noch nicht bezahlt: Die Umbuchung einer anderen Rechnung zählt nicht noch einmal", async () => {
        await reset(kr, mode);
        await importieren(kr, [vortrag, rechnungMitSteuerAuf(nichtFaellig), rate("zahlung", "2026-11-02"), umbuchung("umbuchung", "2026-11-30")]);
        expect(await mitGegenprobe(2026)).toMatchObject({ gewinn: 5_950, ustJeMonat: [[11, 950]] });
      });

      it("Vortrag aufgelöst, die Rechnung ganz nachgebucht und umgebucht: Die Steuer zählt einmal", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          vortrag,
          bezahlt,
          buchung("aufloesung", "2026-02-02", satz(nichtFaellig, "9000", 1_900)),
          buchung("nachbuchung", "2026-02-02", [
            { account: "9000", debit: 11_900, credit: 0 },
            { account: a.erloese[1900], debit: 0, credit: 10_000 },
            { account: nichtFaellig, debit: 0, credit: 1_900 },
          ]),
          buchung("steuer", "2026-02-28", steuer),
        ]);
        expect(await jahr(2026)).toEqual({ gewinn: 11_900, ustJeMonat: [[2, 1_900]] });
      });

      it("Steuer gegen den Saldenvortrag aufgelöst: Die Umbuchung einer anderen Rechnung zählt nicht noch einmal", async () => {
        await reset(kr, mode);
        await importieren(kr, [
          vortrag,
          bezahlt,
          buchung("nachbuchung", "2026-02-02", [
            { account: "9000", debit: 11_900, credit: 0 },
            { account: a.erloese[1900], debit: 0, credit: 10_000 },
            { account: a.ust[1900], debit: 0, credit: 1_900 },
          ]),
          buchung("aufloesung", "2026-02-02", satz(nichtFaellig, "9000", 1_900)),
          rechnungMitSteuerAuf(nichtFaellig),
          rate("zahlung", "2026-11-02"),
          umbuchung("umbuchung", "2026-11-30"),
        ]);
        expect(await jahr(2026)).toEqual({
          gewinn: 17_850,
          ustJeMonat: [
            [2, 1_900],
            [11, 950],
          ],
        });
      });
    });
  });
});
