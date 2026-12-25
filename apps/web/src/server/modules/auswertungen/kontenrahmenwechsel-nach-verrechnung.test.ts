import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, umgebung, type Zeile } from "./test-korrektur-ausbuchung.ts";
import { neuerSatz } from "./test-neuer-satz.ts";

/*
 * Verrechnung, Zahlung und Storno über den Jahreswechsel (#3862), auch mit einem Wechsel des Kontenrahmens: Korrektur und
 * Storno buchen dann im neuen Rahmen, die Rechnung steht im alten. Die EÜR nennt trotzdem genau das geflossene Geld (§ 11 EStG).
 */
describe.skipIf(!testDatabaseUrl)("EÜR nach einer Verrechnung über den Jahreswechsel (Postgres, #3862)", () => {
  const u = umgebung();
  const { beleg, zahle } = neuerSatz(u);

  async function einnahmen(year: number) {
    const euer = await u.reports.euerForYear(year);
    return Object.fromEntries(euer.einnahmen.filter((z) => z.amount !== 0).map((z) => [z.key, z.amount]));
  }

  const verrechne = async (invoiceId: string, counterInvoiceId: string, amount: number, date: string) =>
    (await u.invoices.settleInvoices(actor, { invoiceId, counterInvoiceId, amount, date, note: "Rechnung berichtigt" })).ids[0]!;

  const ZWEITE_7: Zeile[] = [
    { netto: -10_000, satz: 1900 },
    { netto: 10_000, satz: 700 },
  ];
  const zuviel19: Zeile[] = [
    { netto: 100_000, satz: 1900 },
    { netto: 10_000, satz: 1900 },
  ];

  const FAELLE = (["ist", "soll"] as const).flatMap((versteuerung) =>
    (
      [
        ["SKR03", "SKR04"],
        ["SKR04", "SKR03"],
        ["SKR03", "SKR03"],
      ] as const
    ).map(([alt, neu]) => ({ versteuerung, alt, neu })),
  );

  it.each(FAELLE)(
    "$versteuerung, $alt, im neuen Jahr $neu: Korrektur und Zahlung im neuen Jahr",
    async ({ versteuerung, alt, neu }) => {
      await firma(u, { kontenrahmen: alt, versteuerung });
      const id = await beleg(zuviel19, "2025-11-10");
      await firma(u, { kontenrahmen: neu, versteuerung });
      await verrechne(id, await beleg(ZWEITE_7, "2026-01-10", id), 1_200, "2026-01-15");
      await zahle(id, 129_700, "2026-02-05");
      expect(await einnahmen(2026)).toEqual({ einnahmenSteuerpflichtig: 110_000, vereinnahmteUst: 19_700 });
    },
    60_000,
  );

  it.each([
    // 500,00 € zu 19 % und 50,00 € zu 7 %: die Hälfte des Rests von 1.297,00 €
    ...FAELLE.map((fall) => ({ ...fall, name: "neuer Satz 7 %", rechnung: zuviel19, korrektur: ZWEITE_7, minderung: 1_200, bezahlt: 64_850, netto: 55_000 })),
    // 500,00 € zu 19 %: die Hälfte des Rests von 1.190,00 €
    ...FAELLE.map((fall) => ({
      ...fall,
      name: "ein Satz weniger (#877)",
      rechnung: [
        { netto: 100_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ] satisfies Zeile[],
      korrektur: [{ netto: -10_000, satz: 700 }] satisfies Zeile[],
      minderung: 10_700,
      bezahlt: 59_500,
      netto: 50_000,
    })),
  ])(
    "$versteuerung, $alt, im neuen Jahr $neu, $name: im alten Jahr bezahlt, im neuen storniert und erstattet",
    async ({ versteuerung, alt, neu, rechnung, korrektur, minderung, bezahlt, netto }) => {
      await firma(u, { kontenrahmen: alt, versteuerung });
      const id = await beleg(rechnung, "2025-10-01");
      const verrechnung = await verrechne(id, await beleg(korrektur, "2025-10-10", id), minderung, "2025-10-15");
      await zahle(id, bezahlt, "2025-11-05");
      await firma(u, { kontenrahmen: neu, versteuerung });
      await u.invoices.reverseInvoiceSettlement(actor, verrechnung, "2026-01-10", "Auftrag geplatzt");
      await zahle((await u.invoices.cancelInvoice(actor, id, "2026-01-10")).id, -bezahlt, "2026-01-12");
      expect(await einnahmen(2025)).toEqual({ einnahmenSteuerpflichtig: netto, vereinnahmteUst: bezahlt - netto });
      expect(await einnahmen(2026)).toEqual({ einnahmenSteuerpflichtig: -netto, vereinnahmteUst: netto - bezahlt });
    },
    60_000,
  );
});
