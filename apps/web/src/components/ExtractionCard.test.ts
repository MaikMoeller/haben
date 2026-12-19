import { describe, expect, it } from "vitest";
import { pdfEingabe } from "./ExtractionCard.tsx";

describe("pdfEingabe", () => {
  it("nennt, was nach EXTRACTION_INPUT bei PDFs an den eigenen Dienst geht", () => {
    expect(pdfEingabe("text", 4)).toBe("Text aller Seiten bis 40.000 Zeichen. Scans und Fotos kann das Textmodell nicht lesen.");
    expect(pdfEingabe("bild", 4)).toBe("Die ersten 4 Seiten als Bilder");
    expect(pdfEingabe("text-und-bild", 4)).toBe("Text aller Seiten bis 40.000 Zeichen und die ersten 4 Seiten als Bilder");
  });

  it("spricht bei einer Seite von der ersten Seite", () => {
    expect(pdfEingabe("bild", 1)).toBe("Die erste Seite als Bild");
    expect(pdfEingabe("text", 1)).toBe(pdfEingabe("text", 4));
    expect(pdfEingabe("text-und-bild", 1)).toBe("Text aller Seiten bis 40.000 Zeichen und die erste Seite als Bild");
  });
});
