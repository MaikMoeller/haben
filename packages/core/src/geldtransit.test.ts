import { describe, expect, it } from "vitest";
import { freieGegenbuchungFehler, istKartenausgleich, kartenausgleichGegenkonten } from "./geldtransit.ts";
import { type OwnAccount, suggestDirectBooking } from "./matching-direkt.ts";

/*
 * Ausgleich der Kreditkartenabrechnung als Geldtransit (#521): Keine Seite nennt eine Gegen-IBAN. Die Texte stammen aus
 * den Beispielen im Issue #521 (DKB-VISA: „Ausgleich Kreditkarte gem…“, auf dem Bankkonto „KREDITKARTENABRECHNUNG VISA
 * -ABR. …“; Grenke Bank: „MASTERCARD Abrechnung …“) und in #554 (American Express: „ZAHLUNG/ÜBERWEISUNG ERHALTEN BESTEN
 * DANK“).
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

  it.each([
    "KREDITKARTENABRECHNUNG VISA -ABR. 499898XXXXXX1234",
    "MASTERCARD Abrechnung ERIKA BEISPIEL",
    "Mastercard-Abrechnung 12/2026",
    "mastercard  abrechnung",
    "VISA ABRECHNUNG ERIKA BEISPIEL",
    "  MASTERCARD Abrechnung MAX BEISPIEL",
    "American Express Abrechnung ERIKA BEISPIEL",
    "AMERICAN EXPRESS  ABRECHNUNG 12/2026",
    "American  Express Abrechnung 12/2026",
    "Amex-Abrechnung 12/2026",
  ])("Abbuchung „%s“ gleicht die Karte aus", (zweck) => {
    expect(suggestDirectBooking(tx(-119_00, zweck), giro, konten)).toMatchObject({ kind: "geldtransit", requiresCounterpart: true, kartenausgleich: true });
    expect(suggestDirectBooking(tx(-119_00, zweck, { counterpartyName: "Beispielbank AG" }), giro, konten)).toMatchObject({ kartenausgleich: true });
    // Von der Karte aus sucht Haben die Abbuchung mit demselben Muster
    expect(kartenausgleichGegenkonten(karte, konten).passt({ purpose: zweck })).toBe(true);
    // Der Text kann auch in der Gegenpartei stehen
    expect(suggestDirectBooking(tx(-119_00, "", { counterpartyName: zweck }), giro, konten)).toMatchObject({ kartenausgleich: true });
  });

  it.each([
    ["Kartenzahlung im Laden", "MASTERCARD Supermarkt Beispiel Musterstadt 04.01. 12:31"],
    ["Kartenzahlung im Laden", "VISA Tankstelle Beispiel EUR 119,00"],
    ["Kartenzahlung im Laden", "Restaurant Beispiel AMEX 04.01. 19:12"],
    ["Kartenzahlung im Laden", "AMEX Restaurant Beispiel Musterstadt"],
    ["Jahresgebühr", "American Express Mitgliedsbeitrag 2026"],
    ["Gebühr je Abrechnung", "American Express Abrechnungsgebühr"],
    ["Marke mit Zusatz im Wort", "Amexco Abrechnung 4711"],
    ["Marke unvollständig", "American Abrechnung 4711"],
    ["Marke erst im Text", "Reisekosten American Express Abrechnung folgt"],
    ["Kauf mit der Debitkarte", "NR XXXX 4453 KAUFUMSATZ 27.11. Musterstadt DEEUR 119,00"],
    ["Abrechnung des Stromanbieters", "Abrechnung Strom 2026 Vertrag 4711"],
    ["Abrechnung, Kartenmarke weiter hinten", "Abrechnung 4711, zahlbar auch mit Mastercard oder VISA"],
    ["Kartenmarke, Abrechnung weiter hinten", "MASTERCARD Jahresgebühr laut Abrechnung"],
    ["Gebühr je Abrechnung", "VISA Abrechnungsgebühr"],
    ["Wort endet auf Visa", "Reisevisa Abrechnung 4711"],
    ["Visum", "E-Visa Abrechnung 4711"],
    ["Visum", "Indien-Visa Abrechnung"],
    ["Marke erst im Text", "Ihr Einkauf Visa Abrechnung folgt per Post"],
    ["Marke erst im Text", "Händlerentgelt MASTERCARD Abrechnung 11/2026"],
    ["Lastschrift", "Kundennummer 4711 Rechnung Oktober"],
    ["Gehalt", "Lohn/Gehalt Dezember 2026 Abrechnung 12/2026"],
    ["Finanzamt", "St.-Nr. 123/456/78901 UStVA 11/2026"],
    ["PayPal", "PayPal Europe S.a.r.l. Ihr Einkauf bei Beispielshop"],
    ["Kontoführung", "Abschluss per 31.12.2026"],
  ])("%s ist kein Kartenausgleich: „%s“", (_fall, zweck) => {
    expect(suggestDirectBooking(tx(-119_00, zweck), giro, konten)?.kartenausgleich).toBeUndefined();
    expect(kartenausgleichGegenkonten(karte, konten).passt({ purpose: zweck })).toBe(false);
  });

  it("Kartenmarke am Ende der Gegenpartei und „Abrechnung“ am Anfang des Zwecks gehören nicht zusammen", () => {
    expect(suggestDirectBooking(tx(-119_00, "Abrechnung 4711", { counterpartyName: "Beratung Visa" }), giro, konten)).toBeNull();
  });

  it("die Kartenmarke auf dem Bankkonto zählt nur bei einem Ausgang und nur mit eigener Karte", () => {
    expect(suggestDirectBooking(tx(119_00, "MASTERCARD Abrechnung ERIKA BEISPIEL"), giro, konten)).toBeNull();
    expect(suggestDirectBooking(tx(-119_00, "MASTERCARD Abrechnung ERIKA BEISPIEL"), giro, [giro, spar])).toBeNull();
    // Auf der Karte selbst ist es kein Eingang aus dem Ausgleich
    expect(suggestDirectBooking(tx(119_00, "MASTERCARD Abrechnung ERIKA BEISPIEL"), karte, konten)).toBeNull();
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
