import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { eineKategorieText, KategorieHinweis, PositionsHinweis } from "./-beleg-kategorie-hinweis.tsx";
import { neuePosition } from "./-beleg-positionen.ts";
import type { Detail } from "./-beleg-vorschau.tsx";
import type { DocumentFormState } from "./-beleg-zustand.ts";

/** Der erste Knopf im gerenderten Baum */
function knopf(knoten: unknown): { onClick: () => void } | undefined {
  if (Array.isArray(knoten)) return knoten.map(knopf).find(Boolean);
  if (!isValidElement<{ children?: unknown; onClick: () => void }>(knoten)) return undefined;
  return knoten.type === "button" ? knoten.props : knopf(knoten.props.children);
}

// Begründung der Kategorie an der Position (#3636): wie oft die gleiche Beschreibung bisher so gebucht wurde
describe("Hinweis zur Kategorie einer Position (#3636)", () => {
  const position = (description: string, category: "" | "werbung" | "fremdleistung" = "") => ({ ...neuePosition([], 1900), description, category });
  const formular = (positionen: ReturnType<typeof position>[], over: Partial<DocumentFormState> = {}) =>
    ({ positionen, readOnly: false, foreign: false, abrechnung: null, reverseCharge: null, updatePosition: () => {}, ...over }) as unknown as DocumentFormState;
  const daten = (count: number, total: number) =>
    ({
      categories: [
        { value: "werbung", label: "Werbung (4600)" },
        { value: "fremdleistung", label: "Fremdleistungen (3100)" },
      ],
      privateShares: {},
      categoryHint: { category: "fremdleistung", count: 5, total: 5, last: "2026-11-03T09:00:00.000Z", unique: true },
      positionHints: { anzeigengebühr: { category: "werbung", count, total, last: "2026-11-03T09:00:00.000Z" } },
    }) as unknown as Detail;
  const text = (element: ReactElement) => renderToStaticMarkup(element).replace(/<[^>]*>/g, "");
  const anPosition = (p: ReturnType<typeof position>, over: Partial<DocumentFormState> = {}, data = daten(5, 5)) =>
    text(createElement(PositionsHinweis, { f: formular([p], over), data, p, nummer: 1 }));

  it("nennt Anzahl, Kategorie und letzte Buchung, auch mit anderem Monat in der Beschreibung", () => {
    expect(anPosition(position("Anzeigengebühr 12/2026", "werbung"))).toBe("Gleiche Beschreibung bisher 5× als Werbung (4600) gebucht, zuletzt am 03.11.2026.");
    expect(anPosition(position("Anzeigengebühr", "werbung"), {}, daten(4, 5))).toContain("bisher in 4 von 5 Positionen als Werbung (4600)");
  });

  it("„übernehmen“ steht da, solange die Position eine andere oder keine Kategorie hat", () => {
    expect(anPosition(position("Anzeigengebühr"))).toContain("übernehmen");
    expect(anPosition(position("Anzeigengebühr", "fremdleistung"))).toContain("übernehmen");
    expect(anPosition(position("Anzeigengebühr", "werbung"))).not.toContain("übernehmen");
  });

  it("steht nicht ohne frühere Position, an einem gebuchten Beleg und wo nur eine Kategorie geht", () => {
    expect(anPosition(position("Versand"))).toBe("");
    expect(anPosition(position(""))).toBe("");
    expect(anPosition(position("Anzeigengebühr"), { readOnly: true })).toBe("");
    expect(anPosition(position("Anzeigengebühr"), { foreign: true })).toBe("");
    expect(anPosition(position("Anzeigengebühr"), { reverseCharge: "ig_erwerb" })).toBe("");
    expect(anPosition(position("Anzeigengebühr"), { abrechnung: {} as DocumentFormState["abrechnung"] })).toBe("");
  });

  it("neben „Position hinzufügen“ steht, warum nur eine Kategorie geht; bei einer Abrechnung bucht nur die Differenz (#3005)", () => {
    expect(eineKategorieText(formular([]))).toBeNull();
    expect(eineKategorieText(formular([], { foreign: true }))).toBe(
      "Mit Fremdwährung bucht Haben alle Positionen auf eine Kategorie. Mehrere gehen noch nicht.",
    );
    expect(eineKategorieText(formular([], { abrechnung: {} as DocumentFormState["abrechnung"] }))).toBe(
      "Die Differenz einer Abrechnung bucht Haben auf eine Kategorie. Für jede weitere gehört ein eigener Beleg.",
    );
  });

  it("eine Beschreibung, die wie eine Eigenschaft jedes Objekts heißt, ist kein Vorschlag", () => {
    expect(anPosition(position("Constructor"))).toBe("");
  });

  it("die Kategorie des Lieferanten gilt nur für Positionen ohne eigenen Vorschlag", () => {
    const amBeleg = (positionen: ReturnType<typeof position>[], over: Partial<DocumentFormState> = {}) =>
      text(createElement(KategorieHinweis, { f: formular(positionen, over), data: daten(5, 5) }));
    expect(amBeleg([position("Anzeigengebühr"), position("Versand")])).toContain("für Positionen ohne Kategorie übernehmen");
    expect(amBeleg([position("Anzeigengebühr")])).not.toContain("übernehmen");
    expect(amBeleg([position("Anzeigengebühr")], { foreign: true })).toContain("für Positionen ohne Kategorie übernehmen");
  });

  it("neben der Kategorie der Auslesung steht, wie der Lieferant bisher gebucht wurde, auch bei aufgeteilten Belegen (#2832)", () => {
    const amBeleg = (hint: Partial<NonNullable<Detail["categoryHint"]>>) => {
      const data = daten(5, 5);
      const f = formular([position("Flyer", "werbung")]);
      return text(createElement(KategorieHinweis, { f, data: { ...data, categoryHint: { ...data.categoryHint!, ...hint } } }));
    };
    expect(amBeleg({})).toBe("Bisher 5× als Fremdleistungen (3100) gebucht, zuletzt am 03.11.2026.");
    expect(amBeleg({ count: 3, unique: false })).toBe("Bisher 3 von 5 Belegen als Fremdleistungen (3100) gebucht, zuletzt am 03.11.2026.");
    // Jeder Beleg hatte die Kategorie, mindestens einer daneben eine andere: „5×“ allein klänge eindeutig
    expect(amBeleg({ unique: false })).toBe("Bisher 5× als Fremdleistungen (3100) gebucht, zuletzt am 03.11.2026, teils zusammen mit anderen Kategorien.");
  });

  it("„übernehmen“ setzt die Kategorie der Position, über den Positionen nur die der Positionen ohne eigenen Vorschlag", () => {
    const eigene = position("Anzeigengebühr");
    const versand = { ...position("Versand"), key: eigene.key + 1 };
    const gesetzt: unknown[] = [];
    const f = formular([eigene, versand], { updatePosition: (key, werte) => gesetzt.push([key, werte.category]) });
    const klick = (element: ReactElement | null) => knopf(element)?.onClick();
    klick(KategorieHinweis({ f, data: daten(5, 5) }));
    klick(PositionsHinweis({ f, data: daten(5, 5), p: eigene, nummer: 1 }));
    expect(gesetzt).toEqual([
      [versand.key, "fremdleistung"],
      [eigene.key, "werbung"],
    ]);
  });
});
