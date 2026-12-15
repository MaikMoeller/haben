import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PrivatanteilVorgaben, privatanteilFehler, privatanteilTexte, privatanteilWerte } from "./PrivatanteilVorgaben.tsx";

describe("Vorgaben für den Privatanteil (#1221)", () => {
  it("liest 0 bis 100 mit bis zu zwei Nachkommastellen, auch mit „%“; leer und 0 heißen kein Anteil (#2623)", () => {
    const texte = { telefon: "20 %", internet: "" };
    expect(privatanteilFehler(texte, false)).toEqual({ "privateShare-telefon": null, "privateShare-internet": null });
    expect(privatanteilWerte(texte, false)).toEqual({ telefon: 20 });
    expect(privatanteilWerte({ telefon: "0", internet: "100" }, false)).toEqual({ internet: 100 });
    expect(privatanteilWerte({ telefon: "81,63", internet: "" }, false)).toEqual({ telefon: 81.63 });
  });

  it("meldet am Feld, was nicht 0 bis 100 mit höchstens zwei Nachkommastellen ist, statt es still zu verwerfen (#2623)", () => {
    for (const text of ["20,555", "101", "abc", "-5"]) {
      expect(privatanteilFehler({ telefon: text, internet: "" }, false)["privateShare-telefon"], text).toBe(
        "Trag einen Wert von 0 bis 100 mit höchstens zwei Nachkommastellen ein.",
      );
    }
  });

  it("hat in einer Kapitalgesellschaft weder Felder noch Fehler noch Werte", () => {
    expect(privatanteilFehler({ telefon: "abc", internet: "" }, true)).toEqual({ "privateShare-telefon": null, "privateShare-internet": null });
    expect(privatanteilWerte({ telefon: "20", internet: "" }, true)).toEqual({});
  });

  it("zeigt gespeicherte Vorgaben als Text", () => {
    expect(privatanteilTexte({ telefon: 20 })).toEqual({ telefon: "20", internet: "" });
    expect(privatanteilTexte({ internet: 81.63 })).toEqual({ telefon: "", internet: "81,63" });
  });
});

describe("Hinweis unter den Vorgaben (#1261)", () => {
  const hinweis = (abzug: boolean) =>
    renderToStaticMarkup(
      createElement(PrivatanteilVorgaben, { texte: privatanteilTexte({}), abzug, onChange() {}, error: () => undefined, offen: true, onOffen() {} }),
    );

  it("nennt die Vorsteuer nur mit Vorsteuerabzug", () => {
    expect(hinweis(true)).toContain("Nur der betriebliche Teil wird Ausgabe und Vorsteuer, der private Teil ist eine Entnahme.");
    expect(hinweis(false)).toContain("Nur der betriebliche Teil wird Ausgabe, der private Teil ist eine Entnahme.");
    expect(hinweis(false)).not.toContain("Vorsteuer");
  });

  it("bringt am Handy eine Tastatur mit Komma (#2623)", () => {
    expect(hinweis(true)).toContain('inputmode="decimal"');
    expect(hinweis(true)).not.toContain('inputmode="numeric"');
  });

  it("schaltet die Autovervollständigung an den Prozentfeldern ab (#2623)", () => {
    const kategorien = Object.keys(privatanteilTexte({})).length;
    expect(hinweis(true).match(/autocomplete="off"/g)).toHaveLength(kategorien);
  });
});
