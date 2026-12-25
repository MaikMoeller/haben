import { describe, expect, it } from "vitest";
import { dateiAnzahl, auswahlText, rueckfrage } from "./lastschrift-auswahl.ts";

const wahl = (core: number, b2b = 0) => [
  ...Array.from({ length: core }, () => ({ scheme: "CORE" as const })),
  ...Array.from({ length: b2b }, () => ({ scheme: "B2B" as const })),
];

describe("Auswahlzeile unter Lastschriften (#2636)", () => {
  it("zählt die Dateien: CORE und B2B getrennt, je höchstens 500", () => {
    expect([wahl(0), wahl(500), wahl(501), wahl(1, 1), wahl(1_000, 501)].map(dateiAnzahl)).toEqual([0, 1, 2, 2, 4]);
  });

  it("nennt Anzahl und Summe, mehrere Dateien und Ausgeblendetes nur, wenn es sie gibt", () => {
    expect(auswahlText(wahl(1), 29_750, 0)).toMatch(/^1 ausgewählt · 297,50\s€$/);
    expect(auswahlText(wahl(1_000, 1), 100, 1_200)).toMatch(/^1\.001 ausgewählt · 1,00\s€ · 3 Dateien · 1\.200 ausgeblendet, nicht dabei$/);
  });
});

describe("Rückfrage vor dem Erzeugen (#4078)", () => {
  const konto = { name: "Girokonto", iban: "DE89370400440532013000" };

  it("nennt Anzahl, Summe, Konto und Zahl der Dateien", () => {
    const { title, confirmLabel, facts } = rueckfrage(wahl(1_000, 1), 123_450, konto);
    expect([title, confirmLabel]).toEqual(["3 Lastschriftdateien erzeugen?", "Dateien erzeugen"]);
    expect(facts.map((f) => [f.label, f.value.replace(/\s/g, " ")])).toEqual([
      ["Lastschriften", "1.001"],
      ["Summe", "1.234,50 €"],
      ["Konto", "Girokonto · DE89 3704 0044 0532 0130 00"],
      ["Dateien", "3"],
    ]);
  });

  it("hält die IBAN zusammen: umbrochen wird nur davor", () => {
    expect(rueckfrage(wahl(1), 100, konto).facts[2]!.value).toBe("Girokonto · DE89\u00a03704\u00a00044\u00a00532\u00a00130\u00a000");
  });

  it("spricht bei einer Datei in der Einzahl", () => {
    const { title, confirmLabel } = rueckfrage(wahl(1), 100, konto);
    expect([title, confirmLabel]).toEqual(["Lastschriftdatei erzeugen?", "Datei erzeugen"]);
  });

  it("nennt die Folgen in Ein- und Mehrzahl, auch bei der einzelnen Rechnung", () => {
    const eine = rueckfrage(wahl(1), 100, konto).consequences.join(" ");
    expect(eine).toContain("Haben lädt die Datei herunter");
    expect(eine).toContain("wenn du die Datei im Online-Banking hochlädst");
    expect(eine).toContain("Die Rechnung darin steht");
    const zwei = rueckfrage(wahl(1, 1), 200, konto).consequences.join(" ");
    expect(zwei).toContain("Haben lädt die Dateien herunter");
    expect(zwei).toContain("wenn du jede Datei im Online-Banking hochlädst");
    expect(zwei).toContain("Die Rechnungen darin stehen");
  });

  it("spricht bei mehreren Rechnungen in einer Datei von der Datei und den Rechnungen", () => {
    const text = rueckfrage(wahl(2), 200, konto).consequences.join(" ");
    expect(text).toContain("Haben lädt die Datei herunter");
    expect(text).toContain("Die Rechnungen darin stehen");
  });
});
