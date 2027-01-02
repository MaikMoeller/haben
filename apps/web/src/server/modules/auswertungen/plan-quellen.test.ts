import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { nachts } from "../../test-kombinationen.ts";
import type { DauerbelegInput } from "../belege/index.ts";
import {
  actor,
  anlage,
  auswertungen,
  bank,
  beleg,
  buchhaltung,
  darlehen,
  kurz,
  laufUndBuchen,
  MONATE,
  planUmgebung,
  rechnungslauf,
  reset,
  sql,
  umsatz,
  vertrag,
  VORGABEN,
  vorschlag,
  wartung,
  zaehlt,
} from "./test-plan-quellen.ts";

const uhr = vi.hoisted(() => ({ heute: "2027-01-20" }));
vi.mock("../../today.ts", () => ({ today: () => uhr.heute }));

/* Alle vier Quellen zusammen, AfA, Darlehen, Fälligkeit und Ende (#1611). Alle Daten sind erfunden. */
describe.skipIf(!testDatabaseUrl)("Bekannte Quellen des Plans (Postgres, #1611)", () => {
  planUmgebung(uhr);

  for (const [kontenrahmen, versteuerung, rechtsform] of [
    ["SKR03", "ist", "einzelunternehmen"],
    ["SKR04", "soll", "einzelunternehmen"],
    ["SKR03", "soll", "gmbh"],
    ["SKR04", "ist", "gmbh"],
  ] as const) {
    it(`alle vier Quellen ersetzen ihr Vorjahr, auch Belege von vor der Vorlage (${rechtsform}, ${kontenrahmen}, ${versteuerung})`, async () => {
      await reset({ kontenrahmen, versteuerung, rechtsform });
      for (const monat of MONATE.slice(0, 9)) await beleg(`2026-${monat}-03`, 80_000, "Hafen Immobilien");
      for (const monat of MONATE) await beleg(`2026-${monat}-20`, 5_000, "Lagerbox");
      const { id: vertragId } = await vertrag();
      await laufUndBuchen();
      const { id: vorlageId } = await wartung();
      await rechnungslauf();
      const loanId = await darlehen();
      const drehbank = await anlage();
      const zeilen = await vorschlag();
      expect(kurz(zeilen)).toEqual([
        "erloese wiederkehrend Wartung 200000",
        "raum vorjahr 60000",
        "raum dauerbeleg Büromiete 984600",
        "abschreibungen afa Drehbank 60000",
        "zinsaufwand darlehen Hausbank 96000",
      ]);
      expect(zeilen.map((z) => z.herkunftId)).toEqual([vorlageId, null, vertragId, (drehbank as { id: string }).id, loanId]);
      expect(zeilen.find((z) => z.herkunft === "afa")!.betraege).toEqual(MONATE.map(() => 5_000));
      // In der EÜR kommt das Geld 14 Tage später, am 24. des Rechnungsmonats
      expect(zeilen[0]!.betraege.flatMap((b, i) => (b ? [i + 1] : []))).toEqual([3, 6, 9, 12]);
      // Der Vorschlag lässt sich so speichern und nach dem Buchen der AfA bleibt er gleich
      await buchhaltung.bookDepreciation(actor, 2026, uhr.heute);
      expect(await vorschlag()).toEqual(zeilen);
      await auswertungen.planAnlegen(actor, 2027, { ...VORGABEN, basis: { von: "2026-01-01", bis: "2026-12-31" }, zeilen });
      expect(kurz((await auswertungen.planLaden(2027))!.zeilen).sort()).toEqual(kurz(zeilen).sort());
    }, 90_000);
  }

  it("beendete und pausierte Vorlagen, getilgtes Darlehen und verkaufte Anlage: das Vorjahr mit Grund, zählt nicht", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox");
    await vertrag({ nextDate: "2026-07-03", endDate: "2026-12-31" });
    const pausiert = await vertrag({ name: "Stellplatz", supplierName: "Parkhaus", nextDate: "2026-07-03" });
    await laufUndBuchen();
    await sql`update recurring_documents set status = 'pausiert' where id = ${pausiert.id}`;
    const vorlage = await wartung();
    await rechnungslauf();
    await sql`update recurring_invoices set active = false where id = ${vorlage.id}`;
    await darlehen(150_000);
    await anlage({ acquisitionDate: "2025-01-10", openingDate: "2026-01-01", openingBookValue: 540_000, disposalDate: "2026-07-15" });
    const zeilen = await vorschlag();
    expect(kurz(zeilen.filter((z) => z.ausgenommen && z.herkunft !== "vorjahr")).sort()).toEqual([
      "abschreibungen afa Drehbank Anlage abgeschrieben oder ausgeschieden 35000",
      "erloese wiederkehrend Wartung Wiederkehrende Rechnung beendet oder pausiert 200000",
      "raum dauerbeleg Büromiete Dauerbeleg beendet 492300",
      "zinsaufwand darlehen Hausbank Darlehen getilgt 25000",
    ]);
    // Der Termin im Januar liegt vor der Pause und hat seinen Beleg
    expect(kurz(zeilen.filter((z) => z.bezeichnung === "Stellplatz"))).toEqual(["raum dauerbeleg Stellplatz 82050"]);
  }, 60_000);

  it("GWG und Computer kommen jedes Jahr neu: Sie bleiben beim Vorjahr", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox");
    await anlage({ name: "Bürostuhl", cost: 60_000, method: "gwg", usefulLifeMonths: null });
    await anlage({ name: "Laptop", kind: "edv", cost: 150_000, method: "digital", usefulLifeMonths: null });
    expect(kurz((await vorschlag()).filter((z) => z.kostenart === "abschreibungen"))).toEqual(["abschreibungen vorjahr 210000"]);
  });

  nachts("Fälligkeit in der EÜR, Belegdatum in der Bilanz; privat bezahlt zählt immer der Beleg", async () => {
    const jeMonat = async (rechtsform: string, payment: "bank" | "privat") => {
      await reset({ rechtsform });
      await beleg("2026-01-05", 1_000, "Lagerbox");
      await vertrag({ payment, nextDate: "2027-12-15", dueDays: 30, recurrence: "P1Y", startDate: "2020-12-15" });
      return (await vorschlag()).find((z) => z.herkunft === "dauerbeleg")!.betraege.flatMap((b, i) => (b ? [i + 1] : []));
    };
    expect(await jeMonat("einzelunternehmen", "bank")).toEqual([1]);
    expect(await jeMonat("einzelunternehmen", "privat")).toEqual([12]);
    expect(await jeMonat("gmbh", "bank")).toEqual([12]);
  });

  it("Leistungszeitraum: in der Bilanz zählt sein Ende, in der EÜR das Zahlungsziel", async () => {
    const jeMonat = async (rechtsform: string) => {
      await reset({ rechtsform, versteuerung: "soll" });
      await beleg("2026-01-05", 1_000, "Lagerbox");
      await wartung({ nextDate: "2027-02-20", servicePeriod: "vorher" });
      return (await vorschlag()).find((z) => z.herkunft === "wiederkehrend")!.betraege.flatMap((b, i) => (b ? [i + 1] : []));
    };
    expect(await jeMonat("gmbh")).toEqual([1, 4, 7, 10]);
    expect(await jeMonat("einzelunternehmen")).toEqual([3, 6, 9, 12]);
  });

  nachts(
    "Aufwand wie gebucht: ohne Vorsteuerabzug brutto, Privatanteil und Umsatzsteuer nicht, eigenes Konto nach seiner Kategorie",
    async () => {
      const jahreswerte = async (kleinunternehmer: boolean, extra: Partial<DauerbelegInput>) => {
        await reset({ kleinunternehmer });
        await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
        await vertrag({ nextDate: "2027-05-03", recurrence: "P1Y", ...extra });
        return kurz((await vorschlag()).filter((z) => z.herkunft === "dauerbeleg"));
      };
      expect(await jahreswerte(true, {})).toEqual(["raum dauerbeleg Büromiete 97640"]);
      expect(await jahreswerte(false, { taxShown: false, amounts: [{ taxRate: 0, net: 97_640, tax: 0, category: "miete" }] })).toEqual([
        "raum dauerbeleg Büromiete 97640",
      ]);
      const key = crypto.randomUUID();
      const geteilt: DauerbelegInput["amounts"] = [
        { taxRate: 1900, net: 6_000, tax: 1_140, category: "miete", key },
        { taxRate: 1900, net: 4_000, tax: 760, category: "privatentnahme", parentKey: key },
        { taxRate: 0, net: 1_500, tax: 0, category: "hardware" },
        { taxRate: 0, net: 700, tax: 0, category: "bewirtung" },
      ];
      expect(await jahreswerte(false, { amounts: geteilt })).toEqual([
        "raum dauerbeleg Büromiete 6000",
        "werbeReise dauerbeleg Büromiete 700",
        "abschreibungen dauerbeleg Büromiete 1500",
      ]);

      await reset();
      await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
      const { createOwnAccount } = await import("../eigene-konten/index.ts");
      const ownAccountId = await createOwnAccount(actor, { account: "4999", name: "Lagerfläche", parentCategory: "miete" });
      await vertrag({ nextDate: "2027-05-03", recurrence: "P1Y", amounts: [{ taxRate: 0, net: 9_000, tax: 0, category: "miete", ownAccountId }] });
      expect(kurz((await vorschlag()).filter((z) => z.herkunft === "dauerbeleg"))).toEqual(["raum dauerbeleg Büromiete 9000"]);
    },
    60_000,
  );

  nachts("abweichendes Wirtschaftsjahr: Der Vertrag zählt in seinen Monaten des Wirtschaftsjahres", async () => {
    await reset({ rechtsform: "gmbh", beginn: 7 });
    uhr.heute = "2026-08-10";
    for (const monat of ["2025-07", "2025-10", "2026-01", "2026-04"]) await beleg(`${monat}-05`, 1_000, "Lagerbox");
    await vertrag({ nextDate: "2027-01-03", recurrence: "P3M" });
    const zeile = (await vorschlag()).find((z) => z.herkunft === "dauerbeleg")!;
    // Juli 2026 bis Juni 2027: Januar ist der siebte Monat
    expect(zeile.betraege).toEqual([0, 0, 0, 0, 0, 0, 82_050, 0, 0, 82_050, 0, 0]);
  });

  it("Ende mitten im Planjahr: danach kommt nichts mehr", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-02-03", endDate: "2027-05-31" });
    await wartung({ nextDate: "2027-02-10", endDate: "2027-06-30" });
    expect(kurz((await vorschlag()).filter((z) => z.herkunft !== "vorjahr"))).toEqual([
      "erloese wiederkehrend Wartung 100000",
      `raum dauerbeleg Büromiete ${4 * 82_050}`,
    ]);
  }, 60_000);

  it("ruhendes Darlehen: Fehlen im laufenden Jahr die Raten, bleibt es beim Vorjahr", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const loanId = await darlehen();
    await bank.allocate(actor, {
      kind: "darlehen",
      transactionId: await umsatz("2027-01-15", -8_000),
      amount: -8_000,
      darlehen: { loanId, part: "zins" },
    } as never);
    const zinsen = async () => kurz(zaehlt(await vorschlag(), "zinsaufwand"));
    uhr.heute = "2027-03-20";
    expect(await zinsen()).toEqual(["zinsaufwand darlehen Hausbank 96000"]);
    uhr.heute = "2027-08-01";
    expect(await zinsen()).toEqual(["zinsaufwand vorjahr 25000"]);
  }, 60_000);
});
