import type postgres from "postgres";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";

describe.skipIf(!testDatabaseUrl)(
  "TDD: Gebuchte Privatnutzung auf der Seite einer Anlage nach dem Wechsel zur Kleinunternehmerregelung (#3167, Postgres)",
  () => {
    let assets: typeof import("./assets.ts");
    let auswertung: typeof import("./assets-auswertung.ts");
    let kleinunternehmerInYear: typeof import("./asset-kleinunternehmer.ts").kleinunternehmerInYear;
    let AssetForm: typeof import("../../../components/AssetForm.tsx").AssetForm;
    let sql: postgres.Sql;
    const actor = "test-user";

    beforeAll(async () => {
      sql = await setupTestDb();
      assets = await import("./assets.ts");
      auswertung = await import("./assets-auswertung.ts");
      ({ kleinunternehmerInYear } = await import("./asset-kleinunternehmer.ts"));
      ({ AssetForm } = await import("../../../components/AssetForm.tsx"));
    }, 30_000);

    afterAll(async () => {
      await sql?.end();
    });

    beforeEach(async () => {
      await leeren(sql)`truncate asset_depreciations, assets, allocations, bank_transactions, bank_imports, bank_accounts,
      journal_lines, journal_entries, document_amounts, documents, company cascade`;
      // Regelbesteuert beim Anlegen des Fahrzeugs: privateUse.vat bleibt true gespeichert (privateUseForYear in assets.ts)
      await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland) values (1, 'Testfirma', 'ist', 'SKR03', 'BY')`;
    });

    /** Liste (`dl.facts`) im Abschnitt „Privatnutzung“ als Paare aus Name und Wert, Props wie auf der Seite einer Anlage (routes/_app/anlagen/$id.tsx) */
    async function abschnittAufDerSeite(id: string): Promise<[string, string][]> {
      const detail = (await assets.getAsset(id))!;
      const { asset } = detail;
      const booked = detail.bookedYears.length > 0 || asset.openingEntryId !== null;
      expect(booked).toBe(true);
      const html = renderToStaticMarkup(
        createElement(AssetForm, {
          initial: {
            name: asset.name,
            kind: asset.kind,
            method: asset.method,
            acquisitionDate: asset.acquisitionDate,
            cost: asset.cost,
            usefulLifeMonths: asset.usefulLifeMonths,
            degressiveRate: asset.degressiveRate,
            linearFromYear: asset.linearFromYear,
            memoValue: asset.memoValue,
            openingDate: asset.openingDate ?? "",
            openingBookValue: asset.openingBookValue ?? 0,
            kost1Id: asset.kost1Id,
            kost2Id: asset.kost2Id,
            disposalDate: asset.disposalDate,
            disposalWithdrawal: asset.disposalWithdrawal,
            privateUse: asset.privateUse,
            note: asset.note,
          },
          sperren: {
            locked: booked,
            privateUseLocked: booked,
            disposalLocked: asset.disposalDate !== null,
            lifeEditable: !booked,
            switchEditable: false,
            costCenterLocked: booked,
          },
          privateUseAvailable: true,
          elektroOffered: true,
          kleinunternehmer: detail.kleinunternehmer,
          showOpening: true,
          costCenters: [],
          submitLabel: "Speichern",
          busy: false,
          onSubmit: () => {},
        }),
      );
      const abschnitt = html.match(/<section class="form-section" aria-labelledby="asset-private-use">(.*?)<\/section>/s)?.[1] ?? "";
      const text = (teil: string) => teil.replace(/<[^>]+>/g, "").replaceAll("\u00a0", " ");
      return [...abschnitt.matchAll(/<dt>(.*?)<\/dt><dd[^>]*>(.*?)<\/dd>/gs)].map(([, name, wert]): [string, string] => [text(name!), text(wert!)]);
    }

    /** Verbrenner, 40.000 € Listenpreis, mit Umsatzsteuer; AfA des Vorjahrs gebucht, danach Kleinunternehmer */
    async function wagenGebuchtDannKleinunternehmer(year: number, disposalDate: string | null) {
      const car = await assets.createAsset(actor, {
        name: "VW Passat",
        kind: "kfz",
        method: "linear",
        acquisitionDate: `${year - 2}-01-10`,
        cost: 3_600_000,
        usefulLifeMonths: 72,
        openingDate: `${year - 1}-01-01`,
        openingBookValue: 3_000_000,
        disposalDate,
        disposalWithdrawal: null,
        note: "",
        privateUse: { listPrice: 4_000_000, drive: "verbrenner", rate: 100, vat: true },
      });
      await assets.bookDepreciation(actor, year - 1, `${year - 1}-12-31`);
      // Wechsel zur Kleinunternehmerregelung; im laufenden Jahr ist noch nichts gebucht (auswertungen/settings-guard.ts)
      await sql`update company set kleinunternehmer = true`;
      return car;
    }

    it("nennt keine Umsatzsteuer, die Haben im laufenden Monat nicht bucht (§ 19 Abs. 1 UStG)", async () => {
      const [year, month] = today().split("-").map(Number) as [number, number];
      const car = await wagenGebuchtDannKleinunternehmer(year, null);
      // Die Voranmeldung des laufenden Monats hat keine Umsatzsteuer auf die Privatnutzung
      expect(await auswertung.privateUseForMonth(year, month)).toEqual([]);

      expect(await abschnittAufDerSeite(car.id)).toEqual([
        ["Bruttolistenpreis", "40.000,00 €"],
        ["Antrieb", "Verbrenner"],
        ["Satz je Monat", "1 %"],
        ["Entnahme je Monat", "400,00 €"],
        ["Umsatzsteuer je Monat", "keine, als Kleinunternehmer"],
      ]);
    }, 120_000);

    it("Wagen im Vorjahr regelbesteuert abgegangen, heute Kleinunternehmer: nennt die gebuchte Umsatzsteuer, nicht § 19", async () => {
      const [year] = today().split("-").map(Number) as [number, number];
      // Verkauft Ende Juni des Vorjahrs: Privatnutzung nur Januar bis Juni des Vorjahrs (privateUseMonths)
      const car = await wagenGebuchtDannKleinunternehmer(year, `${year - 1}-06-30`);

      // Jeder Monat mit Privatnutzung ist regelbesteuert gebucht, je 60,80 € Umsatzsteuer (40.000 € × 0,8 % = 320,00 €, davon 19 %)
      const stored = (await assets.getAsset(car.id))!.asset;
      const vorjahr = assets.privateUseForYear(stored, year - 1, await kleinunternehmerInYear(year - 1))!;
      expect(vorjahr.months).toEqual([1, 2, 3, 4, 5, 6]);
      expect(vorjahr.byMonth.map((m) => m.vat)).toEqual([6080, 6080, 6080, 6080, 6080, 6080]);
      expect(assets.privateUseForYear(stored, year, await kleinunternehmerInYear(year))!.months).toEqual([]);
      // Im Journal: Umsatzsteuer 19 % (SKR03 1776) für Januar bis Juni des Vorjahrs
      const ust = await sql<{ date: string; credit: number }[]>`
        select to_char(e.date, 'YYYY-MM-DD') as date, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
        where l.account = '1776' order by e.date`;
      expect(ust.map((r) => [r.date.slice(0, 7), Number(r.credit)])).toEqual([1, 2, 3, 4, 5, 6].map((m) => [`${year - 1}-0${m}`, 6080]));

      expect(await abschnittAufDerSeite(car.id)).toEqual([
        ["Bruttolistenpreis", "40.000,00 €"],
        ["Antrieb", "Verbrenner"],
        ["Satz je Monat", "1 %"],
        ["Entnahme je Monat", "400,00 €"],
        ["Bemessung je Monat", "320,00 €"],
        ["Umsatzsteuer je Monat", "60,80 €"],
      ]);
    }, 120_000);

    // Im Januar gibt es keinen früheren Monat im laufenden Jahr; den Abgang im Vorjahr prüft der Test davor
    it.skipIf(today().slice(5, 7) === "01")(
      "Wagen im laufenden Jahr vor dem laufenden Monat abgegangen, erst danach Kleinunternehmer: nennt die Umsatzsteuer des Abgangsmonats",
      async () => {
        const [year] = today().split("-").map(Number) as [number, number];
        // Verkauft Ende Januar: Privatnutzung im laufenden Jahr nur im Januar; Stand Ende Januar regelbesteuert, heute Kleinunternehmer
        const car = await wagenGebuchtDannKleinunternehmer(year, `${year}-01-31`);
        // Die Voranmeldung Januar meldet die Umsatzsteuer auf die Privatnutzung (40.000 € × 0,8 % = 320,00 €, davon 19 %)
        expect(await auswertung.privateUseForMonth(year, 1)).toEqual([expect.objectContaining({ base: 32_000, tax: 6_080 })]);

        expect(await abschnittAufDerSeite(car.id)).toEqual([
          ["Bruttolistenpreis", "40.000,00 €"],
          ["Antrieb", "Verbrenner"],
          ["Satz je Monat", "1 %"],
          ["Entnahme je Monat", "400,00 €"],
          ["Bemessung je Monat", "320,00 €"],
          ["Umsatzsteuer je Monat", "60,80 €"],
        ]);
      },
      120_000,
    );
  },
);
