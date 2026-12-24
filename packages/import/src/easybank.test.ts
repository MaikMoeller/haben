import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { EASYBANK_TEST_IBAN, easybankDatei, easybankUmsatz } from "./easybank-testdatei.ts";
import { detectStatementFormat, parseStatement } from "./parse.ts";

const lesen = (datei: Uint8Array) => parseStatement(datei, "Umsätze.xlsx");
const fixture = () => new Uint8Array(readFileSync(new URL("../test-fixtures/easybank/umsaetze.xlsx", import.meta.url)));

describe("easybank-Kreditkarte (Excel, #3864)", () => {
  it("erkennt die Datei am Inhalt und liest Konto, Stand und Umsätze", () => {
    expect(detectStatementFormat(fixture())).toBe("easybank-xlsx");
    const auszug = lesen(fixture());
    expect(auszug).toMatchObject({
      format: "easybank-xlsx",
      accountIban: EASYBANK_TEST_IBAN,
      accountName: "easybank Kreditkarte Test",
      currency: "EUR",
      periodFrom: "2026-11-29",
      periodTo: "2026-12-23",
      warnings: ["1 vorgemerkter Umsatz wurde übersprungen."],
    });
    expect(auszug.transactions.map((t) => t.amount)).toEqual([-117_30, 300_00, -21_42, 3_42]);
    expect(auszug.openingBalance).toBeUndefined();
  });

  // Beispiel aus dem Issue: Rahmen 5.000,00 €, verfügbar 4.200,00 €, vorgemerkt −50,00 € → Stand −800,00 €, ohne Vormerkung −750,00 €
  it("nimmt als Endsaldo den Stand ohne die vorgemerkten Umsätze", () => {
    expect(lesen(easybankDatei()).closingBalance).toBe(-750_00);
  });

  it("rechnet auch eine vorgemerkte Gutschrift heraus", () => {
    const datei = easybankDatei({ umsaetze: [easybankUmsatz({ betrag: "+3,42 €", status: "vorgemerkt", buchungsdatum: "" })] });
    const auszug = lesen(datei);
    expect(auszug.closingBalance).toBe(-803_42);
    expect(auszug.transactions).toEqual([]);
    expect([auszug.periodFrom, auszug.periodTo]).toEqual([undefined, "2026-12-23"]);
  });

  // Neben „vorgemerkt“ gibt es „noch nicht abgerechnet“, dann schon mit Buchungsdatum
  it("behandelt „noch nicht abgerechnet“ wie vorgemerkt, auch mit Buchungsdatum", () => {
    const datei = easybankDatei({ umsaetze: [easybankUmsatz({ betrag: "-50,00 €", status: "noch nicht abgerechnet" })] });
    const auszug = lesen(datei);
    expect(auszug.transactions).toEqual([]);
    expect(auszug.closingBalance).toBe(-750_00);
    expect(auszug.warnings).toEqual(["1 vorgemerkter Umsatz wurde übersprungen."]);
  });

  // Die erste Spalte „Buchungsdatum“ ist das Belegdatum: Es gilt, nicht der Tag, an dem die Bank bucht
  it("nimmt die erste Spalte „Buchungsdatum“ als Buchungsdatum und Wertstellung", () => {
    const auszug = lesen(easybankDatei());
    const [erster] = auszug.transactions;
    expect([erster!.bookingDate, erster!.valueDate, auszug.periodFrom]).toEqual(["2026-11-29", "2026-11-29", "2026-11-29"]);
  });

  it("bucht in Euro und nennt bei fremder Währung den Originalbetrag im Verwendungszweck", () => {
    const [fremd, , euro] = lesen(easybankDatei()).transactions;
    expect(fremd).toMatchObject({
      amount: -117_30,
      currency: "EUR",
      counterpartyName: "Musterhandel",
      purpose: "WWW.MUSTERHANDEL.EXAMPLE LONDON GBR · Originalbetrag -129,00 USD",
      type: "Belastung",
    });
    expect(euro!.purpose).toBe("SOFTWAREHAUS*ABO BERLIN DEU");
  });

  it("nimmt ohne „Details“ die Beschreibung als Verwendungszweck", () => {
    const [umsatz] = lesen(easybankDatei({ umsaetze: [easybankUmsatz({ details: "" })] })).transactions;
    expect(umsatz!.purpose).toBe("Softwarehaus");
  });

  it("übernimmt nur eine Referenz aus einer Textzelle: Zahlenzellen haben Stellen verloren", () => {
    expect(lesen(easybankDatei()).transactions.map((t) => t.bankReference)).toEqual([undefined, "TEST0000000000000000001", undefined, undefined]);
  });

  it.each([
    ["23 Mär 26", "2026-03-23"],
    ["1 Mrz 2026", "2026-03-01"],
    ["05 Mai 26", "2026-05-05"],
    ["30 Sept. 26", "2026-09-30"],
  ])("liest den Stand „%s“", (stand, datum) => {
    expect(lesen(easybankDatei({ felder: { Stand: stand }, umsaetze: [] })).periodTo).toBe(datum);
  });

  it.each<[string, Uint8Array, RegExp]>([
    ["unbekanntem Monat", easybankDatei({ felder: { Stand: "23 Dec 26" } }), /Ungültiges Datum „23 Dec 26“/],
    ["unmöglichem Datum", easybankDatei({ felder: { Stand: "31 Nov 26" } }), /Ungültiges Datum/],
    ["unbekanntem Status", easybankDatei({ umsaetze: [easybankUmsatz({ status: "storniert" })] }), /Unbekannter Status „storniert“ \(Zeile 14\)/],
    ["Betrag als Zahlenzelle", easybankDatei({ felder: { Kreditrahmen: 5000 } }), /Ungültiger Betrag „5000“/],
    ["abgerechnetem Umsatz ohne Belegdatum", easybankDatei({ umsaetze: [easybankUmsatz({ belegdatum: "" })] }), /Ungültiges Datum/],
    ["fehlender IBAN", easybankDatei({ felder: { IBAN: "" } }), /keine gültige IBAN/],
  ])("lehnt die Datei bei %s ab", (_fall, datei, meldung) => {
    expect(detectStatementFormat(datei)).toBe("easybank-xlsx");
    expect(() => lesen(datei)).toThrow(meldung);
  });

  it.each([
    ["fremde Excel-Datei", zipSync({ "xl/workbook.xml": strToU8("<workbook/>") })],
    ["ZIP ohne Tabelle", zipSync({ "liesmich.txt": strToU8("hallo") })],
    ["kaputtes ZIP", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])],
  ])("lehnt ab: %s", (_fall, datei) => {
    expect(detectStatementFormat(datei)).toBeNull();
    expect(() => lesen(datei)).toThrow("Diese Excel- oder ZIP-Datei kennt Haben nicht.");
  });

  // Viele Zellen zeigen auf dieselbe geteilte Zeichenkette: wenige KB Datei, sonst viele MB in der Datenbank (Sicherheitsreview #3882)
  it.each<[string, Uint8Array, RegExp]>([
    ["überlangem Text", easybankDatei({ umsaetze: [easybankUmsatz({ details: "x".repeat(1001) })] }), /längeren Text als 1000 Zeichen/],
    ["zu vielen Zeilen", easybankDatei({ umsaetze: Array.from({ length: 5001 }, () => easybankUmsatz()) }), /mehr als 5000 Zeilen/],
  ])("lehnt die Datei bei %s ab", (_fall, datei, meldung) => {
    expect(() => lesen(datei)).toThrow(meldung);
  });

  it("trennt in der Meldung einer unbekannten CSV CAMT.053 und die Excel-Datei durch ein Komma", () => {
    expect(() => parseStatement(new TextEncoder().encode("a;b\n1;2\n"), "x.csv")).toThrow("CAMT.053 (XML), die Excel-Datei");
  });

  it("entpackt höchstens 4 MiB, ein Kartenexport ist viel kleiner", () => {
    const gross = zipSync({ "xl/worksheets/sheet1.xml": new Uint8Array(5 * 1024 * 1024) }, { level: 9 });
    expect(() => lesen(gross)).toThrow(/entpackt viel größer/);
  });

  it("entpackt keine Datei, die viel größer ist als gepackt", () => {
    const bombe = zipSync({ "xl/worksheets/sheet1.xml": new Uint8Array(70 * 1024 * 1024) }, { level: 9 });
    expect(detectStatementFormat(bombe)).toBeNull();
    expect(() => lesen(bombe)).toThrow(/entpackt viel größer/);
  });
});
