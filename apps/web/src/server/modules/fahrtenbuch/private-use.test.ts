import { beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, changeMarchTrip, balances, book, kombiAsset, m, noCosts, privateUseTestbed, quarter, reset, today, vehicle } from "./test-private-use.ts";

/* Privatanteil nach dem Fahrtenbuch buchen, ausgleichen und stornieren (#1092) mit Postgres, alle Angaben erfunden */

describe.skipIf(!testDatabaseUrl)("Privatanteil laut Fahrtenbuch (Postgres)", () => {
  privateUseTestbed();

  let figures: typeof import("../umsatzsteuer/vat-figures.ts");
  let euer: typeof import("../auswertungen/euer-quelle.ts");
  let abgleich: typeof import("../auswertungen/abgleich.ts");
  let umsatz: typeof import("../auswertungen/gesamtumsatz.ts");
  let gbr: typeof import("../jahreserklaerung/gbr-zuordnung.ts");
  beforeAll(async () => {
    figures = await import("../umsatzsteuer/vat-figures.ts");
    euer = await import("../auswertungen/euer-quelle.ts");
    abgleich = await import("../auswertungen/abgleich.ts");
    umsatz = await import("../auswertungen/gesamtumsatz.ts");
    gbr = await import("../jahreserklaerung/gbr-zuordnung.ts");
  });

  const amount = (rows: { key: string; amount: number }[], key: string) => rows.find((r) => r.key === key)?.amount ?? 0;
  const kz81 = async (month: number) => {
    const { kz81, tax81 } = await figures.computeVatFigures({ year: 2026, month });
    return { kz81, tax81 };
  };

  // Entnahme (4.000 € + 1.000 € + 1.500 € AfA) × 20 % = 1.300 €; Umsatzsteuer auf (4.000 € + 1.800 €) × 20 % = 1.160 €
  for (const [versteuerung, kontenrahmen, accounts] of [
    ["ist", "SKR04", { "2100": 152_040, "3806": -22_040, "4645": -116_000, "4639": -14_000 }],
    ["soll", "SKR03", { "1800": 152_040, "1776": -22_040, "8921": -116_000, "8924": -14_000 }],
  ] as const) {
    it(`${kontenrahmen}, ${versteuerung}: bucht ein Quartal in Journal, Kz 81, EÜR und Gesamtumsatz, ohne Abweichung im Abgleich`, async () => {
      await reset(versteuerung, kontenrahmen);
      const asset = await m.books.createAsset(actor, kombiAsset);
      const { id } = await vehicle("Kombi", { assetId: asset.id });

      const preview = await m.log.previewPrivateUse(quarter(id), today);
      expect(preview).toMatchObject({
        date: "2026-03-31",
        km: { business: 8_000, total: 10_000 },
        depreciation: 150_000,
        acquisition: 180_000,
        posting: { withdrawal: 130_000, vatBase: 116_000, vat: 22_040 },
        reported: false,
      });
      expect(await kz81(3)).toEqual({ kz81: 0, tax81: 0 });

      await book(quarter(id));
      expect(await balances()).toEqual(accounts);
      expect(await kz81(3)).toEqual({ kz81: 116_000, tax81: 22_040 });
      expect(await kz81(41)).toEqual({ kz81: 116_000, tax81: 22_040 });
      expect(await kz81(2)).toEqual({ kz81: 0, tax81: 0 });

      const report = await euer.euerAusDemJournal(2026, m.db.db);
      expect(amount(report.einnahmen, "privateKfz")).toBe(130_000);
      expect(amount(report.einnahmen, "ustEntnahmen")).toBe(22_040);
      expect(await umsatz.gesamtumsatzForYear(2026)).toMatchObject({ included: 116_000, items: [{ net: 116_000 }] });

      await m.books.bookDepreciation(actor, 2026, "2026-12-31");
      expect(abgleich.abweichungen((await abgleich.euerAbgleich(2026)).zeilen)).toEqual([]);
      expect(abgleich.abweichungen((await abgleich.vatAbgleich({ year: 2026, month: 3 })).zeilen)).toEqual([]);
      expect(await m.sql`select tabelle, befund from haben_integrity_problems()`).toEqual([]);
    }, 60_000);
  }

  // Entnahme (1.000 € + 1.500 € ÷ 4) × 20 % = 275 €; Umsatzsteuer auf (1.000 € + 1.800 €) × 20 % = 560 €
  it.each([
    ["ist", "SKR04"],
    ["soll", "SKR03"],
  ] as const)(
    "Elektroauto zu einem Viertel (%s, %s): Bemessungsgrundlage über der Entnahme, ohne Abweichung im Abgleich",
    async (versteuerung, kontenrahmen) => {
      await reset(versteuerung, kontenrahmen);
      const asset = await m.books.createAsset(actor, kombiAsset);
      const { id } = await vehicle("Kombi", { assetId: asset.id });
      await book(quarter(id, { costs: { ...noCosts, runningWithVat: 100_000 }, costShare: 2_500 }));
      expect(await kz81(3)).toEqual({ kz81: 56_000, tax81: 10_640 });
      expect(abgleich.abweichungen((await abgleich.vatAbgleich({ year: 2026, month: 3 })).zeilen)).toEqual([]);
      // Das Jahr mit 4.000 von 14.000 km: (3.000 € + 1.500 €) × 2/7; Umsatzsteuer auf (3.000 € + 7.200 €) × 2/7
      await book(quarter(id, { month: 45, costs: { ...noCosts, runningWithVat: 300_000 }, costShare: 2_500 }));
      expect(await kz81(45)).toEqual({ kz81: 291_429, tax81: 55_372 });
      const report = await euer.euerAusDemJournal(2026, m.db.db);
      expect(amount(report.einnahmen, "privateKfz")).toBe(128_571);
      expect(amount(report.einnahmen, "ustEntnahmen")).toBe(55_372);
    },
  );

  describe("Zeiträume je Fahrzeug", () => {
    it("bucht jeden Zeitraum einmal, nach seinem Ende und nur mit Kilometern", async () => {
      await reset();
      const { id } = await vehicle();
      // Eine abgegebene Voranmeldung sperrt nicht, die Rückfrage weist darauf hin
      await m.sql`insert into vat_returns (year, month, status, source, sent_at, locked_at) values (2026, 3, 'sent', 'manuell', now(), now())`;
      expect((await m.log.previewPrivateUse(quarter(id), today)).reported).toBe(true);
      expect((await m.log.previewPrivateUse(quarter(id, { month: 42 }), today)).reported).toBe(false);
      await book(quarter(id));
      await expect(book(quarter(id))).rejects.toThrow("1. Quartal 2026 ist für dieses Fahrzeug schon gebucht");
      await expect(book(quarter(id, { month: 3 }))).rejects.toThrow("1. Quartal 2026 ist für dieses Fahrzeug schon gebucht");
      await expect(book(quarter(id, { month: 43 }))).rejects.toThrow("keine Kilometer");
      await expect(m.log.bookPrivateUse(actor, quarter(id, { month: 42 }), "2026-06-29")).rejects.toThrow("ab dem 30.06.2026");
      await m.log.bookPrivateUse(actor, quarter(id, { month: 42 }), "2026-06-30");
      expect(await m.sql`select count(*)::int as n from trip_log_postings`).toEqual([{ n: 2 }]);
    });

    it("bucht nur, was die Rückfrage gezeigt hat", async () => {
      await reset();
      const { id } = await vehicle();
      const { posting: shown } = await m.log.previewPrivateUse(quarter(id), today);
      // Ein zweiter Tab ändert inzwischen eine Fahrt
      await changeMarchTrip(id);
      await expect(book(quarter(id, { shown }))).rejects.toThrow("seit dem Berechnen geändert");
      expect(await balances()).toEqual({});
      const { posting: now } = await m.log.previewPrivateUse(quarter(id), today);
      expect(now.withdrawal).toBe(shown.withdrawal / 2);
      await book(quarter(id, { shown: now }));
    });

    it("gleichzeitig zweimal gebucht entsteht nur eine Buchung", async () => {
      await reset();
      const { id } = await vehicle();
      const results = await Promise.allSettled([book(quarter(id)), book(quarter(id))]);
      expect(results.map((r) => r.status).toSorted()).toEqual(["fulfilled", "rejected"]);
      expect(await m.sql`select count(*)::int as n from journal_entries where source_type = 'fahrtenbuch'`).toEqual([{ n: 1 }]);
    });

    it("storniert mit Gegenbuchung und lässt den Zeitraum danach neu buchen", async () => {
      await reset();
      const { id } = await vehicle();
      const first = await book(quarter(id));
      await m.log.reversePrivateUse(actor, first.id);
      expect(await balances()).toEqual({});
      expect(await kz81(3)).toEqual({ kz81: 0, tax81: 0 });
      await expect(m.log.reversePrivateUse(actor, first.id)).rejects.toThrow("bereits storniert");
      await book(quarter(id, { costs: { ...noCosts, runningWithVat: 100_000 } }));
      expect(await kz81(3)).toEqual({ kz81: 20_000, tax81: 3_800 });
      const list = await m.log.listPrivateUse(id, 2026);
      expect(list.map((p) => ({ month: p.month, vatBase: p.vatBase, reversed: p.reversedOn !== null }))).toEqual([
        { month: 41, vatBase: 20_000, reversed: false },
        { month: 41, vatBase: 80_000, reversed: true },
      ]);
      expect(await m.sql`select tabelle, befund from haben_integrity_problems()`).toEqual([]);
    });

    it("in der GbR je Fahrzeug und Gesellschafter, auch im selben Zeitraum", async () => {
      await reset("ist", "SKR04", "gbr");
      await m.stammdaten.saveGbrPartner(actor, { number: 1, name: "Testperson A" });
      await m.stammdaten.saveGbrPartner(actor, { number: 2, name: "Testperson B" });
      const kombi = await vehicle("Kombi");
      const van = await vehicle("Transporter");
      await expect(book(quarter(kombi.id))).rejects.toThrow("Gesellschafter");

      const a = await book(quarter(kombi.id, { gbrPartnerNumber: 1 }));
      await book(quarter(van.id, { gbrPartnerNumber: 2, costs: { ...noCosts, runningWithVat: 200_000 } }));
      await expect(book(quarter(van.id, { gbrPartnerNumber: 1 }))).rejects.toThrow("schon gebucht");

      expect(await m.sql`select gbr_partner_number as partner, source_id from journal_entries order by gbr_partner_number`).toEqual([
        { partner: 1, source_id: kombi.id },
        { partner: 2, source_id: van.id },
      ]);
      expect((await m.log.listPrivateUse(van.id, 2026)).map((p) => p.partner)).toEqual(["Testperson B"]);
      expect(await gbr.gbrOhneZuordnung(2026)).toEqual([]);
      expect(await kz81(3)).toEqual({ kz81: 120_000, tax81: 22_800 });

      // Der Jahresausgleich gilt nur für das eine Fahrzeug; der Storno behält den Gesellschafter
      const year = await m.log.previewPrivateUse(quarter(van.id, { month: 45, costs: { ...noCosts, runningWithVat: 200_000 } }), today);
      expect(year.booked).toEqual({ withdrawal: 40_000, vatBase: 40_000, vat: 7_600 });
      await m.log.reversePrivateUse(actor, a.id);
      expect(await m.sql`select gbr_partner_number as partner from journal_entries where reverses_id is not null`).toEqual([{ partner: 1 }]);
      expect(await kz81(3)).toEqual({ kz81: 40_000, tax81: 7_600 });
    });
  });

  describe("Jahresausgleich", () => {
    it("bucht im Dezember nur den Unterschied zu den gebuchten Zeiträumen", async () => {
      await reset();
      const { id } = await vehicle();
      const costs = { ...noCosts, runningWithVat: 300_000 };
      await book(quarter(id, { costs }));
      await book(quarter(id, { month: 42, costs }));
      // Gebucht 20 % und 50 % von je 3.000 € = 2.100 €; im Jahr 4.000 von 14.000 km privat, von 6.000 € also 1.714,29 €
      const yearInput = quarter(id, { month: 45, costs: { ...noCosts, runningWithVat: 600_000 } });
      const { use, booked, posting } = await m.log.previewPrivateUse(yearInput, today);
      expect({ use, booked, posting }).toEqual({
        use: { withdrawal: 171_429, vatBase: 171_429, vat: 32_572 },
        booked: { withdrawal: 210_000, vatBase: 210_000, vat: 39_900 },
        posting: { withdrawal: -38_571, vatBase: -38_571, vat: -7_328 },
      });

      const closing = await book(yearInput);
      expect(await kz81(12)).toEqual({ kz81: -38_571, tax81: -7_328 });
      const report = await euer.euerAusDemJournal(2026, m.db.db);
      expect(amount(report.einnahmen, "privateKfz")).toBe(171_429);
      expect(amount(report.einnahmen, "ustEntnahmen")).toBe(32_572);
      expect(abgleich.abweichungen((await abgleich.vatAbgleich({ year: 2026, month: 12 })).zeilen)).toEqual([]);

      await expect(book(quarter(id, { month: 41 }))).rejects.toThrow("Das Jahr 2026 ist für dieses Fahrzeug schon gebucht");
      const [second] = await m.log.listPrivateUse(id, 2026).then((rows) => rows.filter((r) => r.month === 42));
      await expect(m.log.reversePrivateUse(actor, second!.id)).rejects.toThrow("Storniere zuerst das Jahr 2026");
      await m.log.reversePrivateUse(actor, closing.id);
      await m.log.reversePrivateUse(actor, second!.id);
      expect(await kz81(45)).toEqual({ kz81: 60_000, tax81: 11_400 });
    });

    it("bucht das Jahr ohne Zeiträume ganz und lehnt ab, wenn nichts mehr offen ist", async () => {
      await reset();
      const { id } = await vehicle();
      const yearInput = quarter(id, { month: 45, costs: { ...noCosts, runningWithoutVat: 700_000 } });
      expect((await m.log.previewPrivateUse(yearInput, today)).booked).toBeNull();
      await book(yearInput);
      expect(await balances()).toEqual({ "2100": 200_000, "4639": -200_000 });

      const van = await vehicle("Transporter");
      await expect(book(quarter(van.id, { costs: noCosts }))).rejects.toThrow("keinen Privatanteil");
    });
  });

  describe("Voraussetzungen", () => {
    it("rechnet als Kleinunternehmer ohne Umsatzsteuer und nur mit Bruttokosten", async () => {
      await reset();
      await m.sql`update company set kleinunternehmer = true`;
      const asset = await m.books.createAsset(actor, kombiAsset);
      const { id } = await vehicle("Kombi", { assetId: asset.id });
      await expect(book(quarter(id))).rejects.toThrow("Als Kleinunternehmer ziehst du keine Vorsteuer");
      await book(quarter(id, { costs: { ...noCosts, runningWithoutVat: 500_000 } }));
      expect(await balances()).toEqual({ "2100": 130_000, "4639": -130_000 });
      expect(await kz81(3)).toEqual({ kz81: 0, tax81: 0 });
    });

    it("lehnt GmbH, privates Fahrzeug und eine Hälfte der Kosten vor 2019 ab", async () => {
      await reset();
      const asset = await m.books.createAsset(actor, { ...kombiAsset, acquisitionDate: "2018-05-01", openingDate: "2026-01-01", openingBookValue: 1_000_000 });
      const { id } = await vehicle("Kombi", { assetId: asset.id });
      await expect(book(quarter(id, { costShare: 5_000 }))).rejects.toThrow("2019 bis 2030");
      const { id: privat } = await m.log.createVehicle(actor, {
        name: "Privatwagen",
        licensePlate: "XX-HB 124",
        assignment: "privat",
        assetId: null,
        leasedVehicleId: null,
      });
      await expect(book(quarter(privat))).rejects.toThrow("nur beim betrieblichen Fahrzeug");
      await m.sql`update company set rechtsform = 'gmbh'`;
      await expect(book(quarter(id))).rejects.toThrow("Arbeitslohn");
    });

    it("verlangt eine Notiz zur Herkunft der Kosten", async () => {
      await reset();
      const { id } = await vehicle();
      await expect(book(quarter(id, { note: " " }))).rejects.toThrow("woher die Kosten stammen");
    });

    it("schützt gebuchte Zeilen vor Änderung und Löschen", async () => {
      await reset();
      const { id } = await vehicle();
      await book(quarter(id));
      await expect(m.sql`update trip_log_postings set note = 'anders'`).rejects.toThrow();
      await expect(m.sql`delete from trip_log_postings`).rejects.toThrow();
    });
  });
});
