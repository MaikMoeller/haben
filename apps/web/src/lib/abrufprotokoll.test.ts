import { describe, expect, it } from "vitest";
import { ERGEBNIS_LABEL, neueText } from "./abrufprotokoll.ts";

describe("Abrufprotokoll: Texte", () => {
  it("nennt neue Transaktionen im Singular und Plural", () => {
    expect(neueText("bank", 0, 0, 0)).toBe("Keine neuen Transaktionen");
    expect(neueText("bank", 1, 0, 0)).toBe("1 neue Transaktion");
    expect(neueText("amazon", 3, 0, 0)).toBe("3 neue Transaktionen");
  });

  it("nennt bei Wechselkursen neue und geänderte getrennt", () => {
    expect(neueText("wechselkurse", 0, 0, 0)).toBe("Keine neuen Kurse");
    expect(neueText("wechselkurse", 0, 2, 0)).toBe("2 neue Kurse");
    expect(neueText("wechselkurse", 0, 0, 1)).toBe("1 geänderter Kurs");
    expect(neueText("wechselkurse", 0, 3, 2)).toBe("3 neue Kurse, 2 geänderte Kurse");
  });

  it("beschriftet alle Ergebnisse", () => {
    expect(Object.values(ERGEBNIS_LABEL)).toEqual(["OK", "Nichts Neues", "Teilweise", "Fehlgeschlagen"]);
  });
});
