import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/** Fehlende AfA beim Abschließen in derselben Transaktion mitbuchen (#3545) */
describe.skipIf(!testDatabaseUrl)("Jahresabschluss mit fehlender AfA (Postgres, #3545)", () => {
  let sql: postgres.Sql;
  let abschluss: typeof import("../jahresabschluss/index.ts");
  let buchhaltung: typeof import("../buchhaltung/index.ts");
  let koerperschaft: typeof import("./index.ts");
  const actor = "test-user";
  const today = "2027-02-10";

  const KONTEN = {
    SKR03: { bank: "1200", gesellschafter: "0730", erloes: "8400", aufwand: "4900", anlage: "0490", afa: "4830", gewst: "4320", steuerrueckstellungen: "0955" },
    SKR04: { bank: "1800", gesellschafter: "3510", erloes: "4400", aufwand: "6300", anlage: "0690", afa: "6220", gewst: "7610", steuerrueckstellungen: "3020" },
  } as const;
  type Kontenrahmen = keyof typeof KONTEN;
  type Zeile = [string, number, number];

  beforeAll(async () => {
    sql = await setupTestDb();
    abschluss = await import("../jahresabschluss/index.ts");
    buchhaltung = await import("../buchhaltung/index.ts");
    koerperschaft = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function book(date: string, lines: Zeile[]) {
    const { withActor } = await import("../../db/actor.ts");
    return withActor(actor, async (tx) =>
      buchhaltung.post(tx, await buchhaltung.openBooks(tx), {
        date,
        description: "Test",
        sourceType: "document",
        sourceId: crypto.randomUUID(),
        lines: lines.map(([account, debit, credit]) => ({ account, debit, credit, taxCode: null })),
      }),
    );
  }

  /** Eine Anlage über 5 Jahre linear, im Januar angeschafft und vom Gesellschafter bzw. der Bank bezahlt */
  async function anlage(name: string, cost: number, kr: Kontenrahmen, gegenkonto: string, jahr = 2026) {
    await sql`insert into assets (name, kind, account, method, acquisition_date, cost, useful_life_months)
      values (${name}, 'sonstiges', ${KONTEN[kr].anlage}, 'linear', ${`${jahr}-01-10`}, ${cost}, 60)`;
    await book(`${jahr}-01-10`, [
      [KONTEN[kr].anlage, cost, 0],
      [gegenkonto, 0, cost],
    ]);
  }

  async function leer(rechtsform: "einzelunternehmen" | "gmbh", kr: Kontenrahmen) {
    await leeren(sql)`truncate accounting_transitions, corporate_tax_inputs, year_closings, leased_vehicle_years, leased_vehicles, document_amounts, documents,
      asset_depreciations, assets, journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, bundesland, kontenrahmen, versteuerung, rechtsform) values (1, 'Nordlicht', 'HB', ${kr}, 'soll', ${rechtsform})`;
  }

  /** GmbH mit zwei Anlagen ohne AfA 2026: 200.000 und 40.000 Cent; ohne Erlöse ein Verlustjahr ohne Steuer */
  async function gmbh(kr: Kontenrahmen, { erloese = 0 } = {}) {
    await leer("gmbh", kr);
    const k = KONTEN[kr];
    await anlage("Regalanlage", 1_000_000, kr, k.gesellschafter);
    await anlage("Werkbank", 200_000, kr, k.gesellschafter);
    await book("2026-03-01", [
      [k.aufwand, 100_000, 0],
      [k.gesellschafter, 0, 100_000],
    ]);
    if (erloese > 0) {
      await book("2026-04-01", [
        [k.bank, erloese, 0],
        [k.erloes, 0, erloese],
      ]);
    }
    await koerperschaft.saveKapgAngaben(actor, 2026, { hebesatz: 460, verlustvortragKst: 0, verlustvortragGewst: 0 });
  }

  /** Bilanzierendes Einzelunternehmen mit einer Anlage ohne AfA 2026: 200.000 Cent */
  async function einzel(kr: Kontenrahmen) {
    await leer("einzelunternehmen", kr);
    const { bilanzEntwurf, bilanzFestschreiben } = await import("../gewinnermittlung/index.ts");
    const entwurf = await bilanzEntwurf({ year: 2026, kind: "direkt" }, today);
    const balances = [{ account: KONTEN[kr].bank, saldo: 2_000_000 }];
    await bilanzFestschreiben(actor, { year: 2026, kind: "direkt", stand: entwurf.stand, balances, corrections: [], bestaetigt: true }, today);
    await anlage("Regalanlage", 1_000_000, kr, KONTEN[kr].bank);
  }

  /** Der Abschluss mit der fehlenden AfA, wie die Seite ihn lädt (getJahresabschluss) */
  const stand = async (heute = today) => {
    const result = await abschluss.jahresabschluss(2026, heute);
    if (!result.bilanzierend) throw new Error("Bilanz erwartet");
    return { ...result, afaBuchen: await koerperschaft.abschlussAfa(2026, heute, result.issues) };
  };
  const gebucht = async () => {
    const [n] = await sql<{ afa: number; closings: number; vehicles: number }[]>`select (select count(*)::int from asset_depreciations) as afa,
      (select count(*)::int from year_closings) as closings, (select count(*)::int from leased_vehicle_years) as vehicles`;
    return n;
  };
  const bestaetigt = { anlagen: 2, summe: 240_000, restbuchwert: 0, fahrzeuge: 0 };

  describe.each(["SKR03", "SKR04"] as const)("%s", (kr) => {
    it("nennt Zahl und Summe und bucht die bestätigte AfA mit dem Abschluss", async () => {
      await gmbh(kr);
      const vorher = await stand();
      expect(vorher.afaBuchen).toMatchObject({ anlagen: 2, summe: 240_000, fahrzeuge: [], buchbar: true, steuern: null, mitAbschluss: true });
      expect(vorher.issues).toEqual([{ tone: "fehler", text: "AfA 2026 fehlt für 2 Anlagen.", afa: true }]);

      // Ohne Bestätigung sperrt sie weiter
      await expect(abschluss.closeYear(actor, 2026, today)).rejects.toThrow("AfA 2026 fehlt für 2 Anlagen");
      expect(await gebucht()).toEqual({ afa: 0, closings: 0, vehicles: 0 });

      // 3 Buchungen der Vorbereitung und 2 AfA-Buchungen stehen unter dem Prüfwert
      expect(await koerperschaft.closeYearMitAfa(actor, 2026, today, bestaetigt)).toMatchObject({ entries: 5, intact: true });
      expect(await gebucht()).toEqual({ afa: 2, closings: 1, vehicles: 0 });
      const nachher = await stand();
      expect(nachher.report.jahresergebnis).toBe(-340_000);
      expect(nachher.afaBuchen).toBeNull();
      expect(await sql`select distinct account, sum(debit)::int as soll from journal_lines where account = ${KONTEN[kr].afa} group by account`).toEqual([
        { account: KONTEN[kr].afa, soll: 240_000 },
      ]);
    });

    it("bucht nichts, wenn danach noch etwas den Abschluss sperrt", async () => {
      await gmbh(kr);
      await sql`insert into documents (filename, sha256, mime_type, size, status, document_date)
        values ('beleg.pdf', ${"a".repeat(64)}, 'application/pdf', 1, 'neu', '2026-11-30')`;
      await expect(koerperschaft.closeYearMitAfa(actor, 2026, today, bestaetigt)).rejects.toThrow("Ein Beleg mit Datum in 2026 ist noch nicht gebucht");
      expect(await gebucht()).toEqual({ afa: 0, closings: 0, vehicles: 0 });
    });

    it("verlangt bei Steuern auf das Ergebnis erst die AfA, dann die Rückstellungen", async () => {
      await gmbh(kr, { erloese: 5_000_000 });
      expect((await stand()).afaBuchen).toMatchObject({ buchbar: true, steuern: "steuern", mitAbschluss: false });
      await expect(koerperschaft.closeYearMitAfa(actor, 2026, today, bestaetigt)).rejects.toThrow("Buche die AfA zuerst und danach die Steuerrückstellungen");
      expect(await gebucht()).toEqual({ afa: 0, closings: 0, vehicles: 0 });

      await buchhaltung.bookDepreciation(actor, 2026, today);
      await koerperschaft.bookSteuerrueckstellungen(actor, 2026, today);
      expect(await abschluss.closeYear(actor, 2026, today)).toMatchObject({ intact: true });
    });

    it("verlangt bei schon gebuchter Rückstellung deren Storno: Von selbst mindert Haben sie nach der AfA nicht", async () => {
      await gmbh(kr, { erloese: 5_000_000 });
      const zuHoch = await koerperschaft.bookSteuerrueckstellungen(actor, 2026, today);
      expect((await stand()).afaBuchen).toMatchObject({ buchbar: true, steuern: "rueckstellung", mitAbschluss: false });
      await expect(koerperschaft.closeYearMitAfa(actor, 2026, today, bestaetigt)).rejects.toThrow(
        "Storniere sie, buche die AfA und danach die Rückstellung neu",
      );
      expect(await gebucht()).toEqual({ afa: 0, closings: 0, vehicles: 0 });

      await buchhaltung.bookDepreciation(actor, 2026, today);
      expect((await koerperschaft.kapgSteuernJahr(2026))!.steuern!.rueckstellung.kst).toBeLessThan(0);
      await expect(koerperschaft.bookSteuerrueckstellungen(actor, 2026, today)).rejects.toThrow("Es ist keine Steuerrückstellung zu buchen");

      await buchhaltung.reverseManualEntry(actor, zuHoch, undefined, today);
      await koerperschaft.bookSteuerrueckstellungen(actor, 2026, today);
      expect((await koerperschaft.kapgSteuernJahr(2026))!.steuern!.rueckstellung).toMatchObject({ kst: 0, gewst: 0 });
      expect(await abschluss.closeYear(actor, 2026, today)).toMatchObject({ intact: true });
    });

    it("bucht im Verlustjahr mit Verlustrücktrag nicht mit, weil sich die Erstattung mit dem Verlust ändert", async () => {
      await gmbh(kr);
      await koerperschaft.saveKapgAngaben(actor, 2026, { hebesatz: 460, verlustvortragKst: 0, verlustvortragGewst: 0, verlustruecktrag: 100_000 });
      expect((await stand()).afaBuchen).toMatchObject({ buchbar: true, steuern: "ruecktrag", mitAbschluss: false });
      await expect(koerperschaft.closeYearMitAfa(actor, 2026, today, bestaetigt)).rejects.toThrow("prüfe danach den Verlustrücktrag");
      expect(await gebucht()).toEqual({ afa: 0, closings: 0, vehicles: 0 });
    });

    it("erkennt im Einzelunternehmen auch eine Rückstellung auf dem allgemeinen Konto Steuerrückstellungen", async () => {
      const k = KONTEN[kr];
      const umbuchung = (soll: string) =>
        buchhaltung.createManualEntry(
          actor,
          {
            kind: "umbuchung",
            date: "2026-12-31",
            description: "Rückstellung",
            lines: [
              { account: soll, debit: 50_000, credit: 0 },
              { account: k.steuerrueckstellungen, debit: 0, credit: 50_000 },
            ],
          },
          today,
        );
      await einzel(kr);
      // Andere Steuern auf demselben Konto, etwa Kfz-Steuer, hängen nicht am Ergebnis
      await umbuchung(k.aufwand);
      expect((await stand()).afaBuchen).toMatchObject({ steuern: null, mitAbschluss: true });
      await umbuchung(k.gewst);
      expect((await stand()).afaBuchen).toMatchObject({ steuern: "rueckstellung", mitAbschluss: false });
    });

    it("schließt die Privatnutzung eines geleasten Fahrzeugs im bilanzierenden Einzelunternehmen ein", async () => {
      await einzel(kr);
      await buchhaltung.createLeasedVehicle(actor, {
        name: "Leasingwagen",
        listPrice: 8_000_000,
        drive: "elektro",
        rate: 25,
        vat: true,
        leaseStart: "2026-03-01",
        openingDate: null,
        leaseEnd: null,
        note: "",
      });
      expect((await stand()).afaBuchen).toMatchObject({ anlagen: 1, summe: 200_000, fahrzeuge: ["Leasingwagen"], mitAbschluss: true });
      await expect(koerperschaft.closeYearMitAfa(actor, 2026, today, { anlagen: 1, summe: 200_000, restbuchwert: 0, fahrzeuge: 0 })).rejects.toThrow(
        "hat sich geändert",
      );
      expect(await koerperschaft.closeYearMitAfa(actor, 2026, today, { anlagen: 1, summe: 200_000, restbuchwert: 0, fahrzeuge: 1 })).toMatchObject({
        intact: true,
      });
      expect(await gebucht()).toEqual({ afa: 1, closings: 1, vehicles: 1 });
    });
  });

  it("bucht nichts, wenn die AfA nicht mehr der Bestätigung entspricht", async () => {
    await gmbh("SKR04");
    for (const abweichend of [{ summe: 239_999 }, { anlagen: 1 }]) {
      await expect(koerperschaft.closeYearMitAfa(actor, 2026, today, { ...bestaetigt, ...abweichend })).rejects.toThrow("hat sich geändert");
    }
    expect(await gebucht()).toEqual({ afa: 0, closings: 0, vehicles: 0 });
    await buchhaltung.bookDepreciation(actor, 2026, today);
    await expect(koerperschaft.closeYearMitAfa(actor, 2026, today, bestaetigt)).rejects.toThrow("hat sich geändert");
  });

  it("bietet das Mitbuchen ohne Hebesatz, im laufenden Jahr und bei offenen früheren Jahren nicht an", async () => {
    await gmbh("SKR04");
    await sql`delete from corporate_tax_inputs`;
    expect((await stand()).afaBuchen).toMatchObject({ buchbar: true, steuern: "angaben", mitAbschluss: false });

    await gmbh("SKR04");
    expect((await stand("2026-12-15")).afaBuchen).toMatchObject({ buchbar: true, mitAbschluss: false });

    await anlage("Altgerät", 100_000, "SKR04", KONTEN.SKR04.gesellschafter, 2025);
    expect((await stand()).afaBuchen).toMatchObject({ buchbar: false, mitAbschluss: false });
    await expect(koerperschaft.closeYearMitAfa(actor, 2026, today, { anlagen: 3, summe: 260_000, restbuchwert: 0, fahrzeuge: 0 })).rejects.toThrow(
      "Zuerst die AfA früherer Jahre buchen",
    );
  });

  it("nennt den Restbuchwert der Abgänge und bucht keinen, der erst nach der Bestätigung dazukam", async () => {
    await gmbh("SKR04");
    // Der Abgang zum Jahresende ändert Zahl und AfA nicht, bucht aber 800.000 Cent Restbuchwert als Aufwand
    await sql`update assets set disposal_date = '2026-12-31' where name = 'Regalanlage'`;
    expect((await stand()).afaBuchen).toMatchObject({ anlagen: 2, summe: 240_000, restbuchwert: 800_000, mitAbschluss: true });
    await expect(koerperschaft.closeYearMitAfa(actor, 2026, today, bestaetigt)).rejects.toThrow("hat sich geändert");
    expect(await gebucht()).toEqual({ afa: 0, closings: 0, vehicles: 0 });
    expect(await koerperschaft.closeYearMitAfa(actor, 2026, today, { ...bestaetigt, restbuchwert: 800_000 })).toMatchObject({ intact: true });
  });

  it("zählt Sonder-AfA in der bestätigten Summe mit", async () => {
    await einzel("SKR04");
    await sql`update assets set special_depreciation = '[{"year": 2026, "amount": 300000}]'::jsonb`;
    expect((await stand()).afaBuchen).toMatchObject({ anlagen: 1, summe: 500_000, mitAbschluss: true });
    expect(await koerperschaft.closeYearMitAfa(actor, 2026, today, { anlagen: 1, summe: 500_000, restbuchwert: 0, fahrzeuge: 0 })).toMatchObject({
      intact: true,
    });
  });

  it("bucht auch nicht mit, wenn nur Gewerbesteuer anfällt", async () => {
    await gmbh("SKR04", { erloese: 5_000_000 });
    await koerperschaft.saveKapgAngaben(actor, 2026, { hebesatz: 460, verlustvortragKst: 50_000_000, verlustvortragGewst: 0 });
    expect((await stand()).afaBuchen).toMatchObject({ steuern: "steuern", mitAbschluss: false });
    await koerperschaft.saveKapgAngaben(actor, 2026, { hebesatz: 460, verlustvortragKst: 50_000_000, verlustvortragGewst: 50_000_000 });
    expect((await stand()).afaBuchen).toMatchObject({ steuern: null, mitAbschluss: true });
  });

  it("prüft die Steuern unter der Sperre mit der gebuchten AfA", async () => {
    // 200.000 Cent Gewinn vor, Verlust nach der AfA: Die Seite bietet es vorsichtig nicht an, der Abschluss rechnet mit der AfA
    await gmbh("SKR04", { erloese: 300_000 });
    expect((await stand()).afaBuchen).toMatchObject({ steuern: "steuern", mitAbschluss: false });
    expect(await koerperschaft.closeYearMitAfa(actor, 2026, today, bestaetigt)).toMatchObject({ intact: true });
  });

  it("liest alles über die eigene Transaktion und wartet deshalb bei vollem Pool nicht auf sich selbst", async () => {
    await gmbh("SKR04");
    const { db } = await import("../../db/index.ts");
    let frei = () => {};
    const tor = new Promise<void>((resolve) => (frei = resolve));
    const belegt: Promise<void>[] = [];
    // Alle Verbindungen bis auf eine
    for (let i = 1; i < db.$client.options.max; i++) {
      await new Promise<void>((bereit, fehler) => {
        const verbindung = db.transaction(async () => {
          bereit();
          await tor;
        });
        verbindung.catch(fehler);
        belegt.push(verbindung);
      });
    }
    try {
      const wartet = new Promise((resolve) => setTimeout(() => resolve("wartet auf eine zweite Verbindung"), 8_000));
      expect(await Promise.race([koerperschaft.closeYearMitAfa(actor, 2026, today, bestaetigt), wartet])).toMatchObject({ intact: true });
    } finally {
      frei();
      await Promise.all(belegt);
    }
  }, 20_000);

  it("wartet auf eine gesperrte Anlage, ohne schon die Audit-Kette zu halten", async () => {
    await gmbh("SKR04");
    let abschliessen: Promise<unknown> = Promise.resolve();
    // Dieselbe Reihenfolge wie beim Buchen der AfA: erst die Anlagen, dann die Kette. Umgekehrt gäbe es einen Deadlock
    await sql.begin(async (tx) => {
      await tx`select id from assets for update`;
      abschliessen = koerperschaft.closeYearMitAfa(actor, 2026, today, bestaetigt).catch((e: unknown) => e);
      await expect
        .poll(async () => (await sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`).length, {
          timeout: 5_000,
        })
        .toBeGreaterThan(0);
      await tx`set local lock_timeout = '3s'`;
      await tx`select haben_lock_audit_chain()`;
    });
    expect(await abschliessen).toMatchObject({ intact: true });
  }, 20_000);
});
