import { ACCOUNTS, type Kontenrahmen, type Versteuerung } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { ExternalImport } from "./external-schema.ts";

/*
 * Eine offene Rechnung steht im übernommenen Journal nur als Saldenvortrag: Forderung an 9000 statt an den Erlös, bei
 * Ist-Versteuerung mit der Umsatzsteuer „nicht fällig“. Die Zahlung ist im Jahr des Zuflusses ganz Betriebseinnahme (§ 11 Abs. 1
 * Satz 1 EStG), netto in Zeile 15 und die Umsatzsteuer in Zeile 17 (Anleitung zur Anlage EÜR 2026).
 */
describe.skipIf(!testDatabaseUrl)("Zahlung auf einen importierten Saldenvortrag in der EÜR (Postgres)", () => {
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
  const buchung = (externalId: string, date: string, lines: ExternalJournal["lines"], settles?: string): ExternalJournal => ({
    kind: "journal",
    externalId,
    date,
    description: `Erfunden: ${externalId}`,
    lines,
    ...(settles ? { settles } : {}),
  });
  const soll = (account: string, debit: number) => ({ account, debit, credit: 0 });
  const haben = (account: string, credit: number) => ({ account, debit: 0, credit });

  async function importieren(kontenrahmen: Kontenrahmen, mode: Versteuerung, entries: ExternalJournal[], rechtsform = "einzelunternehmen") {
    await leeren(sql)`truncate company, audit_log, audit_chain, journal_entries, external_imports, lexoffice_imports cascade`;
    await sql`insert into company (id,name,versteuerung,kontenrahmen,rechtsform)
      values (1,'Erfundener Testbetrieb',${mode},${kontenrahmen},${rechtsform})`;
    await imports.runExternalImport("vortrag-test", { version: 2, source: "kanzlei", kontenrahmen, entries }, async () => new Uint8Array());
  }

  const abweichung = (formel: number, euer: number) => [["EÜR: Gewinn nach der DATEV-Formel", formel, euer]];

  /** Gewinn, Einnahmen je Zeile (ohne 0) und was der Abgleich dazu meldet */
  async function jahr(year: number) {
    const { gewinn, einnahmen } = await reports.euerForYear(year);
    const { zeilen, hinweise } = await abgleich.euerAbgleich(year);
    return {
      gewinn,
      einnahmen: Object.fromEntries(einnahmen.filter((z) => z.amount !== 0).map((z) => [z.key, z.amount])),
      abweichungen: abgleich.abweichungen(zeilen).map((z) => [z.posten, z.journal, z.quelle]),
      hinweise,
    };
  }

  /** Zeilen der EÜR 2026 mit ihrem Hinweis */
  async function notizen() {
    const { einnahmen, ausgaben } = await reports.euerForYear(2026);
    return [...einnahmen, ...ausgaben].filter((z) => z.note).map((z) => [z.key, z.note]);
  }

  describe.each([
    ["SKR03", "ist", "1760"],
    ["SKR04", "soll", "3810"],
  ] as const)("%s/%s", (kr, mode, nichtFaellig) => {
    const a = ACCOUNTS[kr];
    const vortrag = buchung("vortrag", "2026-01-01", [soll(a.forderungen, 11_900), haben("9000", 10_000), haben(nichtFaellig, 1_900)]);
    const bruttovortrag = buchung("vortrag", "2026-01-01", [soll(a.forderungen, 11_900), haben("9000", 11_900)]);
    const zahlung = (id: string, date: string, betrag: number, settles?: string) =>
      buchung(id, date, [soll(a.bank, betrag), haben(a.forderungen, betrag)], settles);
    const bezahlt = { gewinn: 11_900, einnahmen: { einnahmenSteuerpflichtig: 10_000, vereinnahmteUst: 1_900 }, abweichungen: [], hinweise: [] };

    // Von Hand nachgebuchter Erlös und die Gegenbuchung dazu
    const nachgebucht = buchung("erloes", "2026-02-02", [soll("9000", 11_900), haben(a.erloese[1900], 10_000), haben(a.ust[1900], 1_900)]);
    const zurueck = buchung("zurueck", "2026-03-03", [haben("9000", 11_900), soll(a.erloese[1900], 10_000), soll(a.ust[1900], 1_900)]);
    const forderung = "Im Saldenvortrag vom 01.01.2026 steht mindestens eine Forderung ohne Umsatzsteuer, die mit 19 % oder 7 % zum ganzen Betrag passt";
    const verbindlichkeit = "Zahlungen auf Verbindlichkeiten aus dem Saldenvortrag vom 01.01.2026 zählen nicht als Ausgabe";
    const nichtVerrechnet = "die Haben nicht oder nur zum Teil mit den Zahlungen dieses Jahres auf vorgetragene Rechnungen verrechnen konnte";

    it("Die Zahlung zählt ganz als Einnahme, wie bei der ursprünglichen Rechnungsbuchung", async () => {
      const rechnung = buchung("rechnung", "2025-12-01", [soll(a.forderungen, 11_900), haben(a.erloese[1900], 10_000), haben(nichtFaellig, 1_900)]);
      await importieren(kr, mode, [rechnung, zahlung("zahlung", "2026-02-02", 11_900, "rechnung")]);
      expect(await jahr(2026)).toEqual(bezahlt);

      await importieren(kr, mode, [vortrag, zahlung("zahlung", "2026-02-02", 11_900, "vortrag")]);
      expect(await jahr(2026)).toEqual(bezahlt);
    });

    it("Die Zahlung zählt auch ganz, wenn sie die Steuer in derselben Buchung umbucht", async () => {
      await importieren(kr, mode, [
        vortrag,
        buchung("zahlung", "2026-02-02", [soll(a.bank, 11_900), haben(a.forderungen, 11_900), soll(nichtFaellig, 1_900), haben(a.ust[1900], 1_900)], "vortrag"),
      ]);
      expect(await jahr(2026)).toEqual(bezahlt);
    });

    it("Zwei Raten in zwei Jahren zählen je zur Hälfte, der offene Rest ist keine Abweichung", async () => {
      await importieren(kr, mode, [vortrag, zahlung("rate-1", "2026-02-02", 5_950, "vortrag"), zahlung("rate-2", "2027-02-02", 5_950, "vortrag")]);
      const rate = { gewinn: 5_950, einnahmen: { einnahmenSteuerpflichtig: 5_000, vereinnahmteUst: 950 }, abweichungen: [], hinweise: [] };
      expect(await jahr(2026)).toEqual(rate);
      expect(await jahr(2027)).toEqual(rate);
    });

    it("Solange die vorgetragene Rechnung offen ist, meldet der Abgleich nichts", async () => {
      await importieren(kr, mode, [vortrag]);
      expect(await jahr(2026)).toEqual({ gewinn: 0, einnahmen: {}, abweichungen: [], hinweise: [] });
    });

    it("Ohne Zahlungsbezug zählt sie nicht, und der Abgleich nennt sie ungeklärt", async () => {
      await importieren(kr, mode, [vortrag, zahlung("zahlung", "2026-02-02", 11_900)]);
      expect(await jahr(2026)).toEqual({
        gewinn: 0,
        einnahmen: {},
        abweichungen: abweichung(11_900, 0),
        hinweise: [expect.stringContaining("keinen Zahlungsbezug")],
      });
    });

    it("Die Auszahlung einer vorgetragenen Gutschrift mindert Einnahme und Umsatzsteuer, auch nachgebucht nur einmal", async () => {
      const gutschrift = buchung("vortrag", "2026-01-01", [soll("9000", 10_000), soll(nichtFaellig, 1_900), haben(a.forderungen, 11_900)]);
      const auszahlung = buchung("auszahlung", "2026-02-02", [soll(a.forderungen, 11_900), haben(a.bank, 11_900)], "vortrag");
      await importieren(kr, mode, [gutschrift, auszahlung]);
      const ausgezahlt = { ...bezahlt, gewinn: -11_900, einnahmen: { einnahmenSteuerpflichtig: -10_000, vereinnahmteUst: -1_900 } };
      expect(await jahr(2026)).toEqual(ausgezahlt);
      await importieren(kr, mode, [gutschrift, auszahlung, zurueck]);
      expect(await jahr(2026)).toEqual(ausgezahlt);
    });

    const erloes = (id: string, date: string, betrag: number) => buchung(id, date, [soll("9000", betrag), haben(a.erloese[1900], betrag)]);
    const umbuchung = (date: string) => buchung("umbuchung", date, [soll(nichtFaellig, 1_900), haben(a.ust[1900], 1_900)]);
    const aufloesung = buchung("aufloesung", "2026-02-02", [soll(nichtFaellig, 1_900), haben("9000", 1_900)]);

    it.each([
      ["der Erlös", [erloes("erloes", "2026-02-02", 10_000)]],
      ["der Erlös, die Steuer umgebucht", [erloes("erloes", "2026-02-02", 10_000), umbuchung("2026-02-28")]],
      ["der Erlös in zwei Teilen", [erloes("teil-1", "2026-02-02", 4_000), erloes("teil-2", "2026-12-31", 6_000)]],
      ["nur ein Teil des Erlöses", [erloes("teil-1", "2026-02-02", 4_000)]],
      ["Erlös und Steuer", [nachgebucht]],
      ["Erlös und Steuer, die vorgetragene Steuer aufgelöst", [nachgebucht, aufloesung]],
      ["Erlös und Steuer, mit einer Gegenbuchung zurückgenommen", [nachgebucht, zurueck]],
    ])("Hat die Kanzlei schon nachgebucht (%s), zählt die Rechnung trotzdem einmal, ohne Meldung", async (_, weitere) => {
      await importieren(kr, mode, [vortrag, zahlung("zahlung", "2026-02-02", 11_900, "vortrag"), ...weitere]);
      expect(await jahr(2026)).toEqual(bezahlt);
    });

    it("Nur die Umsatzsteuer umgebucht: Sie zählt mit der Zahlung und nicht noch einmal, auch zur Hälfte oder erst im Folgejahr bezahlt", async () => {
      await importieren(kr, mode, [vortrag, zahlung("zahlung", "2026-02-02", 11_900, "vortrag"), umbuchung("2026-02-28")]);
      expect(await jahr(2026)).toEqual(bezahlt);
      await importieren(kr, mode, [vortrag, zahlung("rate", "2026-02-02", 5_950, "vortrag"), umbuchung("2026-02-28")]);
      expect(await jahr(2026)).toEqual({ ...bezahlt, gewinn: 5_950, einnahmen: { einnahmenSteuerpflichtig: 5_000, vereinnahmteUst: 950 } });
      await importieren(kr, mode, [vortrag, zahlung("zahlung", "2027-02-02", 11_900, "vortrag"), umbuchung("2027-02-28")]);
      expect(await jahr(2026)).toEqual({ gewinn: 0, einnahmen: {}, abweichungen: [], hinweise: [] });
      expect(await jahr(2027)).toEqual(bezahlt);
    });

    it("Zwei Rechnungen bezahlt, eine davon nachgebucht: Jede zählt einmal", async () => {
      const zahlungen = [zahlung("zahlung", "2026-02-02", 11_900, "vortrag"), zahlung("zahlung-2", "2026-03-02", 11_900, "vortrag-2")];
      await importieren(kr, mode, [vortrag, { ...vortrag, externalId: "vortrag-2" }, ...zahlungen, erloes("erloes", "2026-03-02", 10_000)]);
      expect(await jahr(2026)).toEqual({ ...bezahlt, gewinn: 23_800, einnahmen: { einnahmenSteuerpflichtig: 20_000, vereinnahmteUst: 3_800 } });
    });

    it("Mehr nachgebucht als bezahlt: Der Rest zählt als Erlös, und der Abgleich meldet ihn", async () => {
      await importieren(kr, mode, [vortrag, zahlung("rate", "2026-02-02", 5_950, "vortrag"), erloes("erloes", "2026-02-02", 10_000)]);
      const { gewinn, abweichungen, hinweise } = await jahr(2026);
      expect([gewinn, abweichungen, hinweise]).toEqual([10_950, abweichung(5_950, 10_950), [expect.stringContaining(nichtVerrechnet)]]);
      expect(await notizen()).toEqual([["einnahmenSteuerpflichtig", expect.stringContaining(nichtVerrechnet)]]);
    });

    it("Erst im Jahr nach der Zahlung nachgebucht: Der Erlös zählt dort noch einmal, und der Abgleich meldet ihn, bis eine Gegenbuchung ihn aufhebt", async () => {
      const buchungen = [vortrag, zahlung("zahlung", "2026-12-10", 11_900, "vortrag"), erloes("erloes", "2027-01-15", 10_000)];
      await importieren(kr, mode, buchungen);
      expect(await jahr(2026)).toEqual(bezahlt);
      const { gewinn, abweichungen, hinweise } = await jahr(2027);
      expect([gewinn, abweichungen, hinweise]).toEqual([10_000, abweichung(0, 10_000), [expect.stringContaining(nichtVerrechnet)]]);
      await importieren(kr, mode, [...buchungen, buchung("zurueck", "2027-03-03", [soll(a.erloese[1900], 10_000), haben("9000", 10_000)])]);
      expect(await jahr(2027)).toEqual({ gewinn: 0, einnahmen: {}, abweichungen: [], hinweise: [] });
    });

    it.each([
      ["der Erlös", erloes("nach", "2026-06-30", 10_000), 10_000, 0],
      ["Erlös und Steuer", { ...nachgebucht, date: "2026-06-30" }, 11_900, 0],
      ["Erfolgssummen", erloes("nach", "2026-06-30", 500_000), 500_000, 490_000],
    ])("Vor dem Jahr der Zahlung nachgebucht (%s): Der Abgleich meldet es im Jahr der Nachbuchung", async (_, nach, gezaehlt, formel) => {
      await importieren(kr, mode, [vortrag, nach, zahlung("zahlung", "2027-02-02", 11_900, "vortrag")]);
      const { gewinn, abweichungen, hinweise } = await jahr(2026);
      expect([gewinn, abweichungen, hinweise]).toEqual([gezaehlt, abweichung(formel, gezaehlt), [expect.stringContaining(nichtVerrechnet)]]);
      expect(await jahr(2027)).toEqual(bezahlt);
    });

    const amVortragstag = { ...nachgebucht, date: "2026-01-01" };
    const ganz = zahlung("zahlung", "2026-02-02", 11_900, "vortrag");
    const zweite = { ...bruttovortrag, externalId: "vortrag-2" };
    const zweiteBezahlt = zahlung("zahlung-2", "2026-03-02", 11_900, "vortrag-2");

    it.each([
      ["Erlös und Steuer, bezahlt", [amVortragstag, ganz], 11_900, 23_800],
      ["der Erlös, bezahlt", [erloes("nach", "2026-01-01", 10_000), ganz], 11_900, 21_900],
      ["der Erlös, die Steuer später umgebucht, bezahlt", [erloes("nach", "2026-01-01", 10_000), ganz, umbuchung("2026-02-28")], 11_900, 21_900],
      ["Erlös und Steuer, zur Hälfte bezahlt", [amVortragstag, zahlung("rate", "2026-02-02", 5_950, "vortrag")], 5_950, 17_850],
      ["Erlös und Steuer, noch offen", [amVortragstag], 0, 11_900],
      ["Erfolgssummen, bezahlt", [erloes("summe", "2026-01-01", 500_000), ganz], 501_900, 511_900],
      ["Erfolgssummen, noch offen", [erloes("summe", "2026-01-01", 500_000)], 490_000, 500_000],
    ])(
      "Am Tag des Vortrags gebucht (%s): Nachbuchung und Erfolgssumme sehen gleich aus, beides zählt, der Abgleich meldet es",
      async (_, weitere, formel, gezaehlt) => {
        await importieren(kr, mode, [vortrag, ...weitere]);
        const { gewinn, abweichungen, hinweise } = await jahr(2026);
        expect([gewinn, abweichungen, hinweise]).toEqual([gezaehlt, abweichung(formel, gezaehlt), [expect.stringContaining(nichtVerrechnet)]]);
      },
    );

    it("Am Tag des Vortrags nachgebucht, erst im Folgejahr bezahlt: Der Abgleich meldet das Jahr der Nachbuchung", async () => {
      await importieren(kr, mode, [vortrag, amVortragstag, zahlung("zahlung", "2027-02-02", 11_900, "vortrag")]);
      const { gewinn, abweichungen } = await jahr(2026);
      expect([gewinn, abweichungen]).toEqual([11_900, abweichung(0, 11_900)]);
      expect(await jahr(2027)).toEqual(bezahlt);
    });

    it("Am Tag des Vortrags nachgebucht und später zurückgenommen: Die Rechnung zählt einmal, der Abgleich stimmt", async () => {
      await importieren(kr, mode, [vortrag, amVortragstag, ganz, zurueck]);
      const { gewinn, abweichungen } = await jahr(2026);
      expect([gewinn, abweichungen]).toEqual([11_900, []]);
    });

    // Sonst höbe der Abzug für den Vortragstag die Abweichung der Zahlung auf, die in der EÜR fehlt
    it.each([
      ["brutto vorgetragen und bezahlt", [bruttovortrag, ganz], 511_900, 500_000],
      ["Zahlung ohne Zahlungsbezug", [vortrag, zahlung("zahlung", "2026-02-02", 11_900)], 511_900, 500_000],
      ["daneben eine Rechnung brutto vorgetragen, beide bezahlt", [vortrag, ganz, zweite, zweiteBezahlt], 523_800, 511_900],
    ])("Erfolgssummen vom Tag des Vortrags verdecken keine Zahlung, die nicht zählt (%s)", async (_, weitere, formel, gezaehlt) => {
      await importieren(kr, mode, [...weitere, erloes("summe", "2026-01-01", 500_000)]);
      const { gewinn, abweichungen } = await jahr(2026);
      expect([gewinn, abweichungen]).toEqual([gezaehlt, abweichung(formel, gezaehlt)]);
    });

    it("Erfolgssummen vom Tag des Vortrags, die Rechnung im Folgejahr bezahlt und nachgebucht: Das Folgejahr stimmt ohne Meldung", async () => {
      const spaeter = [zahlung("zahlung", "2027-02-02", 11_900, "vortrag"), { ...nachgebucht, date: "2027-02-02" }];
      await importieren(kr, mode, [vortrag, erloes("summe", "2026-01-01", 500_000), ...spaeter]);
      expect(await jahr(2027)).toEqual(bezahlt);
    });

    it("Drei Cent zu viel nachgebucht, daneben weitere Vorträge: Sie erweitern nicht, was als Rundung einer Nachbuchung gilt", async () => {
      const lieferanten = ["1", "2", "3"].map((nr) => buchung(`lieferant-${nr}`, "2026-01-01", [soll("9000", 5_950), haben(a.verbindlichkeiten, 5_950)]));
      await importieren(kr, mode, [vortrag, ...lieferanten, ganz, erloes("nach", "2026-02-02", 10_003)]);
      const { gewinn, abweichungen, hinweise } = await jahr(2026);
      expect([gewinn, abweichungen, hinweise]).toEqual([11_903, [], [expect.stringContaining(nichtVerrechnet)]]);
    });

    it("Erfolgssummen vor dem Tag des Vortrags können keine Nachbuchung sein: Beides zählt, der Abgleich stimmt", async () => {
      await importieren(kr, mode, [{ ...vortrag, date: "2026-01-31" }, erloes("summe", "2026-01-30", 500_000), ganz]);
      const { gewinn, abweichungen, hinweise } = await jahr(2026);
      expect([gewinn, abweichungen, hinweise]).toEqual([511_900, [], [expect.stringContaining(nichtVerrechnet)]]);
    });

    // Was der Hinweis rät: am selben Tag zurücknehmen, am Tag der Zahlung neu buchen
    const neuGebucht = [amVortragstag, { ...zurueck, date: "2026-01-01" }, { ...nachgebucht, externalId: "neu" }];

    it("Am Tag des Vortrags nachgebucht und nach dem Hinweis berichtigt: Die Rechnung zählt einmal, die Meldung ist weg", async () => {
      await importieren(kr, mode, [vortrag, ganz, ...neuGebucht]);
      expect(await jahr(2026)).toEqual(bezahlt);
      // Brutto vorgetragen bleibt nur der Hinweis zum Vortrag
      await importieren(kr, mode, [bruttovortrag, ganz, ...neuGebucht]);
      expect(await jahr(2026)).toEqual({ ...bezahlt, hinweise: [expect.stringContaining(forderung)] });
    });

    it("Daneben eine zweite Rechnung nachgebucht: Auch nach der Berichtigung zählt jede einmal", async () => {
      const andere = [{ ...vortrag, externalId: "vortrag-2" }, zweiteBezahlt, { ...nachgebucht, externalId: "erloes-2", date: "2026-03-02" }];
      await importieren(kr, mode, [vortrag, ganz, ...neuGebucht, ...andere]);
      const { gewinn, abweichungen, hinweise } = await jahr(2026);
      expect([gewinn, abweichungen, hinweise]).toEqual([23_800, [], []]);
    });

    it("Brutto vorgetragen und nachgebucht neben einer Rechnung mit Steuer im Vortrag: Es stimmt erst, wenn beide nachgebucht sind", async () => {
      const beide = [vortrag, ganz, zweite, zweiteBezahlt, { ...nachgebucht, date: "2026-03-02" }];
      await importieren(kr, mode, beide);
      const { gewinn, abweichungen } = await jahr(2026);
      expect([gewinn, abweichungen]).toEqual([11_900, abweichung(23_800, 11_900)]);
      await importieren(kr, mode, [...beide, { ...nachgebucht, externalId: "erloes-2" }]);
      const danach = await jahr(2026);
      expect([danach.gewinn, danach.abweichungen]).toEqual([23_800, []]);
    });

    it("Brutto vorgetragen zählt nur der nachgebuchte Erlös: Der Abgleich stimmt, der Hinweis bleibt", async () => {
      const bezahlung = zahlung("zahlung", "2026-02-02", 11_900, "vortrag");
      await importieren(kr, mode, [bruttovortrag, bezahlung, nachgebucht]);
      expect(await jahr(2026)).toEqual({ ...bezahlt, hinweise: [expect.stringContaining(forderung)] });
      // Mit einer zweiten Rechnung, deren Vortrag die Umsatzsteuer nennt, und zu viel nachgebuchtem Erlös stehen beide Hinweise an derselben Zeile
      const zweite = [{ ...vortrag, externalId: "vortrag-2" }, zahlung("zahlung-2", "2026-03-02", 11_900, "vortrag-2")];
      await importieren(kr, mode, [bruttovortrag, bezahlung, ...zweite, erloes("erloes", "2026-02-03", 500_000)]);
      expect((await jahr(2026)).hinweise).toHaveLength(2);
      expect(await notizen()).toEqual([["einnahmenSteuerpflichtig", expect.stringMatching(new RegExp(`${forderung}.*${nichtVerrechnet}`))]]);
    });

    const gutgeschrieben = buchung("g", "2026-01-01", [soll("9000", 10_000), soll(nichtFaellig, 1_900), haben(a.forderungen, 11_900)]);
    const ausgezahlt = buchung("gz", "2026-02-02", [soll(a.forderungen, 11_900), haben(a.bank, 11_900)], "g");

    it("In Raten bezahlt und je Rate samt Steuer nachgebucht: kein Cent Unterschied, keine Meldung", async () => {
      const gross = buchung("vortrag", "2026-01-01", [soll(a.forderungen, 119_000), haben("9000", 100_000), haben(nichtFaellig, 19_000)]);
      const raten = Array.from({ length: 12 }, (_, i) => {
        const [betrag, netto] = i === 11 ? [9_913, 8_330] : [9_917, 8_334];
        const tag = `2026-${String(i + 1).padStart(2, "0")}-05`;
        const nach = [soll("9000", betrag), haben(a.erloese[1900], netto), haben(a.ust[1900], betrag - netto)];
        return [zahlung(`rate-${i}`, tag, betrag, "vortrag"), buchung(`nach-${i}`, tag, nach)];
      });
      await importieren(kr, mode, [gross, ...raten.flat()]);
      const { gewinn, abweichungen, hinweise } = await jahr(2026);
      expect([gewinn, abweichungen, hinweise]).toEqual([119_000, [], []]);
    });

    it.each([
      ["beide bezahlt", ["1", "2"], 23_800],
      ["eine bezahlt", ["1"], 11_900],
    ])("Zwei Rechnungen erst je Konto, dann einzeln samt Steuer vorgetragen, %s: Jede zählt einmal", async (_, bezahlte, gewinn) => {
      await importieren(kr, mode, [
        buchung("alt", "2026-01-01", [soll(a.forderungen, 23_800), haben("9000", 23_800)]),
        buchung("alt-steuer", "2026-01-01", [soll("9000", 3_800), haben(nichtFaellig, 3_800)]),
        ...["1", "2"].map((nr) => ({ ...vortrag, externalId: `neu-${nr}`, date: "2027-01-01" })),
        ...bezahlte.flatMap((nr) => [
          zahlung(`zahlung-${nr}`, "2027-02-02", 11_900, `neu-${nr}`),
          erloes(`erloes-${nr}`, "2027-02-02", 10_000),
          { ...umbuchung("2027-02-28"), externalId: `umbuchung-${nr}` },
        ]),
      ]);
      const ergebnis = await jahr(2027);
      expect([ergebnis.gewinn, ergebnis.abweichungen]).toEqual([gewinn, []]);
    });

    it.each([
      ["gar nicht", [], 0],
      ["zur Hälfte", [zahlung("rate", "2026-02-02", 5_950, "vortrag")], 5_950],
    ])("Brutto vorgetragen und nachgebucht, %s bezahlt: Der Abgleich meldet es", async (_, zahlungen, formel) => {
      await importieren(kr, mode, [bruttovortrag, nachgebucht, ...zahlungen]);
      const { gewinn, abweichungen, hinweise } = await jahr(2026);
      expect([gewinn, abweichungen]).toEqual([11_900, abweichung(formel, 11_900)]);
      expect(hinweise).toContainEqual(expect.stringContaining(nichtVerrechnet));
    });

    it("Rechnung nachgebucht, aber erst im Folgejahr bezahlt, daneben eine Gutschrift ohne ihre Steuer nachgebucht: Der Abgleich meldet es", async () => {
      const minus = buchung("minus", "2026-02-02", [soll(a.erloese[1900], 10_000), haben("9000", 10_000)]);
      await importieren(kr, mode, [vortrag, nachgebucht, zahlung("z", "2027-02-02", 11_900, "vortrag"), gutgeschrieben, ausgezahlt, minus]);
      expect((await jahr(2026)).abweichungen).toEqual(abweichung(-11_900, 0));
      expect(await jahr(2027)).toEqual(bezahlt);
    });

    it("Nachbuchung zurückgenommen, daneben ein vorgetragener Lieferant bezahlt: Er ist keine Gutschrift, die Rechnung zählt ganz", async () => {
      const lieferant = buchung("lieferant", "2026-01-01", [soll("9000", 5_950), haben(a.verbindlichkeiten, 5_950)]);
      const bezahlung = buchung("lieferant-zahlung", "2026-02-02", [soll(a.verbindlichkeiten, 5_950), haben(a.bank, 5_950)], "lieferant");
      await importieren(kr, mode, [vortrag, zahlung("zahlung", "2026-02-02", 11_900, "vortrag"), nachgebucht, zurueck, lieferant, bezahlung]);
      const { gewinn, abweichungen } = await jahr(2026);
      expect([gewinn, abweichungen]).toEqual([11_900, abweichung(5_950, 11_900)]);
    });

    it("Steuerfreie Rechnung nachgebucht: Sie zählt einmal, der Abgleich stimmt", async () => {
      await importieren(kr, mode, [
        buchung("frei", "2026-01-01", [soll(a.forderungen, 10_000), haben("9000", 10_000)]),
        zahlung("z", "2026-02-02", 10_000, "frei"),
        buchung("nach", "2026-02-02", [soll("9000", 10_000), haben(a.erloeseSonder.steuerfrei, 10_000)]),
      ]);
      const { gewinn, abweichungen } = await jahr(2026);
      expect([gewinn, abweichungen]).toEqual([10_000, []]);
    });

    it("Umbuchung neben einem alten Steuersaldo: Sie gehört zur bezahlten Rechnung", async () => {
      const rest = buchung("rest", "2026-01-01", [soll("9000", 500), haben(nichtFaellig, 500)]);
      const bezahlung = zahlung("zahlung", "2026-02-02", 11_900, "vortrag");
      await importieren(kr, mode, [vortrag, rest, bezahlung, erloes("erloes", "2026-02-02", 10_000), umbuchung("2026-02-28")]);
      expect(await jahr(2026)).toEqual(bezahlt);
    });

    it("Gutschrift und eine Rechnung mit zwei Steuersätzen, beide bezahlt und nachgebucht: Jede zählt einmal", async () => {
      await importieren(kr, mode, [
        gutgeschrieben,
        ausgezahlt,
        buchung("gemischt", "2026-01-01", [soll(a.forderungen, 22_600), haben("9000", 20_000), haben(nichtFaellig, 2_600)]),
        zahlung("zahlung", "2026-03-03", 22_600, "gemischt"),
        buchung("minus", "2026-02-02", [soll(a.erloese[1900], 10_000), haben("9000", 10_000), soll(a.ust[1900], 1_900), haben(nichtFaellig, 1_900)]),
        buchung("plus", "2026-03-03", [
          ...[soll("9000", 20_000), haben(a.erloese[1900], 10_000), haben(a.erloese[700], 10_000)],
          ...[soll(nichtFaellig, 2_600), haben(a.ust[1900], 1_900), haben(a.ust[700], 700)],
        ]),
      ]);
      const { gewinn, abweichungen } = await jahr(2026);
      expect([gewinn, abweichungen]).toEqual([10_700, []]);
    });

    it("Anderer Erlös gegen 9000 nach dem Jahr, in dem die Rechnung bezahlt und nachgebucht ist: keine Meldung", async () => {
      const bezahlung = zahlung("zahlung", "2026-02-02", 11_900, "vortrag");
      await importieren(kr, mode, [vortrag, bezahlung, erloes("erloes", "2026-02-02", 10_000), erloes("summe", "2027-06-30", 5_000)]);
      expect(await jahr(2026)).toEqual(bezahlt);
      expect(await jahr(2027)).toEqual({ gewinn: 5_000, einnahmen: { einnahmenSteuerpflichtig: 5_000 }, abweichungen: [], hinweise: [] });
    });

    it("Durchlaufender Posten im Vortrag: Er zählt nicht, und der Abgleich stimmt", async () => {
      const mitPorto = buchung("vortrag", "2026-01-01", [
        soll(a.forderungen, 16_900),
        haben("9000", 10_000),
        haben(nichtFaellig, 1_900),
        haben(a.verrechnung, 5_000),
      ]);
      await importieren(kr, mode, [mitPorto, zahlung("zahlung", "2026-02-02", 16_900, "vortrag")]);
      expect(await jahr(2026)).toEqual(bezahlt);
    });

    it("Die Übersicht nach Zahlung einer GmbH zählt sie auch und liefert den Hinweis zu dem, was nicht zählt", async () => {
      await importieren(kr, mode, [vortrag, zahlung("zahlung", "2026-02-02", 11_900, "vortrag")], "gmbh");
      expect(await jahr(2026)).toEqual(bezahlt);
      await importieren(kr, mode, [bruttovortrag, zahlung("zahlung", "2026-02-02", 11_900, "vortrag")], "gmbh");
      const euer = await reports.euerForYear(2026);
      expect([euer.gewinn, euer.importHinweise]).toEqual([0, [expect.stringContaining(forderung)]]);
    });

    /*
     * Die Buchung nennt weder Erlös bzw. Aufwand noch die Zeile der EÜR. Haben rät nicht: Die Zahlung zählt nicht, der Hinweis
     * sagt es, und die Gegenprobe zeigt den Betrag.
     */
    it.each([
      ["Forderung brutto an 9000", forderung, bruttovortrag.lines],
      ["Verbindlichkeit mit Vorsteuer", verbindlichkeit, [soll("9000", 10_000), soll(a.vorsteuer[1900], 1_900), haben(a.verbindlichkeiten, 11_900)]],
    ])("%s: Die Zahlung zählt nicht, Hinweis und Abgleich nennen sie", async (_, hinweis, lines) => {
      const [posten] = lines.filter((z) => z.account === a.forderungen || z.account === a.verbindlichkeiten);
      const { account, debit, credit } = posten!;
      const ausgleich = [
        { account, debit: credit, credit: debit },
        { account: a.bank, debit, credit },
      ];
      await importieren(kr, mode, [buchung("vortrag", "2026-01-01", lines), buchung("zahlung", "2026-02-02", ausgleich, "vortrag")]);
      expect(await jahr(2026)).toEqual({
        gewinn: 0,
        einnahmen: {},
        abweichungen: abweichung(debit - credit, 0),
        hinweise: [expect.stringContaining(`EÜR 2026 – ${hinweis}`)],
      });
      expect(await notizen()).toEqual([[hinweis === forderung ? "einnahmenSteuerpflichtig" : "vorsteuer", expect.stringContaining(hinweis)]]);
    });
  });
});
