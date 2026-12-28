import { describe, expect, it } from "vitest";
import { girocodePayload, leseGirocode } from "./girocode.ts";

const iban = "DE89370400440532013000";
const code = ["BCD", "002", "1", "SCT", "", "Müller", iban, "EUR12.3", "", "", "Rechnung 41"];
const bytes = (felder: string[]) => new TextEncoder().encode(felder.join("\n"));

describe("EPC069-12 aus dem QR-Code lesen", () => {
  it("liest die Ausgabe von Haben mit dem kleinsten Betrag", () => {
    const eingabe = { name: "Müller", iban, amount: 1, text: "Rechnung 41" };
    expect(leseGirocode(new TextEncoder().encode(girocodePayload(eingabe)!))).toEqual(eingabe);
  });

  it("liest 001 mit BIC, CRLF, ISO-8859-1 und strukturierter Referenz statt Freitext", () => {
    const daten = ["BCD", "001", "2", "SCT", "COBADEFFXXX", "Müller", iban, "EUR999999999.99", "GDDS", "RF18539007547034"];
    expect(leseGirocode(Buffer.from(daten.join("\r\n"), "latin1"))).toEqual({ name: "Müller", iban, amount: 99_999_999_999, text: "RF18539007547034" });
  });

  it("unterscheidet fehlende Beträge von null Euro und verwendet keinen Infotext als Verwendungszweck", () => {
    expect(leseGirocode(bytes(code.slice(0, 7)))).toEqual({ name: "Müller", iban, amount: null, text: "" });
    expect(leseGirocode(bytes([...code.slice(0, 10), "", "Nachricht"]))?.text).toBe("");
    expect(leseGirocode(bytes(code))?.amount).toBe(1230);
  });

  it.each([
    [0, "https://beispiel.de"],
    [1, "003"],
    [1, "001"],
    [2, "9"],
    [3, "SCTINST"],
    [4, "1"],
    [5, ""],
    [5, "a".repeat(71)],
    [6, "DE00370400440532013000"],
    [6, "CH9300762011623852957"],
    [7, "USD1"],
    [7, "EUR0"],
    [7, "EUR1.001"],
    [7, "EUR1,00"],
    [7, "EUR1000000000"],
    [7, "EUR-2"],
    [8, "LANGER"],
    [9, "Referenz"],
    [10, "a".repeat(141)],
    [10, "a\u0000b"],
    [10, "x\u202ey"],
  ] as const)("verwirft Feld %i mit %s", (nr, inhalt) => {
    expect(leseGirocode(bytes(code.with(nr, inhalt)))).toBeNull();
  });

  it("verwirft ein Trennzeichen nach dem letzten Feld und liest Haben-Codes ohne Verwendungszweck weiter", () => {
    for (const ende of ["\n", "\r\n"]) expect(leseGirocode(new TextEncoder().encode(code.join(ende) + ende))).toBeNull();
    const ohneZweck = { name: "Müller", iban, amount: 1, text: "" };
    expect(leseGirocode(new TextEncoder().encode(girocodePayload(ohneZweck)!))).toEqual(ohneZweck);
  });

  it("prüft die Bytezahl vor dem Dekodieren und ignoriert fremde Codes", () => {
    expect(leseGirocode(bytes(code.with(10, "€".repeat(100))))).toBeNull();
    expect(leseGirocode(bytes(["https://example.org"]))).toBeNull();
    expect(leseGirocode(bytes([...code, "Info", "zu viel"]))).toBeNull();
    expect(leseGirocode(Buffer.from(code.join("\n"), "latin1"))).toBeNull();
  });
});
