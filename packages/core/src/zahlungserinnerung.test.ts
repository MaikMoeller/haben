import { describe, expect, it } from "vitest";
import { ERINNERUNG_TAGE_VORGABE, type ErinnerungFakten, erinnerungFaellig, erinnerungHindernis, vomKundenGezahlt } from "./zahlungserinnerung.ts";

const HEUTE = "2026-10-15";
const FREI: ErinnerungFakten = {
  documentType: null,
  currency: "EUR",
  paymentMethod: "ueberweisung",
  abgetreten: false,
  gesperrtBis: null,
  empfaenger: "buchhaltung@nordwerk.example",
  umsaetzeBis: "2026-10-14",
  eingangWartet: false,
};
const hindernis = (fakten: Partial<ErinnerungFakten>) => erinnerungHindernis({ ...FREI, ...fakten }, HEUTE);

describe("Zahlungserinnerung vorbereiten (#4064)", () => {
  it("ist dran, sobald die eingestellten Tage nach der Fälligkeit um sind", () => {
    expect(ERINNERUNG_TAGE_VORGABE).toBe(7);
    expect(erinnerungFaellig("2026-10-09", 7, HEUTE)).toBe(false);
    expect(erinnerungFaellig("2026-10-08", 7, HEUTE)).toBe(true);
    expect(erinnerungFaellig("2026-10-14", 1, HEUTE)).toBe(true);
    expect(erinnerungFaellig("2026-10-15", 1, HEUTE)).toBe(false);
  });

  it("lässt eine Rechnung ohne Hindernis durch", () => {
    expect(hindernis({})).toBeNull();
  });

  it.each([
    ["wartende Zahlung", { eingangWartet: true }, /Zahlungseingang/],
    ["Ausnahme", { gesperrtBis: "2026-10-31" }, /31\.10\.2026/],
    ["Konto nicht im Bankabgleich", { umsaetzeBis: null }, /Bankabgleich/],
    ["Konto lange nicht abgerufen", { umsaetzeBis: "2026-10-11" }, /11\.10\.2026/],
    ["nie aus Haben gesendet", { empfaenger: null }, /nicht per E-Mail/],
    ["Fremdwährung", { currency: "USD" }, /USD/],
    ["abgetreten", { abgetreten: true }, /abgetreten/],
    ["Lastschrift", { paymentMethod: "lastschrift" as const }, /Lastschrift/],
    ["schon bezahlt ausgestellt", { paymentMethod: "bereits_bezahlt" as const }, /bereits bezahlt/],
  ])("hält an: %s", (_, fakten, grund) => {
    expect(hindernis(fakten)).toMatch(grund);
  });

  it("erkennt den Kunden an seiner IBAN oder an einem Wort seines Namens", () => {
    const kunde = { partyName: "Nordwerk Software GmbH", partyIbans: ["DE02 1203 0000 0000 2020 51"] };
    const vomKunden = (counterpartyName: string, counterpartyIban: string | null = null) => vomKundenGezahlt({ counterpartyName, counterpartyIban }, kunde);
    expect(vomKunden("NORDWERK SOFTWARE")).toBe(true);
    expect(vomKunden("Erika Beispiel", "de02120300000000202051")).toBe(true);
    expect(vomKunden("Rheinpixel GmbH", "DE89370400440532013000")).toBe(false);
    expect(vomKunden("")).toBe(false);
  });

  it.each([
    ["Grünwerk Möbel GmbH", "GRUENWERK MOEBEL GMBH"],
    ["Groß & Söhne", "GROSS U. SOEHNE"],
    ["Café René", "CAFE RENE"],
    ["XY AG", "XY AG"],
    ["Ö & Co. KG", "OE UND CO KG"],
  ])("erkennt %s auch als „%s“", (partyName, counterpartyName) => {
    expect(vomKundenGezahlt({ counterpartyName, counterpartyIban: null }, { partyName, partyIbans: [] })).toBe(true);
  });

  it.each([
    ["MK UG (haftungsbeschränkt)", "MK UG"],
    ["Yıldız GmbH", "YILDIZ GMBH"],
    ["Paweł Małek", "PAWEL MALEK"],
  ])("erkennt %s an der kürzeren oder einfacheren Schreibweise „%s“", (partyName, counterpartyName) => {
    expect(vomKundenGezahlt({ counterpartyName, counterpartyIban: null }, { partyName, partyIbans: [] })).toBe(true);
  });

  it.each([
    ["Nordwerk GbR", "Rheinpixel GbR"],
    ["Nordwerk UG (haftungsbeschränkt)", "Rheinpixel UG (haftungsbeschränkt)"],
    ["XY e.K.", "Rheinpixel Bau e.K."],
  ])("hält für %s nicht bei jedem Eingang derselben Rechtsform an („%s“)", (partyName, counterpartyName) => {
    expect(vomKundenGezahlt({ counterpartyName, counterpartyIban: null }, { partyName, partyIbans: [] })).toBe(false);
  });

  it("verwechselt Namen aus kurzen Wörtern nicht", () => {
    const gezahlt = (counterpartyName: string) => vomKundenGezahlt({ counterpartyName, counterpartyIban: null }, { partyName: "XY AG", partyIbans: [] });
    expect([gezahlt("AB AG"), gezahlt("AG"), gezahlt("")]).toEqual([false, false, false]);
  });

  it("nimmt Umsätze bis vor drei Tagen als aktuell", () => {
    expect(hindernis({ umsaetzeBis: "2026-10-12" })).toBeNull();
  });
});
