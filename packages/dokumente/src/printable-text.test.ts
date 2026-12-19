import { describe, expect, it } from "vitest";
import { printableText } from "./printable-text.ts";

describe("Text für PDF/A (#3363)", () => {
  it("lässt übliche Zeichen stehen, auch mit Akzent, kyrillisch und griechisch", () => {
    for (const text of ["Größe: 5 € · „Büro“ – 19 %", "Škoda, Łódź, İstanbul", "Привет", "Αθήνα"]) expect(printableText(text)).toBe(text);
    // Zerlegt gespeicherter Umlaut, etwa aus einem Dateinamen von macOS
    expect(printableText("Büro")).toBe("Büro");
  });

  it("ersetzt jedes Zeichen ohne Glyphe durch eines, auch zusammengesetzte Emojis, und Steuerzeichen durch Leerraum", () => {
    expect(printableText("Markt 🎄 👨‍👩‍👧 ✅")).toBe("Markt □ □ □");
    expect(printableText("東京 Shop")).toBe("□□ Shop");
    expect(printableText("a\u0007b")).toBe("a b");
  });

  it("lässt lange Wörter umbrechen, ohne Zeichen zu verlieren", () => {
    const long = "RE".repeat(50);
    expect(printableText(long)).toContain("​");
    expect(printableText(long).replaceAll("​", "")).toBe(long);
    expect(printableText("RE-2026-000123")).toBe("RE-2026-000123");
  });
});
