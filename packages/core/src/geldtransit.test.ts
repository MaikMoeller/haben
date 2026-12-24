import { describe, expect, it } from "vitest";
import { freieGegenbuchungFehler, istKartenausgleich, kartenausgleichGegenkonten } from "./geldtransit.ts";
import { type OwnAccount, suggestDirectBooking } from "./matching-direkt.ts";

/*
 * Ausgleich der Kreditkartenabrechnung als Geldtransit (#521): Keine Seite nennt eine Gegen-IBAN. Die Texte stammen aus
 * den Beispielen im Issue #521 (DKB-VISA: „Ausgleich Kreditkarte gem…“) und in #554 (American Express:
 * „ZAHLUNG/ÜBERWEISUNG ERHALTEN BESTEN DANK“).
 */

const konto = (id: string, purpose: OwnAccount["purpose"], iban: string | null = null): OwnAccount => ({ id, name: id, iban, purpose });

const giro = konto("giro", "geschaeft", "DE89370400440532013000");
const spar = konto("spar", "ruecklage", "DE02120300000000202051");
const karte = konto("karte", "kreditkarte");
const zweite = konto("zweite", "kreditkarte");
const privat = konto("privat", "privat", "DE02500105170137075030");
const paypal: OwnAccount = { ...konto("paypal", "zahlungsdienstleister"), provider: "paypal" };
const konten = [giro, spar, karte, zweite, privat, paypal];

const tx = (amount: number, purpose: string, extra: { counterpartyName?: string; counterpartyIban?: string | null } = {}) => ({
  amount,
  purpose,
  counterpartyName: "",
  counterpartyIban: null,
  bookingDate: "2026-01-05",
  ...extra,
});

describe("Vorschlag zum Kartenausgleich (#521)", () => {
  for (const zweck of ["Ausgleich Kreditkarte gem. Abrechnung v. 22.12.", "ZAHLUNG/ÜBERWEISUNG ERHALTEN BESTEN DANK", "KREDITKARTENAUSGLEICH"]) {
    it(`Eingang auf der Karte „${zweck}“ ist Geldtransit, nur mit Gegenbuchung`, () => {
      expect(suggestDirectBooking(tx(119_00, zweck), karte, konten)).toMatchObject({ kind: "geldtransit", requiresCounterpart: true, kartenausgleich: true });
    });
  }

  it("Abbuchung auf dem Bankkonto, die die Kreditkarte nennt, ist Geldtransit, nur mit Gegenbuchung", () => {
    for (const zweck of ["Ausgleich Kreditkarte gem. Abrechnung", "Kreditkartenabrechnung Dezember"]) {
      expect(suggestDirectBooking(tx(-119_00, zweck), giro, konten)).toMatchObject({ kind: "geldtransit", requiresCounterpart: true, kartenausgleich: true });
    }
  });

  it("schlägt nichts vor bei Gutschrift eines Händlers, Ausgabe mit der Karte, Bankumsatz ohne Bezug oder ohne Karte", () => {
    expect(suggestDirectBooking(tx(119_00, "Erstattung Telefonladen"), karte, konten)).toBeNull();
    expect(suggestDirectBooking(tx(-119_00, "Ausgleich Kreditkarte"), karte, konten)).toBeNull();
    expect(suggestDirectBooking(tx(-119_00, "Telefonrechnung"), giro, konten)).toBeNull();
    expect(suggestDirectBooking(tx(119_00, "Ausgleich Kreditkarte"), giro, konten)).toBeNull();
    expect(suggestDirectBooking(tx(-119_00, "Ausgleich Kreditkarte"), giro, [giro, spar])).toBeNull();
    expect(suggestDirectBooking(tx(-119_00, "Ausgleich Kreditkarte"), privat, konten)).toBeNull();
  });

  it("nennt das eigene Gegenkonto die IBAN, gilt weiter der Übertrag zu diesem Konto", () => {
    const vorschlag = suggestDirectBooking(tx(-119_00, "Kreditkarte", { counterpartyIban: spar.iban }), giro, konten);
    expect(vorschlag).toMatchObject({ kind: "geldtransit", counterAccountId: "spar" });
    expect(vorschlag?.kartenausgleich).toBeUndefined();
  });

  it("sucht die Gegenbuchung von der Karte auf den Bankkonten, vom Bankkonto auf den Karten", () => {
    const vonKarte = kartenausgleichGegenkonten(karte, konten);
    expect(vonKarte.konten).toEqual(["giro", "spar"]);
    expect(vonKarte.passt({ counterpartyName: "DKB", purpose: "Ausgleich Kreditkarte" })).toBe(true);
    expect(vonKarte.passt({ counterpartyName: "DKB", purpose: "Miete" })).toBe(false);
    const vonBank = kartenausgleichGegenkonten(giro, konten);
    expect(vonBank.konten).toEqual(["karte", "zweite"]);
    expect(vonBank.passt({ purpose: "Ausgleich Kreditkarte gem. Abrechnung" })).toBe(true);
    expect(vonBank.passt({ purpose: "Erstattung Telefonladen" })).toBe(false);
  });

  it("erkennt den Übertrag auf ein anderes eigenes Konto auch an einer formatierten IBAN", () => {
    const formatiert = { ...spar, iban: "de02 1203 0000 0000 2020 51" };
    const vonKarte = kartenausgleichGegenkonten(karte, [giro, formatiert, karte]);
    expect(vonKarte.passt({ purpose: "Kreditkarte", counterpartyIban: spar.iban })).toBe(false);
  });

  it("von der Karte aus ist ein Übertrag, der ein anderes eigenes Konto nennt, nicht die Gegenbuchung", () => {
    const { passt } = kartenausgleichGegenkonten(karte, konten);
    expect(passt({ purpose: "Rücklage Kreditkarte", counterpartyIban: spar.iban })).toBe(false);
    // Die IBAN des Kartenherausgebers ist kein eigenes Konto
    expect(passt({ purpose: "Ausgleich Kreditkarte", counterpartyIban: "DE12500105170648489890" })).toBe(true);
  });
});

describe("Regeln für das Paar (#521)", () => {
  const seite = (kontoZweck: OwnAccount["purpose"], amount: number, text = "", dienstleister = false) => ({
    bankAccountId: kontoZweck,
    bookingDate: "2026-01-05",
    amount,
    open: amount,
    dienstleister,
    kontoZweck,
    counterpartyName: "",
    text,
  });
  const eingang = seite("kreditkarte", 119_00, "Ausgleich Kreditkarte");
  const abbuchung = seite("geschaeft", -119_00, "Kreditkartenabrechnung");

  it("Kartenausgleich braucht den Eingang auf der Karte, die Abbuchung vom Bankkonto und auf beiden Seiten den passenden Text", () => {
    expect(istKartenausgleich(eingang, abbuchung)).toBe(true);
    expect(istKartenausgleich(abbuchung, eingang)).toBe(true);
    expect(istKartenausgleich(eingang, { ...abbuchung, bookingDate: "2026-01-10" })).toBe(true);
    expect(istKartenausgleich(eingang, { ...abbuchung, bookingDate: "2026-01-11" })).toBe(false);
    expect(istKartenausgleich({ ...eingang, text: "Erstattung" }, abbuchung)).toBe(false);
    expect(istKartenausgleich(eingang, { ...abbuchung, text: "Miete" })).toBe(false);
    expect(istKartenausgleich({ ...eingang, amount: -119_00 }, { ...abbuchung, amount: 119_00 })).toBe(false);
    expect(istKartenausgleich(eingang, { ...abbuchung, kontoZweck: "privat" })).toBe(false);
    expect(istKartenausgleich(eingang, { ...abbuchung, kontoZweck: "kreditkarte" })).toBe(false);
    expect(istKartenausgleich(eingang, { ...abbuchung, dienstleister: true, kontoZweck: "zahlungsdienstleister" })).toBe(false);
  });

  it("die freie Wahl gilt auch zwischen Eingang auf der Karte und Abbuchung vom Bankkonto, ohne Text", () => {
    const ohneText = [eingang, abbuchung].map((s) => ({ ...s, text: "" }));
    expect(freieGegenbuchungFehler(ohneText[0]!, ohneText[1]!)).toBeNull();
    expect(freieGegenbuchungFehler(abbuchung, eingang)).toBeNull();
    // Guthaben zurück aufs Bankkonto, Privatkonto und zwei Karten bleiben ohne freie Wahl
    expect(freieGegenbuchungFehler(seite("kreditkarte", -119_00), seite("geschaeft", 119_00))).not.toBeNull();
    expect(freieGegenbuchungFehler(eingang, seite("privat", -119_00))).not.toBeNull();
    expect(freieGegenbuchungFehler(eingang, { ...seite("kreditkarte", -119_00), bankAccountId: "zweite" })).not.toBeNull();
    expect(freieGegenbuchungFehler(seite("geschaeft", 119_00), seite("ruecklage", -119_00))).not.toBeNull();
  });
});
