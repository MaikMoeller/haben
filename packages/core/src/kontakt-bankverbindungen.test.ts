import { describe, expect, it } from "vitest";
import {
  bankverbindungenAusIban,
  bankverbindungenProblem,
  bekannteIbans,
  bevorzugteIban,
  type KontaktBankverbindung,
  kontaktBankverbindungen,
  mitBankverbindung,
} from "./kontakt-bankverbindungen.ts";

const HAUSBANK = "DE89370400440532013000";
const ZWEITE = "DE02120300000000202051";
const DRITTE = "DE02100100100006820101";

const eintrag = (iban: string, rest: Partial<KontaktBankverbindung> = {}): KontaktBankverbindung => ({
  iban,
  bic: "",
  kontoinhaber: "",
  bezeichnung: "",
  bevorzugt: false,
  aktiv: true,
  ...rest,
});

describe("Bankverbindungen am Kontakt (#915)", () => {
  const liste = [
    eintrag(ZWEITE, { bezeichnung: "Gutschriften" }),
    eintrag(HAUSBANK, { bezeichnung: "Hausbank", bic: "COBADEFFXXX", bevorzugt: true }),
    eintrag(DRITTE, { aktiv: false }),
  ];

  it("bekannt sind alle aktiven, die bevorzugte zuerst; eine deaktivierte zählt nicht mehr", () => {
    expect(bekannteIbans({ iban: HAUSBANK, bankverbindungen: liste })).toEqual([HAUSBANK, ZWEITE]);
    expect(bevorzugteIban(liste)).toBe(HAUSBANK);
    expect(bevorzugteIban([])).toBe("");
  });

  it("ein Kontakt, der nur das Feld iban trägt, hat genau diese als bevorzugte", () => {
    expect(kontaktBankverbindungen({ iban: "de89 3704 0044 0532 0130 00", bankverbindungen: [] })).toEqual([eintrag(HAUSBANK, { bevorzugt: true })]);
    expect(bekannteIbans({ iban: "", bankverbindungen: [] })).toEqual([]);
    expect(bekannteIbans({ iban: null, bankverbindungen: null })).toEqual([]);
  });

  describe("eine dazu", () => {
    it("die erste ist von selbst bevorzugt, auch wenn alle anderen deaktiviert sind", () => {
      expect(mitBankverbindung([], eintrag(HAUSBANK))).toEqual([eintrag(HAUSBANK, { bevorzugt: true })]);
      expect(bevorzugteIban(mitBankverbindung([eintrag(DRITTE, { aktiv: false })], eintrag(HAUSBANK)))).toBe(HAUSBANK);
    });

    it("als weitere bleibt die bevorzugte, als bevorzugte gibt die bisherige den Vorrang ab und bleibt bekannt", () => {
      const nur = [eintrag(HAUSBANK, { bevorzugt: true })];
      expect(bevorzugteIban(mitBankverbindung(nur, eintrag(ZWEITE)))).toBe(HAUSBANK);
      const gewechselt = mitBankverbindung(nur, eintrag(ZWEITE, { bevorzugt: true }));
      expect(gewechselt).toEqual([eintrag(HAUSBANK), eintrag(ZWEITE, { bevorzugt: true })]);
    });

    it("eine schon vorhandene wird wieder aktiv, statt doppelt dazustehen, und behält, was die neue nicht nennt", () => {
      const bisher = [eintrag(HAUSBANK, { bevorzugt: true }), eintrag(DRITTE, { bezeichnung: "Alt", aktiv: false })];
      expect(mitBankverbindung(bisher, eintrag(DRITTE, { bic: "PBNKDEFF" }))).toEqual([
        eintrag(HAUSBANK, { bevorzugt: true }),
        eintrag(DRITTE, { bezeichnung: "Alt", bic: "PBNKDEFF" }),
      ]);
      // Die bevorzugte noch einmal „als weitere“ nimmt ihr den Vorrang nicht
      expect(bevorzugteIban(mitBankverbindung(bisher, eintrag(HAUSBANK)))).toBe(HAUSBANK);
    });
  });

  describe("aus dem Feld iban (API, Import, Umzug)", () => {
    it("unverändert lässt die Liste, wie sie ist, auch anders geschrieben", () => {
      expect(bankverbindungenAusIban("DE89 3704 0044 0532 0130 00", liste)).toEqual(liste);
    });

    it("eine andere ersetzt die bevorzugte samt BIC und Kontoinhaber, die weiteren bleiben", () => {
      const neu = "DE75512108001245126199";
      expect(bankverbindungenAusIban(neu, liste)).toEqual([liste[0], eintrag(neu, { bevorzugt: true }), liste[2]]);
    });

    it("eine schon hinterlegte wird die bevorzugte, die bisherige bleibt als weitere", () => {
      const danach = bankverbindungenAusIban(ZWEITE, liste);
      expect(bevorzugteIban(danach!)).toBe(ZWEITE);
      expect(danach).toHaveLength(3);
      expect(bekannteIbans({ iban: ZWEITE, bankverbindungen: danach })).toEqual([ZWEITE, HAUSBANK]);
    });

    it("eine deaktivierte kommt darüber nicht zurück: Wieder aktiv macht sie nur ein Mensch in der Liste", () => {
      expect(bankverbindungenAusIban(DRITTE, liste)).toBeNull();
    });

    it("leer entfernt die einzige aktive; neben weiteren bleibt offen, welche dann gälte", () => {
      expect(bankverbindungenAusIban("", [eintrag(HAUSBANK, { bevorzugt: true })])).toEqual([]);
      expect(bankverbindungenAusIban("", [eintrag(HAUSBANK, { bevorzugt: true }), eintrag(DRITTE, { aktiv: false })])).toEqual([
        eintrag(DRITTE, { aktiv: false }),
      ]);
      expect(bankverbindungenAusIban("", liste)).toBeNull();
      expect(bankverbindungenAusIban("", [])).toEqual([]);
    });
  });

  it("genau eine aktive ist bevorzugt, keine steht doppelt da", () => {
    expect(bankverbindungenProblem(liste)).toBeNull();
    expect(bankverbindungenProblem([])).toBeNull();
    expect(bankverbindungenProblem([eintrag(DRITTE, { aktiv: false })])).toBeNull();
    expect(bankverbindungenProblem([eintrag(HAUSBANK)])).toMatch(/Genau eine .* bevorzugt/);
    expect(bankverbindungenProblem([eintrag(HAUSBANK, { bevorzugt: true }), eintrag(ZWEITE, { bevorzugt: true })])).toMatch(/Genau eine .* bevorzugt/);
    expect(bankverbindungenProblem([eintrag(HAUSBANK, { bevorzugt: true, aktiv: false })])).toMatch(/deaktivierte .* nicht bevorzugt/);
    expect(bankverbindungenProblem([eintrag(HAUSBANK, { bevorzugt: true }), eintrag("DE89 3704 0044 0532 0130 00")])).toMatch(/doppelt/);
  });
});
