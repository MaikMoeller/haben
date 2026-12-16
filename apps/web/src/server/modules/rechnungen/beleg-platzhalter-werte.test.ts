import type { InvoiceDocument, QuoteDocument } from "@haben/dokumente";
import { describe, expect, it } from "vitest";
import { BELEG_PLATZHALTER } from "@haben/core";
import { angebotMitPlatzhaltern, rechnungMitPlatzhaltern, rechnungsWerte } from "./beleg-platzhalter.ts";

// Werte der Platzhalter in Einleitung und Hinweis (#1334), unabhängig von der Datenbank
const rechnung = (extra: Partial<InvoiceDocument> = {}) =>
  ({
    kind: "rechnung",
    number: "RE-2026-0042",
    issueDate: "2026-11-02",
    dueDate: "2026-11-16",
    currency: "EUR",
    language: "de",
    serviceFrom: "2026-10-01",
    serviceTo: "2026-10-31",
    seller: { name: "Mustermann Wartung", iban: "de89370400440532013000", bic: "COBADEFFXXX" },
    buyer: { name: "Hausverwaltung Musterhof GmbH" },
    totals: { net: 10_000, tax: 1_900, gross: 11_900 },
    ...extra,
  }) as InvoiceDocument;

/** Firmendaten ohne eigenen Satz unter der Summe (#1211) */
const vorgabe = { zahlungssatz: "", schlusssatzAngebot: "" };

describe("Platzhalter in Einleitung und Hinweis (#1334)", () => {
  it("hat für jeden angebotenen Platzhalter einen Wert", () => {
    expect(Object.keys(rechnungsWerte(rechnung())).sort()).toEqual(Object.keys(BELEG_PLATZHALTER).sort());
  });

  it("setzt Werte in Einleitung und Hinweis ein, IBAN in Vierergruppen; Unbekanntes und das übrige Blatt bleiben", () => {
    const doc = rechnungMitPlatzhaltern(rechnung({ intro: "{art} {nummer} vom {datum} für {kunde}", note: "IBAN {iban}, BIC {bic}, {gibtsnicht}" }), vorgabe);
    expect(doc.intro).toBe("Rechnung RE-2026-0042 vom 02.11.2026 für Hausverwaltung Musterhof GmbH");
    expect(doc.note).toBe("IBAN DE89 3704 0044 0532 0130 00, BIC COBADEFFXXX, {gibtsnicht}");
    expect(doc.number).toBe("RE-2026-0042");
  });

  it("{anrede} ist die Anrede der gewählten Person, ohne Person oder ohne Anrede „Guten Tag“ (#3129)", () => {
    const mit = rechnung({ buyer: { name: "Musterhof GmbH", ansprechpartner: { name: "Erika Muster", anrede: "Sehr geehrte Frau Muster" } } });
    expect(rechnungMitPlatzhaltern({ ...mit, intro: "{anrede}," }, vorgabe).intro).toBe("Sehr geehrte Frau Muster,");
    // Nie aus dem Namen abgeleitet
    expect(rechnungsWerte(rechnung({ buyer: { name: "Musterhof GmbH", ansprechpartner: { name: "Erika Muster" } } })).anrede).toBe("Guten Tag");
    expect(rechnungsWerte(rechnung()).anrede).toBe("Guten Tag");
  });

  it("nennt den Leistungszeitraum, ein einzelnes Leistungsdatum oder nichts", () => {
    expect(rechnungsWerte(rechnung()).leistungszeitraum).toBe("01.10.2026 – 31.10.2026");
    expect(rechnungsWerte(rechnung({ serviceTo: undefined })).leistungszeitraum).toBe("01.10.2026");
    expect(rechnungsWerte(rechnung({ serviceFrom: "2026-10-31" })).leistungszeitraum).toBe("31.10.2026");
    expect(rechnungsWerte(rechnung({ serviceFrom: undefined, serviceTo: undefined })).leistungszeitraum).toBe("");
  });

  it("formatiert nach Sprache und Währung der Rechnung; Schlussrechnung heißt so", () => {
    const en = rechnungsWerte(rechnung({ language: "en", currency: "USD", variant: "schluss" }));
    expect(en.art).toBe("Final invoice");
    expect(en.datum).toBe(rechnungsWerte(rechnung({ language: "en" })).datum);
    expect(en.betrag).toContain("USD");
    expect(rechnungsWerte(rechnung({ variant: "schluss" })).art).toBe("Schlussrechnung");
  });

  it("lässt IBAN und BIC ohne Bankkonto leer; ein Entwurf ohne Nummer zeigt ENTWURF", () => {
    const werte = rechnungsWerte(rechnung({ number: "", seller: { name: "Mustermann Wartung" } as InvoiceDocument["seller"] }));
    expect({ iban: werte.iban, bic: werte.bic, nummer: werte.nummer }).toEqual({ iban: "", bic: "", nummer: "ENTWURF" });
  });

  it("kennt beim Angebot {gueltig}, aber keine Fälligkeit", () => {
    const angebot = {
      ...rechnung({ intro: "{art} {nummer}, gültig bis {gueltig}{faellig}" }),
      validUntil: "2026-11-30",
    } as unknown as QuoteDocument;
    expect(angebotMitPlatzhaltern(angebot, vorgabe).intro).toBe("Angebot RE-2026-0042, gültig bis 30.11.2026");
  });
});

// Eigener Satz unter der Summe aus den Firmendaten (#1211): dieselben Platzhalter, nur auf Belegen in Deutsch
describe("Eigener Satz unter der Summe (#1211)", () => {
  const saetze = { zahlungssatz: "Bitte {betrag} bis {faellig} an {iban}, {gibtsnicht}.", schlusssatzAngebot: "Gilt bis {gueltig}{faellig}." };
  const angebot = (extra: Partial<InvoiceDocument> = {}) => ({ ...rechnung(extra), validUntil: "2026-11-30" }) as unknown as QuoteDocument;

  it("setzt die Werte in den Zahlungssatz und den Schlusssatz ein", () => {
    expect(rechnungMitPlatzhaltern(rechnung(), saetze).paymentText).toBe("Bitte 119,00\u00a0€ bis 16.11.2026 an DE89 3704 0044 0532 0130 00, {gibtsnicht}.");
    expect(angebotMitPlatzhaltern(angebot(), saetze).closingText).toBe("Gilt bis 30.11.2026.");
  });

  it("setzt ohne eigenen Satz und auf englischen Belegen keinen", () => {
    expect(rechnungMitPlatzhaltern(rechnung(), vorgabe)).not.toHaveProperty("paymentText");
    expect(angebotMitPlatzhaltern(angebot(), vorgabe)).not.toHaveProperty("closingText");
    expect(rechnungMitPlatzhaltern(rechnung({ language: "en" }), saetze)).not.toHaveProperty("paymentText");
    expect(angebotMitPlatzhaltern(angebot({ language: "en" }), saetze)).not.toHaveProperty("closingText");
  });

  it("nimmt die Vorgabe, wenn vom Satz nach dem Einsetzen nichts bleibt, etwa {gueltig} auf einer Rechnung", () => {
    expect(rechnungMitPlatzhaltern(rechnung(), { ...vorgabe, zahlungssatz: "{gueltig}" })).not.toHaveProperty("paymentText");
    expect(rechnungMitPlatzhaltern(rechnung(), { ...vorgabe, zahlungssatz: "{gueltig} {gueltig}" })).not.toHaveProperty("paymentText");
    expect(angebotMitPlatzhaltern(angebot(), { ...vorgabe, schlusssatzAngebot: "{faellig}" })).not.toHaveProperty("closingText");
  });

  it("hinterlässt bei leeren Werten keine doppelten Leerzeichen", () => {
    const ohneZeitraum = rechnung({ serviceFrom: undefined, serviceTo: undefined });
    expect(rechnungMitPlatzhaltern(ohneZeitraum, { ...vorgabe, zahlungssatz: "Leistung {leistungszeitraum} bis {faellig} zahlen." }).paymentText).toBe(
      "Leistung bis 16.11.2026 zahlen.",
    );
  });
});
