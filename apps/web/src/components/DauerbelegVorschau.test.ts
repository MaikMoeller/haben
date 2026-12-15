import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DauerbelegState } from "./DauerbelegTeile.tsx";
import { DauerbelegVorschau } from "./DauerbelegVorschau.tsx";

/* Vorschau „Nächster Beleg“ im Formular des Dauerbelegs (#2855), wie „Nächste Rechnung“ bei wiederkehrenden Rechnungen */

const html = (felder: Pick<DauerbelegState, "nextDate" | "reference" | "note">, gross = 30_000, termine: string[] = []) =>
  renderToStaticMarkup(createElement(() => DauerbelegVorschau({ v: felder as DauerbelegState, gross, termine })));

describe("DauerbelegVorschau", () => {
  it("zeigt Rechnungsnummer und Notiz mit den Platzhaltern zum nächsten Termin", () => {
    const text = html({ nextDate: "2027-03-10", reference: "ESt-VZ {quartal} {jahr}", note: "Vorauszahlung {zeitraum}" });
    expect(text).toContain("Nächster Beleg");
    expect(text).toContain("Am 10.03.2027");
    expect(text).toContain("Rechnungsnummer: ESt-VZ Q1 2027");
    expect(text).toContain("Notiz: Vorauszahlung März 2027");
  });

  it("ohne Rechnungsnummer und Notiz nur Termin und Betrag", () => {
    const text = html({ nextDate: "2027-03-10", reference: " ", note: "" });
    expect(text).toContain("Am 10.03.2027");
    expect(text).not.toContain("Rechnungsnummer");
    expect(text).not.toContain("<ul");
  });

  it("nennt die Termine nach dem nächsten", () => {
    const text = html({ nextDate: "2027-03-10", reference: "", note: "" }, 30_000, ["2027-03-10", "2027-04-10", "2027-05-10"]);
    expect(text).toContain("Danach am 10.04.2027 und 10.05.2027.");
    expect(html({ nextDate: "2027-03-10", reference: "", note: "" }, 30_000, ["2027-03-10"])).not.toContain("Danach");
  });

  it("ohne Termin keine Vorschau", () => {
    expect(html({ nextDate: "", reference: "ESt-VZ {quartal}", note: "" })).toBe("");
  });
});

describe("Nächster Beleg ohne Betrag (#355)", () => {
  it("nennt nur den Tag, solange kein Betrag eingetragen ist", () => {
    const text = html({ nextDate: "2026-09-01", reference: "", note: "" }, 0);
    expect(text).toContain("Am 01.09.2026");
    expect(text).not.toContain("0,00");
  });
});
