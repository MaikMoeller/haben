import { describe, expect, it } from "vitest";
import { formularFehler, ratenAus, summeText, teilungFehler, vorgabeAnzahl, zeilenAus, zeilenFehler } from "./-raten-formular.ts";

const HEUTE = "2026-10-15";

describe("Raten im Formular (#4065)", () => {
  it("teilt nach Anzahl oder Betrag und lehnt ab, was keine 2 bis 60 Raten ergibt", () => {
    expect(teilungFehler({ art: "anzahl", wert: "6" }, 240_000)).toBeNull();
    expect(teilungFehler({ art: "anzahl", wert: "1" }, 240_000)).toBe("Trag 2 bis 60 Raten ein.");
    expect(teilungFehler({ art: "anzahl", wert: "2,5" }, 240_000)).toBe("Trag 2 bis 60 Raten ein.");
    expect(teilungFehler({ art: "betrag", wert: "400" }, 240_000)).toBeNull();
    expect(teilungFehler({ art: "betrag", wert: "abc" }, 240_000)).toMatch(/Betrag/);
    expect(teilungFehler({ art: "betrag", wert: "2.400,00" }, 240_000)).toMatch(/kleiner als 2\.400,00/);
    expect(teilungFehler({ art: "betrag", wert: "10" }, 240_000)).toMatch(/mindestens 40,00/);
  });

  it("meldet fehlende, vergangene und verdrehte Termine und Beträge an ihrer Zeile", () => {
    const zeilen = zeilenAus([
      { dueDate: "2026-10-14", amount: 100 },
      { dueDate: "", amount: 100 },
      { dueDate: "2026-12-01", amount: 100 },
      { dueDate: "2026-12-01", amount: 0 },
    ]);
    const fehler = zeilenFehler(zeilen, HEUTE);
    const von = (i: number, feld: "termin" | "betrag") => fehler[`${feld}-${zeilen[i]!.key}`];
    expect(von(0, "termin")).toBe("Wähle einen Tag ab heute.");
    expect(von(1, "termin")).toBe("Wähle das Datum.");
    expect(von(2, "termin")).toBeNull();
    expect(von(3, "termin")).toBe("Wähle einen Tag nach dem 01.12.2026.");
    expect([0, 1, 2].map((i) => von(i, "betrag"))).toEqual([null, null, null]);
    expect(von(3, "betrag")).toMatch(/Betrag/);
  });

  it("hält das Speichern auf, solange Aufteilung, erster Termin oder Summe nicht stimmen", () => {
    const zeilen = zeilenAus([
      { dueDate: "2026-11-02", amount: 40_000 },
      { dueDate: "2026-12-01", amount: 40_000 },
    ]);
    const stand = { teilung: { art: "anzahl", wert: "2" }, ersterTermin: "2026-11-02", zeilen, open: 80_000, today: HEUTE } as const;
    const offen = (neu: object) => Object.entries(formularFehler({ ...stand, ...neu })).filter(([, fehler]) => fehler !== null);
    expect(offen({})).toEqual([]);
    // Die Zeilen stammen noch aus der letzten gültigen Angabe: Gespeichert würden sonst andere Raten als eingegeben
    expect(offen({ teilung: { art: "anzahl", wert: "100" } })).toEqual([["teilung", "Trag 2 bis 60 Raten ein."]]);
    expect(offen({ teilung: { art: "betrag", wert: "" } })).toEqual([["teilung", expect.stringMatching(/Betrag je Rate/)]]);
    expect(offen({ ersterTermin: "" })).toEqual([["ersterTermin", "Wähle das Datum."]]);
    expect(offen({ open: 90_000 })).toEqual([[`betrag-${zeilen[1]!.key}`, "Es fehlen noch 100,00\u00a0€ bis zum offenen Betrag."]]);
  });

  it("sagt bei einem Rest unter 60 Cent, dass jede Rate mindestens einen Cent braucht", () => {
    const anzahl = (wert: string) => ({ art: "anzahl", wert }) as const;
    expect(teilungFehler(anzahl("5"), 5)).toBeNull();
    expect(teilungFehler(anzahl("6"), 5)).toBe("Trag 2 bis 5 Raten ein, jede braucht mindestens einen Cent.");
    expect(teilungFehler(anzahl("3"), 2)).toBe("Trag 2 Raten ein, jede braucht mindestens einen Cent.");
    // Daraus entstehen keine Raten: Der Grund steht am Feld, ein Fehler an einer Rate hinge an keinem
    const fehler = formularFehler({ teilung: anzahl("6"), ersterTermin: "2026-11-02", zeilen: [], open: 5, today: HEUTE });
    expect(Object.entries(fehler).filter(([, text]) => text !== null)).toEqual([["teilung", expect.stringContaining("mindestens einen Cent")]]);
    expect([240_000, 5, 2].map(vorgabeAnzahl)).toEqual(["3", "3", "2"]);
  });

  it("sagt, wie viel in der Summe fehlt oder zu viel ist", () => {
    const zeilen = zeilenAus([
      { dueDate: "2026-11-01", amount: 40_000 },
      { dueDate: "2026-12-01", amount: 40_000 },
    ]);
    expect(summeText(zeilen, 80_000)).toBeNull();
    expect(summeText(zeilen, 90_000)).toBe("Es fehlen noch 100,00\u00a0€ bis zum offenen Betrag.");
    expect(summeText(zeilen, 70_000)).toBe("Das sind 100,00\u00a0€ mehr als offen.");
    expect(ratenAus(zeilen)).toEqual([
      { dueDate: "2026-11-01", amount: 40_000 },
      { dueDate: "2026-12-01", amount: 40_000 },
    ]);
  });
});
