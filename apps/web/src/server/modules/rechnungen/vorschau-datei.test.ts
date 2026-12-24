import { afterEach, describe, expect, it, vi } from "vitest";
import { merkeVorschauDatei, vorschauDatei } from "./vorschau-datei.ts";

const datei = (inhalt: string) => ({ bytes: new TextEncoder().encode(inhalt), filename: `${inhalt}.pdf`, mimeType: "application/pdf" });

describe("Datei der Buchungsvorschau (#3743)", () => {
  afterEach(() => vi.useRealTimers());

  it("liefert die gemerkte Datei unter ihrer Kennung", () => {
    const kennung = merkeVorschauDatei(datei("a"));
    expect(vorschauDatei(kennung)?.filename).toBe("a.pdf");
    expect(vorschauDatei("unbekannt")).toBeUndefined();
  });

  it("behält höchstens drei Dateien, die zuletzt benutzten", () => {
    const [b, c, d] = ["b", "c", "d"].map((x) => merkeVorschauDatei(datei(x)));
    vorschauDatei(b!);
    merkeVorschauDatei(datei("e"));
    expect([b, c, d].map((k) => vorschauDatei(k!) !== undefined)).toEqual([true, false, true]);
  });

  it("vergisst die Datei 15 Minuten nach der letzten Benutzung", () => {
    vi.useFakeTimers();
    const kennung = merkeVorschauDatei(datei("f"));
    vi.advanceTimersByTime(14 * 60_000);
    expect(vorschauDatei(kennung)).toBeDefined();
    vi.advanceTimersByTime(14 * 60_000);
    expect(vorschauDatei(kennung)).toBeDefined();
    vi.advanceTimersByTime(15 * 60_000);
    expect(vorschauDatei(kennung)).toBeUndefined();
  });
});
