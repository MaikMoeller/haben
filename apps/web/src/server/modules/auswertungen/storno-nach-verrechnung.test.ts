import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, umgebung } from "./test-korrektur-ausbuchung.ts";
import { neuerSatz, NICHTS } from "./test-neuer-satz.ts";

/*
 * Storno einer Rechnung, die nach einer verrechneten Korrektur bezahlt wurde (#3862): Die Zahlung trägt die Sätze des Rests, das
 * Storno die der Rechnung. Die Erstattung nimmt zurück, was die Zahlung erfasst hat (§ 17 Abs. 2 Nr. 3 UStG).
 */
describe.skipIf(!testDatabaseUrl)("Storno und Erstattung nach einer aufgehobenen Verrechnung (Postgres, #3862)", () => {
  const u = umgebung();
  const { beleg, rechnung, korrektur, verrechne, zahle, kennzahlen, nichtFaellig, einnahmen, gesamtumsatz, genannt } = neuerSatz(u);

  /** Hebt die Verrechnung auf, das verlangt das Storno, und storniert die Rechnung; Rückgabe: das Storno */
  async function storniere(id: string, verrechnung: string): Promise<string> {
    await u.invoices.reverseInvoiceSettlement(actor, verrechnung, "2026-10-10", "Auftrag geplatzt");
    return (await u.invoices.cancelInvoice(actor, id, "2026-10-10")).id;
  }

  /** Mit Leistungsdatum bucht der Anzahlungsplan die Umsatzsteuer, auf eigenen Zeilen am Beleg */
  const LEISTUNG = { serviceFrom: "2026-08-01", serviceTo: "2026-08-31" };

  /** Hälfte des Rests von 1.297,00 € bezahlt (500,00 € zu 19 %, 50,00 € zu 7 %), danach storniert */
  async function bezahltUndStorniert(angaben?: typeof LEISTUNG): Promise<string> {
    const id = await rechnung(angaben);
    const verrechnung = await verrechne(id, await korrektur(id));
    await zahle(id, 64_850, "2026-10-05");
    return storniere(id, verrechnung);
  }

  /** 1.000,00 € zu 19 % und 100,00 € zu 7 %; die Korrektur nimmt die zweite Position ganz zurück (#877), dann 595,00 € bezahlt */
  async function ohneZweitePosition(angaben?: typeof LEISTUNG): Promise<string> {
    const id = await beleg(
      [
        { netto: 100_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ],
      "2026-09-01",
      undefined,
      angaben,
    );
    const verrechnung = await verrechne(id, await beleg([{ netto: -10_000, satz: 700 }], "2026-09-10", id), 10_700);
    await zahle(id, 59_500, "2026-10-05");
    return storniere(id, verrechnung);
  }

  async function allesNull() {
    expect(await nichtFaellig()).toEqual({ 1900: 0, 700: 0 });
    expect(await einnahmen()).toEqual({});
    expect(await gesamtumsatz()).toBe(0);
    expect(await genannt()).toEqual([]);
  }

  it.each([
    { kontenrahmen: "SKR03", fall: "ohne Leistungsdatum", angaben: undefined },
    { kontenrahmen: "SKR04", fall: "ohne Leistungsdatum", angaben: undefined },
    { kontenrahmen: "SKR03", fall: "mit Leistungsdatum", angaben: LEISTUNG },
    { kontenrahmen: "SKR04", fall: "mit Leistungsdatum", angaben: LEISTUNG },
  ] as const)(
    "$kontenrahmen/ist, $fall: alles erstattet, Umsatzsteuer, EÜR und Gesamtumsatz stehen auf null",
    async ({ kontenrahmen, angaben }) => {
      await firma(u, { kontenrahmen, versteuerung: "ist" });
      await zahle(await bezahltUndStorniert(angaben), -64_850, "2026-10-12");
      expect(await kennzahlen(10)).toEqual(NICHTS);
      await allesNull();
    },
    60_000,
  );

  it.each([
    { name: "neuer Satz, ohne Leistungsdatum", kontenrahmen: "SKR03", storno: () => bezahltUndStorniert(), bezahlt: 64_850 },
    { name: "neuer Satz, mit Leistungsdatum", kontenrahmen: "SKR04", storno: () => bezahltUndStorniert(LEISTUNG), bezahlt: 64_850 },
    { name: "ein Satz weniger (#877), ohne Leistungsdatum", kontenrahmen: "SKR04", storno: () => ohneZweitePosition(), bezahlt: 59_500 },
    { name: "ein Satz weniger (#877), mit Leistungsdatum", kontenrahmen: "SKR03", storno: () => ohneZweitePosition(LEISTUNG), bezahlt: 59_500 },
  ] as const)(
    "Soll, $name: alles erstattet, EÜR und Gesamtumsatz stehen auf null",
    async ({ kontenrahmen, storno, bezahlt }) => {
      await firma(u, { kontenrahmen, versteuerung: "soll" });
      await zahle(await storno(), -bezahlt, "2026-10-12");
      await allesNull();
    },
    60_000,
  );

  it("Ist: Die Korrektur hat einen Satz ganz zurückgenommen (#877), die Erstattung trägt nur den anderen", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "ist" });
    await zahle(await ohneZweitePosition(), -59_500, "2026-10-12");
    expect(await kennzahlen(10)).toEqual(NICHTS);
    await allesNull();
  }, 60_000);

  it("Ist: in zwei Teilen erstattet, jeder nimmt seinen Anteil an beiden Sätzen zurück, der letzte genau den Rest", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const storno = await bezahltUndStorniert();
    await zahle(storno, -30_000, "2026-10-12");
    // 300,00 € von 648,50 €: 231,30 € und 43,95 € zu 19 %, 23,13 € und 1,62 € zu 7 %
    expect(await kennzahlen(10)).toEqual({ kz81: 26_870, tax81: 5_105, kz86: 2_687, tax86: 188 });
    expect(await einnahmen()).toEqual({ einnahmenSteuerpflichtig: 29_557, vereinnahmteUst: 5_293 });
    await zahle(storno, -34_850, "2026-11-12");
    expect(await kennzahlen(11)).toEqual({ kz81: -26_870, tax81: -5_105, kz86: -2_687, tax86: -188 });
    await allesNull();
  }, 60_000);

  // Der Anteil von 595,00 € an der ganzen Rechnung über 1.297,00 €, wie bis #3862 gebucht
  const FRUEHER = [
    { rate: 1900, base: -45_875, tax: -8_716 },
    { rate: 700, base: -4_588, tax: -321 },
  ];
  it.each([
    { name: "mit gespeichertem Anteil", anteil: JSON.stringify(FRUEHER) },
    { name: "ohne gespeicherten Anteil", anteil: null },
  ])(
    "Ist: Eine Erstattung von früher, über das Storno verteilt, bleibt in der EÜR wie gebucht ($name)",
    async ({ anteil }) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
      const storno = await ohneZweitePosition();
      await zahle(storno, -59_500, "2026-10-12");
      await u.sql.begin(async (tx) => {
        await tx`alter table allocations disable trigger user`;
        await tx`update allocations set tax_shares = ${anteil}::text::jsonb where invoice_id = ${storno}`;
        await tx`alter table allocations enable trigger user`;
      });
      expect(await einnahmen()).toEqual({ einnahmenSteuerpflichtig: 50_000 - 50_463, vereinnahmteUst: 9_500 - 9_037 });
    },
    60_000,
  );
});
