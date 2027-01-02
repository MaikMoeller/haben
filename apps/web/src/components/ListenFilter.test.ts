import { describe, expect, it } from "vitest";
import { z } from "zod/mini";
import { entwurfNachAdresse, grenzeText, zaehlerHoechstens, zaehlerText } from "./ListenFilter.tsx";
import { textInAdresse } from "../lib/text-in-adresse.ts";

describe("Zähler rechts in der Filterleiste (#1974)", () => {
  const buchungen = ["Buchung", "Buchungen"] as const;

  it("nennt ohne Filter die Zahl der Einträge", () => {
    expect(zaehlerText(9, 9, buchungen)).toBe("9 Buchungen");
    expect(zaehlerText(1, 1, buchungen)).toBe("1 Buchung");
  });

  it("nennt mit Filter, wie viele von allen passen", () => {
    expect(zaehlerText(3, 9, buchungen)).toBe("3 von 9 Buchungen");
    expect(zaehlerText(0, 9, buchungen)).toBe("0 von 9 Buchungen");
  });

  it("nimmt nach „von“ den Dativ, wo er anders lautet", () => {
    const belege = ["Beleg", "Belege", "Belegen"] as const;
    expect(zaehlerText(6, 6, belege)).toBe("6 Belege");
    expect(zaehlerText(1, 6, belege)).toBe("1 von 6 Belegen");
    expect(zaehlerText(0, 1, belege)).toBe("0 von 1 Beleg");
  });

  it("schreibt große Zahlen mit Tausenderpunkt", () => {
    expect(zaehlerText(1234, 1234, buchungen)).toBe("1.234 Buchungen");
    expect(zaehlerText(12, 1234, buchungen)).toBe("12 von 1.234 Buchungen");
  });

  it("kennt den längsten Text einer Liste, kein anderer Zähler braucht mehr Platz", () => {
    const belege = ["Beleg", "Belege", "Belegen"] as const;
    expect(zaehlerHoechstens(1234, belege)).toBe("1.234 von 1.234 Belegen");
    for (const gesamt of [1, 9, 1234])
      for (const gezeigt of [0, 1, gesamt]) expect(zaehlerText(gezeigt, gesamt, belege).length).toBeLessThanOrEqual(zaehlerHoechstens(gesamt, belege).length);
  });

  it("nimmt nach „von“ auch bei Umsätzen den Dativ", () => {
    const umsaetze = ["Umsatz", "Umsätze", "Umsätzen"] as const;
    expect(zaehlerText(10, 10, umsaetze)).toBe("10 Umsätze");
    expect(zaehlerText(3, 10, umsaetze)).toBe("3 von 10 Umsätzen");
    expect(zaehlerText(0, 1, umsaetze)).toBe("0 von 1 Umsatz");
  });
});

describe("Grenze der Liste (#1974, wie die Belegliste in #2118)", () => {
  const umsaetze = ["Umsatz", "Umsätze", "Umsätzen"] as const;

  it("nennt, wie viele von allen Treffern die Liste zeigt", () => {
    expect(grenzeText(500, 1234, umsaetze)).toBe("Angezeigt sind die ersten 500 von 1.234 Umsätzen. Suche und Filter finden auch die übrigen.");
  });

  it("nennt nur die Grenze, wenn die Zahl der Treffer unbekannt ist", () => {
    expect(grenzeText(500, null, umsaetze)).toBe("Angezeigt sind die ersten 500 Umsätze. Suche und Filter finden auch die übrigen.");
  });
});

describe("Adresse ändert sich, während getippt wird", () => {
  it("behält weiter Getipptes, wenn der neue Stand vom Feld kam", () => {
    expect(entwurfNachAdresse("mieten", "", "miete", "miete")).toBe("mieten");
    expect(entwurfNachAdresse("miete", "", "miete", "miete")).toBeNull();
  });

  it("folgt der Adresse, wenn sie von außen kam, auch während das Feld auf die Pause wartet", () => {
    // „Filter zurücksetzen“ direkt nach dem Tippen
    expect(entwurfNachAdresse("gibt es nicht", "", "", null)).toBeNull();
    // Ein anderer Filter wechselt, nachdem das Feld selbst die Suche geleert hatte.
    expect(entwurfNachAdresse("Rheinpixel", "", "", "")).toBeNull();
    // Zurück auf eine frühere Suche
    expect(entwurfNachAdresse("mieten", "miete", "telefon", "miete")).toBeNull();
  });
});

describe("Text eines Filters in der Adresse", () => {
  const schema = z.object({ konto: z.optional(textInAdresse(z.string().check(z.regex(/^\d{1,8}$/)))) });

  it("nimmt eine Zahl, die der Router aus „?konto=1200“ liest, als Text", () => {
    expect(schema.parse({ konto: 1200 })).toEqual({ konto: "1200" });
    expect(schema.parse({ konto: "0420" })).toEqual({ konto: "0420" });
  });

  it("prüft den Text danach wie gewohnt", () => {
    expect(() => schema.parse({ konto: "12a" })).toThrow();
  });
});
