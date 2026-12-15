import { describe, expect, it } from "vitest";
import { kzFeld } from "./-zeitraum-feldfehler.tsx";
import type { FieldKey } from "./-zeitraum-kennzahlen.tsx";

const fehlerAn = (feld: FieldKey) => ({ fehler: (f: FieldKey) => (f === feld ? "Trag den Betrag der Kennzahl ein, etwa 1.234,56." : undefined) });

// #3157: Der Browser setzt die Beschreibung in der Reihenfolge der IDs in `aria-describedby` zusammen (AccName 1.1,
// 4.3, Schritt 2B). Die Meldung steht in der Zeile der Kennzahl, der lange Hinweis unter der Tabelle
describe("kzFeld", () => {
  it("nennt bei einem Fehler zuerst die Meldung, dann den Hinweis", () => {
    expect(kzFeld(fehlerAn("kz81"), "kz81", "kz-81", "kz-hint")).toEqual({ "aria-invalid": true, "aria-describedby": "kz-81-fehler kz-hint" });
  });

  it("nennt ohne Fehler nur den Hinweis", () => {
    expect(kzFeld(fehlerAn("kz86"), "kz81", "kz-81", "kz-hint")).toEqual({ "aria-invalid": undefined, "aria-describedby": "kz-hint" });
  });

  it("nennt ohne Hinweis nur die Meldung", () => {
    expect(kzFeld(fehlerAn("kz66"), "kz66", "kz-66")).toEqual({ "aria-invalid": true, "aria-describedby": "kz-66-fehler" });
  });
});
