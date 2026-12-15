import { describe, expect, it } from "vitest";
import { faelligeBelege, faelligeUebersicht, knopfText, rueckfrageAngaben, type FaelligeVorlage } from "./-faellige.ts";

const monatlich = (nextDate: string, status: FaelligeVorlage["status"] = "aktiv", endDate: string | null = null): FaelligeVorlage => ({
  nextDate,
  recurrence: "P1M",
  anchorDay: Number(nextDate.slice(8, 10)),
  endDate,
  status,
});

describe("Beschriftung „fällige jetzt anlegen“ nennt die Belege, nicht die Vorlagen (#3094)", () => {
  it("fünf fällige Termine: der Knopf nennt 5", () => {
    const anzahl = faelligeBelege([monatlich("2026-08-01")], "2026-12-13");
    expect(anzahl).toBe(5);
    expect(knopfText(anzahl)).toBe("5 fällige Belege jetzt anlegen");
  });

  it("ein Dauerbeleg seit dreizehn Monaten sind dreizehn Belege", () => {
    expect(knopfText(faelligeBelege([monatlich("2025-12-01")], "2026-12-13"))).toBe("13 fällige Belege jetzt anlegen");
  });

  it("ein einzelner fälliger Termin steht in der Einzahl", () => {
    expect(knopfText(faelligeBelege([monatlich("2026-12-01")], "2026-12-13"))).toBe("1 fälligen Beleg jetzt anlegen");
  });

  it("pausiert und beendet legen nichts an, auch wenn ihr Termin zurückliegt", () => {
    expect(faelligeBelege([monatlich("2025-12-01", "pausiert"), monatlich("2025-12-01", "beendet")], "2026-12-13")).toBe(0);
  });

  it("mehrere Vorlagen: summiert die Belege", () => {
    expect(faelligeBelege([monatlich("2026-12-01"), monatlich("2026-11-01")], "2026-12-13")).toBe(3);
  });

  it("das Enddatum begrenzt die Nachbuchung wie der Lauf", () => {
    expect(faelligeBelege([monatlich("2025-12-01", "aktiv", "2026-01-31")], "2026-12-13")).toBe(2);
  });
});

describe("Übersicht und Rückfrage vor dem Lauf (#3094)", () => {
  it("nennt Zahl der Belege, betroffene Vorlagen und ersten und letzten Termin", () => {
    const uebersicht = faelligeUebersicht([monatlich("2025-12-01"), monatlich("2026-12-01")], "2026-12-13");
    expect(uebersicht).toEqual({ belege: 14, vorlagen: 2, erster: "2025-12-01", letzter: "2026-12-01" });
    expect(rueckfrageAngaben(uebersicht)).toEqual({
      titel: "14 fällige Belege jetzt anlegen?",
      aktion: "Belege anlegen",
      facts: [
        { label: "Belege", value: "14" },
        { label: "Betroffene Vorlagen", value: "2" },
        { label: "Erster Termin", value: "01.12.2025" },
        { label: "Letzter Termin", value: "01.12.2026" },
      ],
      text: "Haben legt 14 Belege aus 2 Vorlagen mit ihrem Datum als „Zu prüfen“ an. Gebucht wird erst, wenn du die Belege prüfst. „Abbrechen“ legt nichts an.",
    });
  });

  it("pausierte Vorlagen zählen nicht als betroffen und verschieben keinen Termin", () => {
    const uebersicht = faelligeUebersicht([monatlich("2025-12-01"), monatlich("2020-01-01", "pausiert")], "2026-12-13");
    expect(uebersicht).toEqual({ belege: 13, vorlagen: 1, erster: "2025-12-01", letzter: "2026-12-01" });
    expect(rueckfrageAngaben(uebersicht)?.text).toContain("13 Belege aus 1 Vorlage");
  });

  it("ein einzelner Termin steht in der Einzahl", () => {
    const angaben = rueckfrageAngaben(faelligeUebersicht([monatlich("2026-12-01")], "2026-12-13"));
    expect(angaben?.titel).toBe("1 fälligen Beleg jetzt anlegen?");
    expect(angaben?.aktion).toBe("Beleg anlegen");
    expect(angaben?.facts).toEqual([
      { label: "Belege", value: "1" },
      { label: "Betroffene Vorlagen", value: "1" },
      { label: "Erster Termin", value: "01.12.2026" },
      { label: "Letzter Termin", value: "01.12.2026" },
    ]);
    expect(angaben?.text).toBe(
      "Haben legt 1 Beleg aus 1 Vorlage mit seinem Datum als „Zu prüfen“ an. Gebucht wird erst, wenn du den Beleg prüfst. „Abbrechen“ legt nichts an.",
    );
  });

  it("nichts fällig: keine Rückfrage", () => {
    const uebersicht = faelligeUebersicht([monatlich("2026-12-20"), monatlich("2025-12-01", "pausiert")], "2026-12-13");
    expect(uebersicht).toEqual({ belege: 0, vorlagen: 0, erster: null, letzter: null });
    expect(rueckfrageAngaben(uebersicht)).toBeNull();
  });
});
