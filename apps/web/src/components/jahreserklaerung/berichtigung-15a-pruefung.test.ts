import { describe, expect, it } from "vitest";
import { berichtigung15aFehler, betraegeAusFormular, type Formular15a, formularAusEintrag } from "./berichtigung-15a-pruefung.ts";

const gueltig: Formular15a = { ...formularAusEintrag(null), grundstueckeZurueck: "22.250,00", gruende: ["vermietung"], notiz: "Berechnung der Steuerberatung" };
const fehler = (patch: Partial<Formular15a>) => Object.entries(berichtigung15aFehler({ ...gueltig, ...patch })).filter(([, e]) => e !== null);

// #3144: dieselben Regeln wie speichereBerichtigung15a, je Feld eine Meldung
describe("Prüfung der Berichtigung nach § 15a", () => {
  it("lässt eine vollständige Eingabe durch und liest leere Beträge als 0", () => {
    expect(fehler({})).toEqual([]);
    expect(betraegeAusFormular(gueltig)).toEqual({
      grundstueckeAbziehbar: 0,
      grundstueckeZurueck: 22_250_00,
      andereAbziehbar: 0,
      andereZurueck: 0,
      einmaligAbziehbar: 0,
      einmaligZurueck: 0,
    });
  });

  // Die Meldung steht am ersten Betrag, dorthin geht der Fokus; sie nennt deshalb keine Art und kein Beispiel (design-pruefen)
  it("verlangt einen Betrag und meldet ihn am ersten Feld, ohne eine Art vorzugeben", () => {
    expect(fehler({ grundstueckeZurueck: "" })).toEqual([
      ["grundstueckeAbziehbar", "Trag mindestens einen Betrag ein, bei der Art, für die die Steuerberatung gerechnet hat."],
    ]);
    expect(fehler({ grundstueckeZurueck: "0,00" }).map(([feld]) => feld)).toEqual(["grundstueckeAbziehbar"]);
  });

  it("nimmt kein Minus und keinen unlesbaren Betrag an; nur am abziehbaren Betrag verweist die Meldung aufs Feld daneben", () => {
    expect(fehler({ andereAbziehbar: "-5,00" })).toEqual([
      ["andereAbziehbar", "Trag den Betrag ohne Minus ein: Was zurückzuzahlen ist, gehört in „Zurückzuzahlen“ daneben."],
    ]);
    expect(fehler({ grundstueckeZurueck: "-22.250,00" })).toEqual([["grundstueckeZurueck", "Trag den Betrag ohne Minus ein."]]);
    expect(fehler({ einmaligZurueck: "zwölf" }).map(([feld]) => feld)).toEqual(["einmaligZurueck"]);
    expect(betraegeAusFormular({ ...gueltig, andereAbziehbar: "-5,00" })).toBeNull();
  });

  it("verlangt einen Grund, bei „andere Gründe“ die Begründung, und eine Notiz", () => {
    expect(fehler({ gruende: [] }).map(([feld]) => feld)).toEqual(["gruende"]);
    expect(fehler({ gruende: ["andere"] }).map(([feld]) => feld)).toEqual(["begruendung"]);
    expect(fehler({ gruende: ["andere"], begruendung: "Mieter zieht aus" })).toEqual([]);
    // Ohne „andere Gründe“ geht die Begründung nicht mit und zählt nicht
    expect(fehler({ begruendung: "x".repeat(1200) })).toEqual([]);
    expect(fehler({ notiz: "kurz" }).map(([feld]) => feld)).toEqual(["notiz"]);
  });

  it("füllt das Formular aus einem Eintrag, 0 als leeres Feld", () => {
    const f = formularAusEintrag({
      grundstueckeAbziehbar: 0,
      grundstueckeZurueck: 0,
      andereAbziehbar: 1_200_00,
      andereZurueck: 0,
      einmaligAbziehbar: 0,
      einmaligZurueck: 0,
      gruende: ["veraeusserung"],
      begruendung: null,
      notiz: "Steuerberatung, Schreiben vom 3. März",
    });
    expect(f).toMatchObject({ andereAbziehbar: "1.200,00", grundstueckeAbziehbar: "", begruendung: "", gruende: ["veraeusserung"] });
  });
});
