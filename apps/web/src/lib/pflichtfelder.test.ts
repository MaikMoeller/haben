import { describe, expect, test } from "vitest";
import {
  beschreibungAus,
  beschreibungTeilen,
  fehlendePflichtfelder,
  mitPflichtwerten,
  ohnePflichtwerte,
  pflichtfelderDer,
  pflichtfeldNameFehler,
} from "./pflichtfelder.ts";

const notebook = { number: "NB-14", description: "Notebook 14 Zoll", descriptionEn: "14-inch laptop", requiredFields: ["Seriennummer", "Inventarnummer"] };
const maus = { number: "M-1", description: "Maus", descriptionEn: "", requiredFields: [] };

describe("Pflichtfelder einer Position (#1142)", () => {
  test("die des Artikels mit derselben Artikelnummer, auch bei geänderter Bezeichnung", () => {
    expect(pflichtfelderDer({ itemNumber: "NB-14", description: "Notebook, gebraucht" }, [maus, notebook])).toEqual(["Seriennummer", "Inventarnummer"]);
    expect(pflichtfelderDer({ itemNumber: " NB-14 ", description: "" }, [notebook])).toEqual(["Seriennummer", "Inventarnummer"]);
    expect(pflichtfelderDer({ itemNumber: "M-1", description: "Maus" }, [maus, notebook])).toEqual([]);
  });

  test("ohne Artikelnummer keine, auch wenn ein Artikel ohne Nummer gleich heißt", () => {
    expect(pflichtfelderDer({ itemNumber: "", description: "Maus" }, [{ ...maus, number: "", requiredFields: ["Farbe"] }])).toEqual([]);
    expect(pflichtfelderDer({ itemNumber: null, description: "Maus" }, [notebook])).toEqual([]);
  });

  test("mehrere Artikel mit derselben Nummer: der mit derselben Bezeichnung, sonst die Felder aller", () => {
    const zubehoer = { ...maus, number: "NB-14", requiredFields: ["Farbe", "seriennummer"] };
    expect(pflichtfelderDer({ itemNumber: "NB-14", description: "maus" }, [notebook, zubehoer])).toEqual(["Farbe", "seriennummer"]);
    expect(pflichtfelderDer({ itemNumber: "NB-14", description: "14-inch  Laptop" }, [notebook, zubehoer])).toEqual(["Seriennummer", "Inventarnummer"]);
    expect(pflichtfelderDer({ itemNumber: "NB-14", description: "Set" }, [notebook, zubehoer])).toEqual(["seriennummer", "Inventarnummer", "Farbe"]);
  });
});

describe("Werte in der Beschreibung", () => {
  const namen = ["Seriennummer", "Inventarnummer"];

  test("teilen und zusammensetzen ergibt denselben Text", () => {
    const detail = "16 GB Arbeitsspeicher\n\n- Netzteil: 65 W\nSeriennummer: ABC 123\nInventarnummer: 7: rechts";
    const { text, werte } = beschreibungTeilen(detail, namen);
    expect(text).toBe("16 GB Arbeitsspeicher\n\n- Netzteil: 65 W");
    expect(werte).toEqual(["ABC 123", "7: rechts"]);
    expect(beschreibungAus(text, namen, werte)).toBe(detail);
  });

  test("beim Tippen bleiben Zeilenumbruch und Leerzeichen am Ende stehen", () => {
    const detail = beschreibungAus("Erste Zeile\n", namen, ["ABC ", ""]);
    expect(beschreibungTeilen(detail, namen)).toEqual({ text: "Erste Zeile\n", werte: ["ABC ", ""] });
  });

  test("ohne Text nur die Zeilen, ohne Werte nur der Text", () => {
    expect(beschreibungAus("", namen, ["A1", "B2"])).toBe("Seriennummer: A1\nInventarnummer: B2");
    expect(beschreibungAus("Text", namen, ["", "  "])).toBe("Text");
    expect(beschreibungTeilen("Seriennummer: A1", [])).toEqual({ text: "Seriennummer: A1", werte: [] });
  });

  test("Groß- und Kleinschreibung zählt nicht, mehrere Zeilen desselben Felds behalten alle Werte", () => {
    expect(beschreibungTeilen("SERIENNUMMER: A1\nSeriennummer:A2\nSeriennummer:", namen)).toEqual({ text: "", werte: ["A1, A2", ""] });
  });

  test("ohne Wert ist die Zeile über einer Liste eine Überschrift und bleibt stehen, sonst ein Platzhalter und entfällt", () => {
    for (const liste of ["Lieferumfang:\n- Netzteil\n- Tasche", "Lieferumfang:\n* Netzteil\n* Tasche", "Lieferumfang:\n1. Netzteil\n2. Tasche"]) {
      expect(beschreibungTeilen(liste, ["Lieferumfang"])).toEqual({ text: liste, werte: [""] });
      expect(mitPflichtwerten(liste, ["Lieferumfang"], ["komplett"])).toBe(`${liste}\nLieferumfang: komplett`);
    }
    expect(beschreibungTeilen("16 GB\nSeriennummer:\nInventarnummer: 7\n", namen)).toEqual({ text: "16 GB\n", werte: ["", "7"] });
    expect(mitPflichtwerten("Seriennummer:\n16 GB", namen, ["A1"])).toBe("16 GB\nSeriennummer: A1");
  });

  test("Namen wie in Object.prototype sind gewöhnliche Namen", () => {
    expect(beschreibungTeilen("constructor: x", ["Seriennummer"])).toEqual({ text: "constructor: x", werte: [""] });
  });

  test("ändern lässt ungenannte Werte stehen, entfernen nimmt nur die Zeilen der Felder weg", () => {
    expect(mitPflichtwerten("Text\nSeriennummer: A1", namen, [undefined, "7"])).toBe("Text\nSeriennummer: A1\nInventarnummer: 7");
    expect(mitPflichtwerten("Text\nSeriennummer: A1", namen, [""])).toBe("Text");
    expect(ohnePflichtwerte("Seriennummer: A1\nText\nFarbe: rot", namen)).toBe("Text\nFarbe: rot");
  });

  test("es fehlt, was keinen Wert hat, auch eine leere Zeile", () => {
    const line = { itemNumber: "NB-14", description: "Notebook 14 Zoll" };
    expect(fehlendePflichtfelder({ ...line, detail: "Seriennummer: \nInventarnummer: 7" }, [notebook])).toEqual(["Seriennummer"]);
    expect(fehlendePflichtfelder({ ...line, detail: null }, [notebook])).toEqual(["Seriennummer", "Inventarnummer"]);
    expect(fehlendePflichtfelder({ ...line, itemNumber: "M-1" }, [notebook, maus])).toEqual([]);
  });
});

describe("Name eines Pflichtfelds", () => {
  test.each(["Seriennummer", "IMEI 1", "Gerät (Typ)", "Maß in m²"])("„%s“ geht", (name) => {
    expect(pflichtfeldNameFehler(name, ["Farbe"])).toBeNull();
  });

  test.each([
    ["", /oder entferne/],
    ["Nr.: alt", /Doppelpunkt/],
    ["*Nummer*", /Doppelpunkt/],
    ["Zwei\nZeilen", /Zeilenumbruch/],
    ["- Nummer", /Liste/],
    ["1. Nummer", /Liste/],
    ["x".repeat(61), /60 Zeichen/],
    [" farbe ", /gibt es schon/],
  ])("„%s“ geht nicht", (name, meldung) => {
    expect(pflichtfeldNameFehler(name, ["Farbe"])).toMatch(meldung);
  });
});
