import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Körperschaft- und Gewerbesteuer einer GmbH aus den Buchungen: Angaben je Jahr, Fortschreibung aus dem Vorjahr,
 * Rückstellungen buchen, danach ist nichts mehr offen und die E-Bilanz kennt jedes Konto. Nach dem Jahresabschluss
 * sperren die Angaben erst mit einer gebuchten Steuerrückstellung (#2119).
 */
describe.skipIf(!testDatabaseUrl)("Körperschaft- und Gewerbesteuer (Postgres)", () => {
  let sql: postgres.Sql;
  let kst: typeof import("./koerperschaft.ts");
  let ebilanz: typeof import("../jahreserklaerung/ebilanz.ts");
  let ledger: typeof import("../buchhaltung/ledger.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let buchhaltung: typeof import("../buchhaltung/index.ts");
  const actor = "test-user";
  const today = "2027-02-10";

  beforeAll(async () => {
    sql = await setupTestDb();
    kst = await import("./koerperschaft.ts");
    ebilanz = await import("../jahreserklaerung/ebilanz.ts");
    ledger = await import("../buchhaltung/ledger.ts");
    stammdaten = await import("../stammdaten/index.ts");
    buchhaltung = await import("../buchhaltung/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function setup(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(
      sql,
    )`truncate journal_lines, journal_entries, document_amounts, documents, asset_depreciations, assets, corporate_tax_inputs, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform)
      values (1, 'Nordlicht GmbH', 'Hafenallee 3', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY',
              ${kontenrahmen}, ${versteuerung}, 'gmbh')`;
  }

  async function book(date: string, lines: [string, number, number][], sourceType: "document" | "eroeffnung" = "document") {
    const { withActor } = await import("../../db/actor.ts");
    return withActor(actor, async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date,
        description: "Test",
        sourceType,
        sourceId: globalThis.crypto.randomUUID(),
        lines: lines.map(([account, debit, credit]) => ({ account, debit, credit, taxCode: null })),
      }),
    );
  }

  /** Gegenbuchung zu `reversesId` mit Datum `date`, wie sie ledger.post für einen Storno bekommt */
  async function storno(date: string, reversesId: string, lines: [string, number, number][]) {
    const { withActor } = await import("../../db/actor.ts");
    return withActor(actor, async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date,
        description: "Storno: Test",
        sourceType: "document",
        sourceId: globalThis.crypto.randomUUID(),
        reversesId,
        lines: lines.map(([account, debit, credit]) => ({ account, debit, credit, taxCode: null })),
      }),
    );
  }

  describe.each([
    [
      "SKR03",
      {
        bank: "1200",
        erloes: "8400",
        ust: "1776",
        bewirtung: "4650",
        kst: "2200",
        gewst: "4320",
        rKst: "0963",
        rGewst: "0956",
        soli: "2208",
        kstVorjahre: "2203",
        gewstVorjahre: "2281",
      },
    ],
    [
      "SKR04",
      {
        bank: "1800",
        erloes: "4400",
        ust: "3806",
        bewirtung: "6640",
        kst: "7600",
        gewst: "7610",
        rKst: "3040",
        rGewst: "3035",
        soli: "7608",
        kstVorjahre: "7603",
        gewstVorjahre: "7641",
      },
    ],
  ] as const)("%s", (kontenrahmen, k) => {
    it.each(["ist", "soll"] as const)(
      "%s: Steuern berechnen, Rückstellungen buchen, Folgejahr übernimmt die Angaben",
      async (versteuerung) => {
        await setup(kontenrahmen, versteuerung);
        // Erlöse 60.000 €, Bewirtung 1.000 €, KSt-Vorauszahlung 1.000 €
        await book("2026-03-01", [
          [k.bank, 7_140_000, 0],
          [k.erloes, 0, 6_000_000],
          [k.ust, 0, 1_140_000],
        ]);
        await book("2026-05-01", [
          [k.bewirtung, 100_000, 0],
          [k.bank, 0, 100_000],
        ]);
        await book("2026-06-10", [
          [k.kst, 100_000, 0],
          [k.bank, 0, 100_000],
        ]);

        // Ohne Angaben für 2025 gibt es keinen Vorschlag und nichts anzuheben (#1310)
        expect(await kst.kapgSteuernJahr(2026)).toMatchObject({ angaben: null, steuern: null, angehobenVon: null });
        await expect(kst.bookSteuerrueckstellungen(actor, 2026, today)).rejects.toThrow("Hebesatz");
        await expect(kst.saveKapgAngaben(actor, 2026, { hebesatz: 150, verlustvortragKst: 0, verlustvortragGewst: 0 })).rejects.toThrow("mindestens 200");
        await kst.saveKapgAngaben(actor, 2026, { hebesatz: 400, verlustvortragKst: 1_000_000, verlustvortragGewst: 0 });

        const jahr = await kst.kapgSteuernJahr(2026);
        const s = jahr!.steuern!;
        // 60.000 − 1.000 − 1.000 = 58.000 Jahresüberschuss; + 1.000 KSt + 300 Bewirtung = 59.300; − 10.000 Vortrag
        expect(s.jahresergebnis).toBe(5_800_000);
        expect(s.einkommen).toBe(5_930_000);
        expect(s.zvE).toBe(4_930_000);
        expect(s.kst).toBe(739_500);
        expect(s.soli).toBe(40_672);
        expect(s.gewerbeertrag).toBe(5_930_000);
        // 59.300 € × 3,5 % = 2.075,50 €, abgerundet 2.075 € × 400 %
        expect(s.gewst).toBe(830_000);
        expect(s.rueckstellung).toEqual({ kst: 739_500 + 40_672 - 100_000, gewst: 830_000 });

        await kst.bookSteuerrueckstellungen(actor, 2026, today);
        const lines = await sql`select l.account, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
          where e.description = 'Steuerrückstellungen 2026' order by l.account`;
        expect(lines.map((l) => [l.account, Number(l.debit), Number(l.credit)]).sort()).toEqual(
          [
            [k.kst, 639_500, 0],
            [k.soli, 40_672, 0],
            [k.rKst, 0, 680_172],
            [k.gewst, 830_000, 0],
            [k.rGewst, 0, 830_000],
          ].sort(),
        );
        const danach = (await kst.kapgSteuernJahr(2026))!.steuern!;
        expect(danach.rueckstellung).toEqual({ kst: 0, gewst: 0 });
        expect(danach.kst).toBe(s.kst);
        await expect(kst.bookSteuerrueckstellungen(actor, 2026, today)).rejects.toThrow("keine Steuerrückstellung");

        // Die E-Bilanz kennt Steuerkonten und Rückstellungen
        const { issues, daten } = await ebilanz.ebilanzDaten(2026, await stammdaten.loadCompany());
        expect(issues).toEqual([]);
        expect(daten.werte).toMatchObject({ "bs.eqLiab.accruals.tax.kst": 680_172, "bs.eqLiab.accruals.tax.gewst": 830_000 });

        // 2027 ohne eigene Angaben: Hebesatz und Vorträge aus 2026 (Vortrag verbraucht)
        const folgejahr = await kst.kapgSteuernJahr(2027);
        expect(folgejahr).toMatchObject({
          gespeichert: false,
          angaben: { hebesatz: 400, verlustvortragKst: 0, verlustvortragGewst: 0 },
          angehobenVon: null,
        });
      },
      30_000,
    );

    // GmbH mit SKR03, UG mit SKR04; der Weg durch den Code ist für beide Rechtsformen derselbe
    const rechtsform = kontenrahmen === "SKR03" ? "gmbh" : "ug";
    it(`${rechtsform}: Angaben nach dem Abschluss speicherbar, bis eine Steuerrückstellung gebucht ist (#2119)`, async () => {
      await setup(kontenrahmen, "soll");
      await sql`update company set rechtsform = ${rechtsform}`;
      const angaben = { hebesatz: 400, verlustvortragKst: 0, verlustvortragGewst: 0 };
      const sperre = (year: number) => `${year} ist abgeschlossen und eine Steuerrückstellung für das Jahr gebucht; die Angaben lassen sich nicht mehr ändern.`;

      // 2024, Verlustjahr ohne Rückstellung. Keine Rückstellung des Jahres sind: der Bestand aus dem Vorjahr in der
      // Eröffnung, seine Zahlung, die Gegenbuchung einer stornierten Zahlung (steht im Haben) und eine Rückstellung, die
      // im selben Jahr storniert ist
      await book(
        "2024-01-01",
        [
          [k.bank, 120_000, 0],
          [k.rKst, 0, 120_000],
        ],
        "eroeffnung",
      );
      await book("2024-05-10", [
        [k.rKst, 120_000, 0],
        [k.bank, 0, 120_000],
      ]);
      const zahlung = await book("2024-06-10", [
        [k.rKst, 20_000, 0],
        [k.bank, 0, 20_000],
      ]);
      await storno("2024-06-12", zahlung, [
        [k.rKst, 0, 20_000],
        [k.bank, 20_000, 0],
      ]);
      await book("2024-07-01", [
        [k.bewirtung, 50_000, 0],
        [k.bank, 0, 50_000],
      ]);
      const storniert = await buchhaltung.createManualEntry(
        actor,
        {
          date: "2024-12-31",
          description: "Rückstellung Gewerbesteuer",
          lines: [
            { account: k.gewst, debit: 30_000, credit: 0 },
            { account: k.rGewst, debit: 0, credit: 30_000 },
          ],
        },
        today,
      );
      await buchhaltung.reverseManualEntry(actor, storniert, undefined, today);
      await (await import("../jahresabschluss/index.ts")).closeYear(actor, 2024, today);
      expect(await kst.kapgSteuernJahr(2024)).toMatchObject({ gespeichert: false, sperre: null });
      await kst.saveKapgAngaben(actor, 2024, angaben);
      await kst.saveKapgAngaben(actor, 2024, { ...angaben, verlustvortragKst: 500_000 });
      expect(await kst.kapgSteuernJahr(2024)).toMatchObject({ gespeichert: true, angaben: { verlustvortragKst: 500_000 }, sperre: null });

      // 2025, Rückstellung von Hand gebucht, die Angaben fehlen: Speichern geht einmal, damit die Erklärung sie hat
      await book("2025-12-31", [
        [k.gewst, 40_000, 0],
        [k.rGewst, 0, 40_000],
      ]);
      await (await import("../jahresabschluss/index.ts")).closeYear(actor, 2025, today);
      expect(await kst.kapgSteuernJahr(2025)).toMatchObject({ gespeichert: false, sperre: null });
      await kst.saveKapgAngaben(actor, 2025, angaben);
      expect(await kst.kapgSteuernJahr(2025)).toMatchObject({ gespeichert: true, sperre: sperre(2025) });
      await expect(kst.saveKapgAngaben(actor, 2025, { ...angaben, hebesatz: 410 })).rejects.toThrow(sperre(2025));

      // 2026, Rückstellung über Haben: Vor dem Abschluss bleiben die Angaben änderbar, danach nicht mehr
      await book("2026-03-01", [
        [k.bank, 2_000_000, 0],
        [k.erloes, 0, 2_000_000],
      ]);
      await kst.saveKapgAngaben(actor, 2026, angaben);
      const rueckstellung = await kst.bookSteuerrueckstellungen(actor, 2026, today);
      expect((await kst.kapgSteuernJahr(2026))!.sperre).toBeNull();
      await kst.saveKapgAngaben(actor, 2026, angaben);
      await (await import("../jahresabschluss/index.ts")).closeYear(actor, 2026, today);
      expect((await kst.kapgSteuernJahr(2026))!.sperre).toBe(sperre(2026));
      const abgelehnt = kst.saveKapgAngaben(actor, 2026, { ...angaben, hebesatz: 410 });
      await expect(abgelehnt).rejects.toThrow(sperre(2026));
      await expect(abgelehnt).rejects.toBeInstanceOf(kst.KoerperschaftError);
      expect((await kst.kapgSteuernJahr(2026))!.angaben).toMatchObject({ hebesatz: 400 });
      // Ein Storno im Folgejahr ändert die Bilanz 2026 nicht: Die Rückstellung zählt dort weiter
      await storno("2027-01-15", rueckstellung, [
        [k.rGewst, 10_000, 0],
        [k.gewst, 0, 10_000],
      ]);
      expect((await kst.kapgSteuernJahr(2026))!.sperre).toBe(sperre(2026));
    }, 30_000);

    it(`${rechtsform}: eine Rückstellung für Vorjahre sperrt die Angaben des Jahres nicht (#2119)`, async () => {
      await setup(kontenrahmen, "soll");
      await sql`update company set rechtsform = ${rechtsform}`;
      const angaben = { hebesatz: 400, verlustvortragKst: 0, verlustvortragGewst: 0 };
      // 2025, Verlustjahr: Nach einer Betriebsprüfung stehen Nachzahlungen für 2022 an. Die Rückstellung dafür geht auf
      // die Konten für Vorjahre (DATEV SKR03 2203 und 2281, SKR04 7603 und 7641), nicht aus den Angaben von 2025
      await book("2025-07-01", [
        [k.bewirtung, 50_000, 0],
        [k.bank, 0, 50_000],
      ]);
      await buchhaltung.createManualEntry(
        actor,
        {
          date: "2025-12-31",
          description: "Rückstellung Betriebsprüfung 2022",
          lines: [
            { account: k.kstVorjahre, debit: 30_000, credit: 0 },
            { account: k.gewstVorjahre, debit: 20_000, credit: 0 },
            { account: k.rKst, debit: 0, credit: 30_000 },
            { account: k.rGewst, debit: 0, credit: 20_000 },
          ],
        },
        today,
      );
      await kst.saveKapgAngaben(actor, 2025, angaben);
      await (await import("../jahresabschluss/index.ts")).closeYear(actor, 2025, today);
      expect(await kst.kapgSteuernJahr(2025)).toMatchObject({ gespeichert: true, sperre: null });
      await kst.saveKapgAngaben(actor, 2025, { ...angaben, verlustvortragKst: 500_000 });
      expect((await kst.kapgSteuernJahr(2025))!.angaben).toMatchObject({ verlustvortragKst: 500_000 });
    }, 30_000);

    it(`${rechtsform}: Rückstellung des Jahres und für Vorjahre in einer Buchung sperrt die Angaben des Jahres (#2119)`, async () => {
      await setup(kontenrahmen, "soll");
      await sql`update company set rechtsform = ${rechtsform}`;
      const angaben = { hebesatz: 400, verlustvortragKst: 0, verlustvortragGewst: 0 };
      await book("2025-03-01", [
        [k.bank, 2_000_000, 0],
        [k.erloes, 0, 2_000_000],
      ]);
      // Eine Abschlussbuchung von Hand: Körperschaftsteuer 2025 und eine Nachzahlung für 2022 an die Rückstellung
      await buchhaltung.createManualEntry(
        actor,
        {
          date: "2025-12-31",
          description: "Steuerrückstellungen 31.12.2025",
          lines: [
            { account: k.kst, debit: 300_000, credit: 0 },
            { account: k.kstVorjahre, debit: 10_000, credit: 0 },
            { account: k.rKst, debit: 0, credit: 310_000 },
          ],
        },
        today,
      );
      await kst.saveKapgAngaben(actor, 2025, angaben);
      await (await import("../jahresabschluss/index.ts")).closeYear(actor, 2025, today);
      expect((await kst.kapgSteuernJahr(2025))!.sperre).toBe(
        "2025 ist abgeschlossen und eine Steuerrückstellung für das Jahr gebucht; die Angaben lassen sich nicht mehr ändern.",
      );
    }, 30_000);

    it(`${rechtsform}: Rückstellungen der Nachbarjahre und eine Umbuchung für Vorjahre sperren das Verlustjahr nicht (#2119)`, async () => {
      await setup(kontenrahmen, "soll");
      await sql`update company set rechtsform = ${rechtsform}`;
      const angaben = { hebesatz: 400, verlustvortragKst: 0, verlustvortragGewst: 0 };
      const rueckstellung = (date: string, aufwand: string, konto: string) =>
        buchhaltung.createManualEntry(
          actor,
          {
            date,
            description: `Steuerrückstellung ${date.slice(0, 4)}`,
            lines: [
              { account: aufwand, debit: 40_000, credit: 0 },
              { account: konto, debit: 0, credit: 40_000 },
            ],
          },
          today,
        );
      // 2024 mit Rückstellung zum 31.12., 2025 Verlustjahr, 2026 wieder mit Rückstellung
      await rueckstellung("2024-12-31", k.kst, k.rKst);
      await (await import("../jahresabschluss/index.ts")).closeYear(actor, 2024, today);
      await book("2025-07-01", [
        [k.bewirtung, 50_000, 0],
        [k.bank, 0, 50_000],
      ]);
      // Nachzahlung für 2022 nach einer Betriebsprüfung, zum Teil schon als Vorauszahlung des Jahres gezahlt: umgebucht vom
      // laufenden Konto (im Haben) auf das Konto für Vorjahre, der Rest an die Rückstellung
      await buchhaltung.createManualEntry(
        actor,
        {
          date: "2025-12-31",
          description: "Rückstellung Betriebsprüfung 2022",
          lines: [
            { account: k.kstVorjahre, debit: 30_000, credit: 0 },
            { account: k.kst, debit: 0, credit: 10_000 },
            { account: k.rKst, debit: 0, credit: 20_000 },
          ],
        },
        today,
      );
      await kst.saveKapgAngaben(actor, 2025, angaben);
      await (await import("../jahresabschluss/index.ts")).closeYear(actor, 2025, today);
      await rueckstellung("2026-12-31", k.gewst, k.rGewst);
      expect(await kst.kapgSteuernJahr(2025)).toMatchObject({ gespeichert: true, sperre: null });
      await kst.saveKapgAngaben(actor, 2025, { ...angaben, verlustvortragKst: 500_000 });
      expect((await kst.kapgSteuernJahr(2025))!.angaben).toMatchObject({ verlustvortragKst: 500_000 });
    }, 30_000);
  });

  it("Mindesthebesatz je Erhebungszeitraum: 200 % bis 2026, 280 % ab 2027, auch im Vorschlag aus dem Vorjahr", async () => {
    await setup("SKR04", "soll");
    const ohneVortrag = { verlustvortragKst: 0, verlustvortragGewst: 0 };

    await expect(kst.saveKapgAngaben(actor, 2026, { hebesatz: 199, ...ohneVortrag })).rejects.toThrow("Der Hebesatz beträgt 2026 mindestens 200 %.");
    await kst.saveKapgAngaben(actor, 2026, { hebesatz: 200, ...ohneVortrag });
    expect(await kst.kapgSteuernJahr(2026)).toMatchObject({ gespeichert: true, angaben: { hebesatz: 200 } });

    // Eine Gemeinde mit 250 %: Hat sie für 2027 keinen höheren bestimmt, gilt der Mindesthebesatz (§ 16 Abs. 4 Satz 2 GewStG)
    await kst.saveKapgAngaben(actor, 2026, { hebesatz: 250, ...ohneVortrag });
    // Der Vorschlag nennt den Hebesatz des Vorjahres, damit der Hinweis die Anhebung zeigen kann (#1310)
    expect(await kst.kapgSteuernJahr(2027)).toMatchObject({ gespeichert: false, angaben: { hebesatz: 280 }, angehobenVon: 250 });
    await kst.saveKapgAngaben(actor, 2026, { hebesatz: 280, ...ohneVortrag });
    expect(await kst.kapgSteuernJahr(2027)).toMatchObject({ gespeichert: false, angaben: { hebesatz: 280 }, angehobenVon: null });

    const zuNiedrig = kst.saveKapgAngaben(actor, 2027, { hebesatz: 279, ...ohneVortrag });
    await expect(zuNiedrig).rejects.toThrow("Der Hebesatz beträgt 2027 mindestens 280 %.");
    await expect(zuNiedrig).rejects.toBeInstanceOf(kst.KoerperschaftError);
    await kst.saveKapgAngaben(actor, 2027, { hebesatz: 280, ...ohneVortrag });
    expect(await kst.kapgSteuernJahr(2027)).toMatchObject({ gespeichert: true, angaben: { hebesatz: 280 }, angehobenVon: null });
  });

  it("gleichzeitiges Speichern von Steuerangaben und Angaben zur Erklärung verliert keine", async () => {
    await setup("SKR04", "ist");
    const anteilseigner = { name: "Erika", strasse: "Weg 1", plzOrt: "93047 Regensburg", idnr: "86095742719", beteiligung: 2_500_000, anteil: 10_000 };
    for (const year of [2020, 2021, 2022, 2023, 2024]) {
      await Promise.all([
        kst.saveKapgAngaben(actor, year, { hebesatz: 400, verlustvortragKst: 0, verlustvortragGewst: 0 }),
        kst.saveKapgErklaerungAngaben(actor, year, { anteilseigner: [anteilseigner] }),
      ]);
      const [row] = await sql`select data from corporate_tax_inputs where year = ${year}`;
      expect(row!.data, String(year)).toMatchObject({ hebesatz: 400, erklaerung: { anteilseigner: [expect.objectContaining({ name: "Erika" })] } });
    }
  });

  it.each([
    ["SKR03", "4571", "4580", "1200"],
    ["SKR04", "6561", "6570", "1800"],
  ] as const)(
    "%s: ein eigenes Konto zählt in der Hinzurechnung nach seiner Nummer, sonst nach der Elternkategorie (#1348)",
    async (kontenrahmen, unterkonto, ohneGruppe, bank) => {
      // Bestand von vor #1348: das Unterkonto von „Mietleasing Kfz“ unter „Kfz: Laden, Tanken, Wartung“, wie es die Steuerberatung
      // im DATEV-Export liest; die Nummer ohne Gruppe unter „Kfz: Leasing“ zählt wie bisher über die Kategorie
      await setup(kontenrahmen, "soll");
      await leeren(sql)`truncate own_accounts cascade`;
      await sql`insert into own_accounts (kontenrahmen, account, name, parent_category, created_by)
      values (${kontenrahmen}, ${unterkonto}, 'Leasing Transporter', 'kfzBetrieb', ${actor}), (${kontenrahmen}, ${ohneGruppe}, 'Leasing Pkw', 'kfzLeasing', ${actor})`;
      await kst.saveKapgAngaben(actor, 2026, { hebesatz: 400, verlustvortragKst: 0, verlustvortragGewst: 0 });
      await book("2026-03-31", [
        [unterkonto, 960_000, 0],
        [ohneGruppe, 40_000, 0],
        [bank, 0, 1_000_000],
      ]);

      const jahr = await kst.kapgSteuernJahr(2026);
      expect(jahr!.steuern!.gewstHinzurechnungen).toEqual([expect.objectContaining({ art: "beweglich", brutto: 1_000_000, betrag: 200_000 })]);
      expect(jahr!.steuern!.jahresergebnis).toBe(-1_000_000);
      await leeren(sql)`truncate own_accounts cascade`;
    },
  );

  it("Einzelunternehmen haben keine Körperschaftsteuer", async () => {
    await setup("SKR04", "ist");
    await sql`update company set rechtsform = 'einzelunternehmen'`;
    expect(await kst.kapgSteuernJahr(2026)).toBeNull();
    await expect(kst.bookSteuerrueckstellungen(actor, 2026, today)).rejects.toThrow("nur für GmbH und UG");
  });
});
