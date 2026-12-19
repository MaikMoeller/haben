import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Die Knopfzeile mit dem Bestätigungsdialog steht seit der Aufteilung der Seite in einer eigenen Datei */
const senden = readFileSync(new URL("./-jahr-senden.tsx", import.meta.url), "utf8");

const stelle = (text: string, inQuelle: string) => {
  const index = inQuelle.indexOf(text);
  expect(index, `nicht gefunden: ${text}`).toBeGreaterThan(-1);
  return index;
};

describe("Bestätigungsdialog vor dem Senden einer Jahreserklärung (#1253)", () => {
  it("nennt das Ergebnis der Erklärung unter den Fakten, wie die Voranmeldung die Zahllast", () => {
    const fakten = senden.slice(stelle("fakten: [", senden));
    // `ergebnis` als eigener Eintrag der Liste, mit oder ohne Komma dahinter (das setzt der Formatierer)
    expect(fakten.slice(0, stelle("],", fakten))).toMatch(/[[,]\s*ergebnis\s*(,|$)/);
    // dieselbe Zahl wie die Tabelle: UstSummen zeigt anzeige.abschluss (mit Vermerk der erklärte Betrag)
    expect(senden).toContain('jahresergebnisFakt(form, form === "ust" ? data.ust.anzeige.abschluss : data.euer.gewinn)');
  });
});
