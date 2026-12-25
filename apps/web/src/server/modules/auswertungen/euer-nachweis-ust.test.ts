import { ACCOUNTS } from "@haben/core";
import { beforeEach, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, draftInput, firma, rechnung, umgebung, umsatz } from "./test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/*
 * Kontennachweis der vereinnahmten Umsatzsteuer bei einer Rechnung mit Leistungsdatum und bei einer Anzahlungsrechnung: Haben bucht
 * ihre Steuer zuerst auf „nicht fällig“ und bucht sie eigens um, bei Ist und bei Anzahlungen mit jeder Zahlung, bei Soll sonst mit der
 * Leistung. Im Nachweis steht der bezahlte Teil auf dem Konto der fälligen Steuer, einmal und mit der Zahlung, in der BWA (Form 43)
 * und je Kostenstelle nach EÜR-Datum.
 */
describe.skipIf(!testDatabaseUrl)("Kontennachweis der vereinnahmten Umsatzsteuer (Postgres)", () => {
  const u = umgebung();

  async function zahle(invoiceId: string, amount: number, datum: string) {
    await u.bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(u, amount, datum), invoiceId, amount });
  }

  /** Umsatzsteuer im Nachweis des Jahres nach Konto: in der BWA, und jede Zeile des Berichts je Kostenstelle mit Datum */
  async function nachweis(jahr: number) {
    const { bwaExport } = await import("./bwa-export.ts");
    const { kostenstellenEuer } = await import("./kostenstellen-euer.ts");
    const { db } = await import("../../db/index.ts");
    const zeitraum = { von: `${jahr}-01-01`, bis: `${jahr}-12-31` };
    const bwa = await bwaExport({ zeitraum, vergleich: "keiner", leer: false }, `${jahr + 1}-01-31`);
    const jeKostenstelle = await kostenstellenEuer(zeitraum.von, zeitraum.bis, db);
    return {
      bwa: (bwa.nachweis.find((z) => z.key === "umsatzsteuer")?.posten ?? []).map((p) => [p.konto, p.betrag]),
      jeKostenstelle: jeKostenstelle
        .filter((z) => z.key === "vereinnahmteUst")
        .map((z) => [z.datum, z.konto, z.betrag] as const)
        .sort(([, a], [, b]) => a!.localeCompare(b!)),
    };
  }

  describe.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s, %s", (kontenrahmen, versteuerung) => {
    const { ust } = ACCOUNTS[kontenrahmen];
    beforeEach(() => firma(u, { kontenrahmen, versteuerung }));

    it("voll bezahlt: die Umbuchung zählt nicht noch einmal", async () => {
      const { id } = await rechnung(u, [{ netto: 100_000, satz: 1900 }]);
      expect(await nachweis(2026)).toEqual({ bwa: [], jeKostenstelle: [] });
      await zahle(id, 119_000, "2026-10-01");
      expect(await nachweis(2026)).toEqual({ bwa: [[ust[1900], 19_000]], jeKostenstelle: [["2026-10-01", ust[1900], 19_000]] });
    }, 60_000);

    it("Teilzahlungen in zwei Jahren, zwei Steuersätze: jede mit ihrem Teil auf der fälligen Steuer", async () => {
      const { id } = await rechnung(u, [
        { netto: 100_000, satz: 1900 },
        { netto: 20_000, satz: 700 },
      ]);
      const haelfte = (datum: string) => ({
        bwa: [
          [ust[700], 700],
          [ust[1900], 9_500],
        ],
        jeKostenstelle: [
          [datum, ust[700], 700],
          [datum, ust[1900], 9_500],
        ],
      });
      await zahle(id, 70_200, "2026-10-01");
      expect(await nachweis(2026)).toEqual(haelfte("2026-10-01"));
      await zahle(id, 70_200, "2027-01-10");
      expect(await nachweis(2026)).toEqual(haelfte("2026-10-01"));
      expect(await nachweis(2027)).toEqual(haelfte("2027-01-10"));
    }, 60_000);

    it("mit Skonto: der bezahlte Teil steht ganz auf der fälligen Steuer", async () => {
      const { id } = await rechnung(u, [{ netto: 100_000, satz: 1900 }]);
      await zahle(id, 116_620, "2026-10-01");
      await u.bank.writeOff(actor, { invoiceId: id, kind: "skonto", date: "2026-10-01", amount: 2_380 });
      expect((await nachweis(2026)).bwa).toEqual([[ust[1900], 18_620]]);
    }, 60_000);

    it("Anzahlungsrechnung, zur Hälfte bezahlt: die Hälfte der Steuer auf der fälligen Steuer", async () => {
      const entwurf = await u.invoices.createDraft(actor, {
        ...draftInput(u, [{ netto: 100_000, satz: 1900 }], {}),
        serviceFrom: null,
        variant: "abschlag",
        advanceType: "anzahlung",
      });
      const { id } = await u.invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
      await zahle(id, 59_500, "2026-10-01");
      expect(await nachweis(2026)).toEqual({ bwa: [[ust[1900], 9_500]], jeKostenstelle: [["2026-10-01", ust[1900], 9_500]] });
    }, 60_000);
  });
});
