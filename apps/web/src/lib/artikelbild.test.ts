import { ARTIKELBILD_BYTES } from "@haben/core";
import { describe, expect, it } from "vitest";
import { artikelbildUrl, kleinGenug, zielmasse } from "./artikelbild.ts";

describe("zielmasse", () => {
  it.each([
    [
      { breite: 4000, hoehe: 3000 },
      { breite: 800, hoehe: 600 },
    ],
    [
      { breite: 3000, hoehe: 4000 },
      { breite: 600, hoehe: 800 },
    ],
    [
      { breite: 800, hoehe: 800 },
      { breite: 800, hoehe: 800 },
    ],
    [
      { breite: 120, hoehe: 90 },
      { breite: 120, hoehe: 90 },
    ],
    // Ein sehr schmales Bild behält mindestens einen Pixel
    [
      { breite: 10_000, hoehe: 3 },
      { breite: 800, hoehe: 1 },
    ],
  ])("%o wird %o", (von, zu) => {
    expect(zielmasse(von)).toEqual(zu);
  });
});

describe("kleinGenug", () => {
  /** Zeichenfläche, die je Format und Güte eine Datei fester Größe liefert, und sich die Aufrufe merkt */
  const flaeche = (groessen: Record<string, number>) => {
    const aufrufe: string[] = [];
    const kodieren = async (typ: string, guete?: number) => {
      const name = guete === undefined ? typ : `${typ} ${guete}`;
      aufrufe.push(name);
      return new Blob([new Uint8Array(groessen[name] ?? ARTIKELBILD_BYTES + 1)], { type: typ });
    };
    return { aufrufe, kodieren };
  };

  it("ein PNG bleibt PNG, damit durchsichtige Flächen durchsichtig bleiben", async () => {
    const { aufrufe, kodieren } = flaeche({ "image/png": 1000 });
    expect((await kleinGenug("image/png", kodieren)).type).toBe("image/png");
    expect(aufrufe).toEqual(["image/png"]);
  });

  it("ein zu großes PNG wird zum JPEG, ein zu großes JPEG verliert Güte", async () => {
    const { aufrufe, kodieren } = flaeche({ "image/jpeg 0.7": 1000 });
    expect(await kleinGenug("image/png", kodieren)).toMatchObject({ type: "image/jpeg", size: 1000 });
    expect(aufrufe).toEqual(["image/png", "image/jpeg 0.85", "image/jpeg 0.7"]);
    expect((await kleinGenug("image/jpeg", flaeche({ "image/jpeg 0.85": 1 }).kodieren)).size).toBe(1);
  });

  it("sagt, wenn es gar nicht klein genug wird", async () => {
    await expect(kleinGenug("image/jpeg", flaeche({}).kodieren)).rejects.toThrow("Das Bild ist auch verkleinert zu groß. Nimm ein anderes.");
  });
});

it("die Adresse trägt den SHA-256", () => {
  expect(artikelbildUrl("ab12")).toBe("/api/artikelbild/ab12");
});
