import { beforeEach, describe, expect, it, vi } from "vitest";
import { abrufLaeuft, alsAbruf, einzelnerAbruf } from "./abruf-sperre.ts";
import { type FintsSchritt, vorgaengeBeenden, vorgangFortsetzen, vorgangMerken, vorgangOffen, vorgangVerwerfen, vorgangWartet } from "./fints-vorgang.ts";

const fertig: FintsSchritt = { art: "fertig", ok: true, meldung: "fertig", hinweise: [], neu: 0 };

/** Ein Abruf, der läuft, bis der Test ihn beendet */
function angehalten() {
  // let: Promise.withResolvers fehlt in der eingestellten Bibliothek von TypeScript
  let beenden = () => {};
  const ende = new Promise<void>((resolve) => (beenden = resolve));
  return { abruf: () => ende, beenden };
}

describe("Sperre je Bankverbindung (#4046)", () => {
  // Räumt auf, was ein früherer Test offen ließ
  beforeEach(() => void vorgangOffen(Number.POSITIVE_INFINITY));

  it("weist einen zweiten Abruf derselben Verbindung ab, den einer anderen nicht", async () => {
    const { abruf, beenden } = angehalten();
    const erster = einzelnerAbruf("a", abruf);
    const zweiter = vi.fn(async () => "zweiter");
    await expect(einzelnerAbruf("a", zweiter)).rejects.toThrow("Diese Verbindung wird gerade abgerufen. Versuche es gleich noch einmal.");
    expect(zweiter).not.toHaveBeenCalled();
    await expect(einzelnerAbruf("b", zweiter)).resolves.toBe("zweiter");
    beenden();
    await erster;
    await expect(einzelnerAbruf("a", zweiter)).resolves.toBe("zweiter");
  });

  it("ist nach einem gescheiterten Abruf wieder frei", async () => {
    await expect(einzelnerAbruf("a", () => Promise.reject(new Error("Bank nicht erreichbar")))).rejects.toThrow("Bank nicht erreichbar");
    expect(abrufLaeuft("a")).toBe(false);
  });

  it("bleibt gesperrt, solange einer von zwei erlaubten Abrufen läuft", async () => {
    const alt = angehalten();
    const neu = angehalten();
    const laeufe = [alsAbruf("a", alt.abruf), alsAbruf("a", neu.abruf)];
    alt.beenden();
    await laeufe[0];
    expect(abrufLaeuft("a")).toBe(true);
    neu.beenden();
    await laeufe[1];
    expect(abrufLaeuft("a")).toBe(false);
  });

  it("gilt auch in einer zweiten Kopie der Module, wie der Zeitplan im Build sie hat", async () => {
    const { abruf, beenden } = angehalten();
    const lauf = einzelnerAbruf("a", abruf);
    const id = vorgangMerken("anna", "tan", async () => fertig, undefined, "b");
    vi.resetModules();
    const sperre = await import("./abruf-sperre.ts");
    const vorgang = await import("./fints-vorgang.ts");
    expect(sperre.abrufLaeuft).not.toBe(abrufLaeuft);
    expect(sperre.abrufLaeuft("a")).toBe(true);
    expect(vorgang.vorgangWartet("b")).toBe(true);
    expect(vorgang.vorgangOffen()).toBe(true);
    vorgangVerwerfen("anna", id);
    beenden();
    await lauf;
    expect(sperre.abrufLaeuft("a")).toBe(false);
  });

  it("wartet bei einer TAN höchstens, bis der Vorgang abläuft", () => {
    const jetzt = Date.now();
    vorgangMerken("anna", "tan", async () => fertig, jetzt, "a");
    expect(vorgangWartet("a", undefined, jetzt + 10 * 60 * 1000 - 1)).toBe(true);
    expect(vorgangWartet("b", undefined, jetzt)).toBe(false);
    expect(vorgangWartet("a", undefined, jetzt + 10 * 60 * 1000)).toBe(false);
  });

  it("beendet vor einem neuen Abruf nur die eigenen wartenden dieser Verbindung", async () => {
    const anna = vorgangMerken("anna", "tan", async () => fertig, undefined, "a");
    const bernd = vorgangMerken("bernd", "tan", async () => fertig, undefined, "a");
    const andere = vorgangMerken("anna", "tan", async () => fertig, undefined, "b");
    vorgaengeBeenden("a", "anna");
    await expect(vorgangFortsetzen("anna", anna, { tan: "1" })).rejects.toThrow(/abgelaufen oder unbekannt/);
    expect(vorgangWartet("a")).toBe(true);
    await expect(vorgangFortsetzen("bernd", bernd, { tan: "1" })).resolves.toEqual(fertig);
    await expect(vorgangFortsetzen("anna", andere, { tan: "1" })).resolves.toEqual(fertig);
  });

  it("wartet nach „Abbrechen“ nicht mehr und zählt eine fortgesetzte TAN-Abfrage als laufenden Abruf", async () => {
    const id = vorgangMerken("anna", "tan", async () => fertig, undefined, "a");
    vorgangVerwerfen("anna", id);
    expect(vorgangWartet("a")).toBe(false);

    const { abruf, beenden } = angehalten();
    const schritt = vorgangFortsetzen(
      "anna",
      vorgangMerken("anna", "tan", () => abruf().then(() => fertig), undefined, "a"),
      { tan: "1" },
    );
    expect(vorgangWartet("a")).toBe(false);
    expect(abrufLaeuft("a")).toBe(true);
    beenden();
    await schritt;
    expect(abrufLaeuft("a")).toBe(false);
  });
});
