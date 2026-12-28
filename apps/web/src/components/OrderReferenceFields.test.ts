import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { REFERENZ_ARTEN, referenzWerte, type ReferenzWerte } from "../lib/referenzen.ts";
import { artenZurWahl, mitAndererArt, ohneArt, OrderReferenceFields, referenzZeilen } from "./OrderReferenceFields.tsx";

/* Zeilen der Referenznummern (#688); Bedienung mit Maus und Tastatur prüft e2e/referenzen.spec.ts */

const html = (werte: Partial<ReferenzWerte>, disabled = false) =>
  renderToStaticMarkup(createElement(OrderReferenceFields, { value: referenzWerte(werte), onChange: () => {}, disabled }));
const eingaben = (markup: string) => [...markup.matchAll(/<input[^>]* name="(\w+)"/g)].map((treffer) => treffer[1]);
const alle = Object.fromEntries(REFERENZ_ARTEN.map((art) => [art.feld, art.bt])) as Partial<ReferenzWerte>;

describe("Welche Zeilen da stehen", () => {
  it("ohne Referenz nur eine leere für die Bestellung", () => {
    expect(referenzZeilen([], referenzWerte({}))).toEqual(["buyerOrderReference"]);
    expect(eingaben(html({}))).toEqual(["buyerOrderReference"]);
  });

  it("gesetzte in der Reihenfolge des PDFs", () => {
    expect(eingaben(html({ despatchAdviceReference: "LS-9", contractReference: "RV-7" }))).toEqual(["contractReference", "despatchAdviceReference"]);
  });

  it("eine gerade geleerte bleibt, eine Vorgabe des Kunden kommt darunter dazu", () => {
    expect(referenzZeilen(["projectReference"], referenzWerte({ contractReference: "RV-7" }))).toEqual(["projectReference", "contractReference"]);
  });
});

describe("Zeile ändern", () => {
  const objekt = referenzWerte({ invoicedObjectIdentifier: "DE-0815", invoicedObjectScheme: "AVE", contractReference: "RV-7" });

  it("eine andere Art nimmt die Nummer mit, ohne Kennungsschema", () => {
    expect(mitAndererArt(objekt, "invoicedObjectIdentifier", "projectReference")).toEqual(
      referenzWerte({ projectReference: "DE-0815", contractReference: "RV-7" }),
    );
  });

  it("Entfernen leert nur diese Art", () => {
    expect(ohneArt(objekt, "contractReference")).toEqual(referenzWerte({ invoicedObjectIdentifier: "DE-0815", invoicedObjectScheme: "AVE" }));
    expect(ohneArt(objekt, "invoicedObjectIdentifier")).toEqual(referenzWerte({ contractReference: "RV-7" }));
  });
});

describe("Knöpfe und Felder der Zeilen", () => {
  it("eine einzige Zeile lässt sich nicht entfernen, ab zwei jede", () => {
    expect(html({ contractReference: "RV-7" })).not.toContain("entfernen");
    const zwei = html({ contractReference: "RV-7", projectReference: "P-1" });
    expect(zwei).toContain('aria-label="Vertrag entfernen"');
    expect(zwei).toContain('aria-label="Projekt entfernen"');
  });

  it("mit allen neun Arten fehlt „Referenz hinzufügen“", () => {
    expect(html({})).toContain("Referenz hinzufügen");
    const voll = html(alle);
    expect(eingaben(voll)).toHaveLength(9);
    expect(voll).not.toContain("Referenz hinzufügen");
    expect(voll).toContain("Jede Art hat schon eine Zeile.");
  });

  it("was eine andere Zeile hat, steht in der Auswahl gesperrt am Ende, die eigene Art an ihrem Platz", () => {
    const wahl = artenZurWahl("projectReference", ["contractReference", "projectReference"]);
    expect(wahl.map((art) => art.value).slice(0, 2)).toEqual(["buyerOrderReference", "projectReference"]);
    expect(wahl.filter((art) => art.disabledReason)).toEqual([wahl.at(-1)]);
    expect(wahl.at(-1)).toMatchObject({ value: "contractReference", description: expect.stringMatching(/^BT-12 · .*Vertrag/) });
  });

  it("nur am Abrechnungsobjekt steht das Kennungsschema, ein unbekannter Code mit seinem Kürzel", () => {
    expect(html({ contractReference: "RV-7" })).not.toContain("invoicedObjectScheme");
    expect(html({ invoicedObjectIdentifier: " " })).not.toContain("invoicedObjectScheme");
    expect(html({ invoicedObjectIdentifier: "DE-0815", invoicedObjectScheme: "AVE" })).toContain("Zählpunkt");
    expect(html({ invoicedObjectIdentifier: "DE-0815", invoicedObjectScheme: "ABO" })).toContain("Code ABO");
  });

  it("gesperrt (Storno, Korrektur) ohne Knöpfe zum Ändern", () => {
    const gesperrt = html({ contractReference: "RV-7", projectReference: "P-1" }, true);
    expect(gesperrt).not.toContain("entfernen");
    expect(gesperrt).not.toContain("hinzufügen");
    expect(gesperrt.match(/ disabled=""/g)).toHaveLength(4);
  });
});
