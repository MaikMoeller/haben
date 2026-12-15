import { afterEach, describe, expect, it, vi } from "vitest";
import { ANSICHT_TEXTE, ansichtFehler, ansichtFehlerText, geduldig, seitenInfo } from "./belegansicht.ts";
import { SEITEN_MELDUNG } from "./belegseiten.ts";

afterEach(() => vi.useRealTimers());

describe("Belegansicht: Wörter und Fehler für den Viewer (#2155)", () => {
  it("nennt die Knöpfe auf Deutsch; Zoom heißt nicht „Vergrößern“, das öffnet den Beleg im Blatt", () => {
    expect(ANSICHT_TEXTE.zoomIn).toBe("Heranzoomen");
    expect(ANSICHT_TEXTE.zoomOut).toBe("Herauszoomen");
    expect(ANSICHT_TEXTE.pages).toBe("Seitenansicht");
    expect(ANSICHT_TEXTE.zoomValue(125)).toBe("125 %");
    expect(ANSICHT_TEXTE.pageCount(3)).toBe("/ 3");
    expect(ANSICHT_TEXTE.pageError(2)).toBe("Seite 2 lässt sich nicht darstellen.");
    expect(ANSICHT_TEXTE.matchStatus(2, 5, true)).toBe("2 von 5+");
  });

  it("gibt den Grund des Servers als Satz weiter; neu versuchen nur, wo es helfen kann", () => {
    expect(ansichtFehlerText(ansichtFehler("passwort"))).toEqual({ message: SEITEN_MELDUNG.passwort, retry: false });
    expect(ansichtFehlerText(ansichtFehler("ausgelastet"))).toEqual({ message: SEITEN_MELDUNG.ausgelastet, retry: true });
    expect(ansichtFehlerText(ansichtFehler("bild"))).toEqual({ message: "Das Bild lässt sich nicht darstellen.", retry: false });
    // Was nicht von Haben kommt (Netz, Fehler im Viewer), ist eine Störung
    expect(ansichtFehlerText(new Error("Failed to fetch"))).toEqual({ message: SEITEN_MELDUNG.stoerung, retry: true });
    expect(ansichtFehlerText(Object.assign(new Error("x"), { grund: "toString" }))).toMatchObject({ message: SEITEN_MELDUNG.stoerung });
  });

  it("macht aus den Angaben des Servers Seitenzahl und Größen des Lesers, ohne Vorschau einen Fehler mit Grund", () => {
    expect(seitenInfo({ ok: true, seiten: 120, groessen: [{ breite: 595, hoehe: 842 }] })).toEqual({ pages: 120, sizes: [{ width: 595, height: 842 }] });
    expect(() => seitenInfo({ ok: false, grund: "unlesbar" })).toThrow("unlesbar");
  });

  it("wartet bei Auslastung auf den Text und gibt nach dem Abbruch nichts mehr", async () => {
    vi.useFakeTimers();
    const laden = vi.fn<() => Promise<{ text: string } | "ausgelastet">>().mockResolvedValueOnce("ausgelastet").mockResolvedValue({ text: "da" });
    const text = geduldig(laden, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(500);
    await expect(text).resolves.toEqual({ text: "da" });
    expect(laden).toHaveBeenCalledTimes(2);

    const ende = new AbortController();
    const immer = vi.fn<() => Promise<"ausgelastet">>().mockResolvedValue("ausgelastet");
    const fertig = vi.fn();
    void geduldig(immer, ende.signal).then(fertig);
    await vi.advanceTimersByTimeAsync(0);
    ende.abort();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(immer).toHaveBeenCalledTimes(1);
    expect(fertig).not.toHaveBeenCalled();
  });
});
