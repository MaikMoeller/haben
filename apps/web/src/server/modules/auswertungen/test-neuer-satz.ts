import { ACCOUNTS } from "@haben/core";
import { actor, draftInput, saldo, umsatz, type Umgebung, type Zeile } from "./test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/*
 * Umgebung der Tests zu #3862: Rechnung über 1.000,00 € und 100,00 € netto zu 19 % (1.309,00 €), für die zweite Position gilt
 * richtig 7 %. Die Korrektur nimmt sie zu 19 % zurück und setzt sie zu 7 % neu an (−12,00 €); nach der Verrechnung bleiben
 * 1.297,00 € offen.
 */

export const NICHTS = { kz81: 0, tax81: 0, kz86: 0, tax86: 0 };
/** Der ganze Rest von 1.297,00 € */
export const BERICHTIGT = { kz81: 100_000, tax81: 19_000, kz86: 10_000, tax86: 700 };

export type Angaben = {
  serviceFrom?: string;
  serviceTo?: string;
  variant?: "abschlag";
  advanceType?: "teilleistung" | "anzahlung";
  replacesInvoiceId?: string;
  currency?: string;
  exchangeRate?: string;
};

export function neuerSatz(u: Umgebung) {
  /** Festgeschriebener Beleg ohne Leistungsdatum: Zahlung und Ausbuchung buchen die Umsatzsteuer selbst, ohne Anzahlungsplan */
  async function beleg(zeilen: Zeile[], datum: string, correctsId?: string, angaben: Angaben = {}): Promise<string> {
    const draft = await u.invoices.createDraft(
      actor,
      { ...draftInput(u, zeilen, { datum }), serviceFrom: null, ...angaben },
      correctsId ? { kind: "korrektur", correctsId } : {},
    );
    return (await u.invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand, { nullsatz: true })).id;
  }

  const rechnung = (angaben?: Angaben) =>
    beleg(
      [
        { netto: 100_000, satz: 1900 },
        { netto: 10_000, satz: 1900 },
      ],
      "2026-09-01",
      undefined,
      angaben,
    );
  const korrektur = (id: string, satz: Zeile["satz"] = 700) =>
    beleg(
      [
        { netto: -10_000, satz: 1900 },
        { netto: 10_000, satz },
      ],
      "2026-09-10",
      id,
    );

  async function verrechne(invoiceId: string, counterInvoiceId: string, amount = 1_200, date = "2026-09-15"): Promise<string> {
    const { ids } = await u.invoices.settleInvoices(actor, { invoiceId, counterInvoiceId, amount, date, note: "Steuersatz berichtigt" });
    return ids[0]!;
  }

  /** Zahlung über das Geschäftskonto; Rückgabe: der Bankumsatz */
  async function zahle(invoiceId: string, amount: number, datum: string): Promise<string> {
    const transactionId = await umsatz(u, amount, datum);
    await u.bank.allocate(actor, { kind: "invoice", transactionId, invoiceId, amount });
    return transactionId;
  }

  async function voranmeldung(month: number, year = 2026) {
    const { computeVatFigures } = await import("../umsatzsteuer/index.ts");
    return computeVatFigures({ year, month });
  }

  async function kennzahlen(month: number, year?: number) {
    const { kz81, tax81, kz86, tax86 } = await voranmeldung(month, year);
    return { kz81, tax81, kz86, tax86 };
  }

  async function nichtFaellig() {
    const konten = ACCOUNTS[u.kr].ustNichtFaellig;
    return { 1900: await saldo(u, [konten[1900]]), 700: await saldo(u, [konten[700]]) };
  }

  /** Einnahmen der EÜR, nur Zeilen mit Betrag */
  async function einnahmen(year = 2026) {
    const euer = await u.reports.euerForYear(year);
    return Object.fromEntries(euer.einnahmen.filter((z) => z.amount !== 0).map((z) => [z.key, z.amount]));
  }

  /** Vereinnahmtes Entgelt 2026 nach § 19 Abs. 2 UStG */
  async function gesamtumsatz() {
    const { gesamtumsatzForYear } = await import("./gesamtumsatz.ts");
    return (await gesamtumsatzForYear(2026)).included;
  }

  /** Abweichungen, die der Abgleich im Journal nennt */
  async function genannt(year = 2026) {
    const { abgleichJahr, abweichungen } = await import("./abgleich.ts");
    const { zeilen } = await abgleichJahr(year, "2026-12-31");
    return abweichungen(zeilen).map(({ zeitraum, posten, journal, quelle }) => ({ zeitraum, posten, journal, quelle }));
  }

  return { beleg, rechnung, korrektur, verrechne, zahle, voranmeldung, kennzahlen, nichtFaellig, einnahmen, gesamtumsatz, genannt };
}
