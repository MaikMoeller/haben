import { describe, expect, it } from "vitest";
import { aenderePosition, neuePosition } from "./-beleg-positionen.ts";
import { knopfInhalt } from "./-beleg-positionen-handy.tsx";
import { flaecheAendern } from "./-beleg-flaeche.ts";
import { neuerAnteil } from "./-beleg-privatanteil.ts";
import type { Detail } from "./-beleg-vorschau.tsx";
import type { DocumentFormState } from "./-beleg-zustand.ts";

const daten = { categories: [], ownAccounts: [], kostenstellen: [], entnahme: null } as unknown as Detail;

describe("Knopf einer Position am Handy (#1975)", () => {
  it("ein eingegebener Privatbetrag steht wie im Feld, auch in Fremdwährung ohne eigene Steuer", () => {
    const kauf = aenderePosition({ ...neuePosition([], 1900), category: "buero" }, { betrag: "34,99" }, "brutto");
    // Gespeichert: 12,61 USD netto ohne eigene Steuer; netto plus 19 % wären 15,01 USD, das Feld zeigt den Betrag von damals
    const anteil = { ...neuerAnteil(kauf.key, 9001, "", 1900), privatBetrag: "15,00", fest: { net: 1_261, tax: null } };
    const f = {
      basis: "brutto",
      reverseCharge: false,
      foreign: true,
      currencyCode: "USD",
      positionen: [kauf, anteil],
    } as unknown as DocumentFormState;
    expect(knopfInhalt(f, daten, kauf, anteil).privatBetrag).toBe("15,00 USD");
  });

  it("eine Unterzeile nach Fläche heißt wie in der Liste und zeigt die Entnahme (#2721)", () => {
    const miete = aenderePosition({ ...neuePosition([], 0), category: "miete" }, { betrag: "1.150,00" }, "brutto");
    // 14,77 von 80,42 qm: 18,37 % betrieblich, 81,63 % privat, von 1.150,00 € also 938,75 €
    const anteil = { ...neuerAnteil(miete.key, 9002, "", 0), ...flaecheAendern({ business: "14,77", total: "80,42" }) };
    const f = {
      basis: "brutto",
      reverseCharge: false,
      foreign: false,
      currencyCode: "EUR",
      positionen: [miete, anteil],
    } as unknown as DocumentFormState;
    const inhalt = knopfInhalt(f, daten, miete, anteil);
    expect(inhalt.privat).toBe("davon privat nach Fläche 81,63\u00a0%");
    expect(inhalt.privatBetrag).toMatch(/^938,75\s€$/);
  });

  it("zwei Unterzeilen desselben Satzes zeigen den Cent der Gruppe (#3035)", () => {
    // Zwei Mieten à 12,08 € brutto zu 19 % (10,15 € + 1,93 €), Fläche 15 von 80 qm: 81,25 % privat. Je Zeile 9,815 € = 9,82 €,
    // über die Summe 9,81 €; die frühere Zeile trägt den Rest, und die Anzeige zeigt, was gespeichert wird.
    const achtel = { business: "15", total: "80" };
    const erste = aenderePosition({ ...neuePosition([], 1900), category: "miete" }, { betrag: "12,08" }, "brutto");
    const zweite = aenderePosition({ ...neuePosition([], 1900), category: "miete" }, { betrag: "12,08" }, "brutto");
    const anteilErste = { ...neuerAnteil(erste.key, 9003, "", 1900), ...flaecheAendern(achtel) };
    const anteilZweite = { ...neuerAnteil(zweite.key, 9004, "", 1900), ...flaecheAendern(achtel) };
    const f = {
      basis: "brutto",
      reverseCharge: false,
      foreign: false,
      currencyCode: "EUR",
      positionen: [erste, zweite, anteilErste, anteilZweite],
    } as unknown as DocumentFormState;
    expect(knopfInhalt(f, daten, erste, anteilErste).privatBetrag).toMatch(/^9,82\s€$/);
    expect(knopfInhalt(f, daten, zweite, anteilZweite).privatBetrag).toMatch(/^9,81\s€$/);
  });
});
