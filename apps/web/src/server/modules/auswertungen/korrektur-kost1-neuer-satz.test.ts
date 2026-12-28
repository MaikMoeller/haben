import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { tamper } from "./test-anhaengbar.ts";
import { type Fall, FAELLE, kost1Korrektur, LEHRE, minus, OHNE, type Position, PV } from "./test-kost1-korrektur.ts";
import { actor, umgebung } from "./test-korrektur-ausbuchung.ts";

/*
 * Korrektur auf einen Satz, den die Rechnung nicht hatte (#4223): 1.000,00 € „PV“, 100,00 € „LEHRE“ und 100,00 € ohne Kostenstelle
 * zu 19 % (1.428,00 €), die letzten beiden stellt die Korrektur auf 7 % um (−24,00 €). Mit Leistungsdatum bucht der Anzahlungsplan
 * die fällige Umsatzsteuer.
 */
describe.skipIf(!testDatabaseUrl)("Korrektur stellt Positionen mit und ohne Kostenstelle auf einen neuen Satz um (Postgres)", () => {
  const u = umgebung();
  const { firma, beleg, rechnung, korrektur, verrechne, zahle, kennzahlen, steuer, einnahmen, genannt } = kost1Korrektur(u);
  const UMGESTELLT: Position[] = [minus(LEHRE), { ...LEHRE, satz: 700 }, minus(OHNE), { ...OHNE, satz: 700 }];

  /** Rechnung und Korrektur, diese erstattet */
  async function korrigiert(): Promise<string> {
    const id = await rechnung([PV, LEHRE, OHNE]);
    await zahle(await korrektur(id, UMGESTELLT), -2_400, "2026-09-20");
    return id;
  }

  it.each(FAELLE)(
    "$kontenrahmen/$versteuerung, Leistung $leistung: „LEHRE“ behält ihren Umsatz zu 7 %",
    async (fall) => {
      await firma(fall);
      await zahle(await korrigiert(), 142_800, "2026-10-06");
      expect(await steuer()).toEqual({ faellig: { PV: 19_000, LEHRE: 700, ohne: 700 }, nichtFaellig: {} });
      expect(await kennzahlen()).toEqual({ PV: [100_000, 19_000], LEHRE: [10_000, 700], zusammen: [120_000, 20_400] });
      expect(await einnahmen()).toEqual({ einnahmenSteuerpflichtig: 120_000, vereinnahmteUst: 20_400 });
      expect(await genannt()).toEqual([]);
    },
    60_000,
  );

  // Nach dem Aufheben nennen die Erlöse der Rechnung keine 7 % mehr, die letzte Zahlung nimmt zu 7 % aber 200,00 € zurück
  it.each(FAELLE.filter((f) => f.versteuerung === "ist" && !f.leistung))(
    "$kontenrahmen/Ist ohne Leistungsdatum: Erst verrechnet, dann erstattet behält „LEHRE“ ihren Umsatz zu 7 %",
    async (fall) => {
      await firma(fall);
      const id = await rechnung([PV, LEHRE, OHNE]);
      const korrekturId = await korrektur(id, UMGESTELLT);
      const verrechnung = await verrechne(korrekturId, id, 2_400, "2026-09-15");
      await zahle(id, 140_400, "2026-10-06");
      await u.invoices.reverseInvoiceSettlement(actor, verrechnung, "2026-10-10");
      await zahle(korrekturId, -2_400, "2026-10-12");
      await zahle(id, 2_400, "2026-10-14");
      expect(await steuer()).toEqual({ faellig: { PV: 19_000, LEHRE: 700, ohne: 700 }, nichtFaellig: {} });
      expect(await genannt()).toEqual([]);
    },
    60_000,
  );

  /** Korrektur auf 7 % verrechnet, alles bezahlt, Verrechnung aufgehoben: Die Zahlung behält ihren Anteil zu 7 % (#4268) */
  async function nachDemAufheben(fall: Fall) {
    await firma(fall);
    const id = await rechnung();
    const korrekturId = await korrektur(id, [minus(LEHRE), { ...LEHRE, satz: 700 }]);
    const verrechnung = await verrechne(id, korrekturId, 1_200);
    await zahle(id, 129_700, "2026-10-05");
    await u.invoices.reverseInvoiceSettlement(actor, verrechnung, "2026-10-08");
    return { id, korrekturId };
  }
  const erstatteStorno = async (id: string) => {
    const storno = await u.invoices.cancelInvoice(actor, id, "2026-10-10");
    await zahle(storno.id, -50_000, "2026-10-12");
    return () => zahle(storno.id, -79_700, "2026-10-13");
  };
  const MIT_LEISTUNG = FAELLE.filter((f) => f.leistung);
  const IST = FAELLE.filter((f) => f.versteuerung === "ist");

  // 797,00 € der 1.297,00 € bleiben vorerst: 190,00 € und 7,00 € Umsatzsteuer im selben Verhältnis
  it.each([...MIT_LEISTUNG, ...IST.filter((f) => !f.leistung)])(
    "$kontenrahmen/$versteuerung, Leistung $leistung: Die Erstattung nach dem Storno nimmt die Steuer bei der KOST1 zurück, bei der die Zahlung sie gebucht hat",
    async (fall) => {
      const erstatteRest = await erstatteStorno((await nachDemAufheben(fall)).id);
      expect((await steuer()).faellig).toEqual({ PV: 11_676, LEHRE: 430 });
      await erstatteRest();
      expect(await steuer()).toEqual({ faellig: {}, nichtFaellig: {} });
      expect(await kennzahlen()).toEqual({ PV: [0, 0], LEHRE: [0, 0], zusammen: [0, 0] });
      expect(await genannt()).toEqual([]);
    },
    60_000,
  );

  it.each(MIT_LEISTUNG)(
    "$kontenrahmen/$versteuerung mit Leistungsdatum: ebenso, wenn eine zweite Korrektur die Position zu 7 % ganz zurücknimmt",
    async (fall) => {
      const { id } = await nachDemAufheben(fall);
      await beleg([{ ...LEHRE, netto: -10_000, satz: 700 }], "2026-10-09", id);
      await (await erstatteStorno(id))();
      expect(await steuer()).toEqual({ faellig: {}, nichtFaellig: {} });
    },
    60_000,
  );

  // Die Erstattung der Korrektur bucht bei „LEHRE“ −19,00 € und 7,00 €, dazu kommen die 7,00 € aus der Zahlung
  it.each(IST)(
    "$kontenrahmen/ist, Leistung $leistung: Wird danach die Korrektur erstattet, bleibt die Steuer der Zahlung, wo sie steht",
    async (fall) => {
      const { id, korrekturId } = await nachDemAufheben(fall);
      await zahle(korrekturId, -1_200, "2026-10-12");
      expect((await steuer()).faellig).toEqual({ PV: 19_000, LEHRE: -500 });
      await zahle(id, 1_200, "2026-10-14");
      expect(await steuer()).toEqual({ faellig: { PV: 19_000, LEHRE: 700 }, nichtFaellig: {} });
    },
    60_000,
  );

  /** Die Umbuchungen zum neuen Satz, wie v0.19.1 sie gebucht hat: ganz ohne KOST1 */
  const wieV0191 = () =>
    u.sql.begin((tx) =>
      tamper(tx, async () => {
        const zeilen = await tx`update journal_lines l set kost1 = null from journal_entries e
          where e.id = l.entry_id and l.tax_code = 'USt7' and l.kost1 is not null and e.description like 'Umsatzsteuer Anzahlung%' returning l.id`;
        expect(zeilen.length).toBeGreaterThan(0);
      }),
    );

  it("SKR03/ist: Die nächste Zahlung berichtigt eine Umbuchung aus v0.19.1", async () => {
    await firma({ kontenrahmen: "SKR03", versteuerung: "ist", leistung: "2026-09-01" });
    const id = await korrigiert();
    await wieV0191();
    await zahle(id, 142_800, "2026-10-06");
    expect(await steuer()).toEqual({ faellig: { PV: 19_000, LEHRE: 700, ohne: 700 }, nichtFaellig: {} });
  }, 60_000);

  it("SKR04/soll: Eine Zahlung ändert eine Umbuchung aus v0.19.1 nicht, eine weitere Korrektur berichtigt sie", async () => {
    await firma({ kontenrahmen: "SKR04", versteuerung: "soll", leistung: "2026-09-01" });
    const id = await korrigiert();
    await wieV0191();
    await zahle(id, 142_800, "2026-10-06");
    expect(await steuer()).toEqual({ faellig: { PV: 19_000, ohne: 1_400 }, nichtFaellig: { LEHRE: 700, ohne: -700 } });
    await zahle(await beleg([{ ...PV, netto: -1_000 }], "2026-10-10", id), -1_190, "2026-10-12");
    expect(await steuer()).toEqual({ faellig: { PV: 18_810, LEHRE: 700, ohne: 700 }, nichtFaellig: {} });
  }, 60_000);

  // Bei Ist fehlt der neue Satz in v0.19.1 nach einer Verrechnung ganz, darum nur Soll
  it.each(MIT_LEISTUNG.filter((f) => f.versteuerung === "soll"))(
    "$kontenrahmen/soll: Was v0.19.1 ohne KOST1 gebucht hat, geht nach dem Storno auch ohne KOST1 zurück",
    async (fall) => {
      const { id } = await nachDemAufheben(fall);
      await wieV0191();
      await (await erstatteStorno(id))();
      expect(await steuer()).toEqual({ faellig: {}, nichtFaellig: {} });
    },
    60_000,
  );
});
