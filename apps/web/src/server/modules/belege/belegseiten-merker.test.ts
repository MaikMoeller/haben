import { fileURLToPath } from "node:url";
import { createPdfReader, type PdfReader } from "@speicherstadt/pdf";
import { afterAll, afterEach, assert, beforeAll, describe, expect, it, vi } from "vitest";
import { serverEnvironment } from "../../../../e2e/server-env.ts";
import { captureLog } from "../../log.ts";
import { belegseiten } from "./belegseiten-merker.ts";
import { scanPdf, textPdf } from "./test-text-pdf.ts";

/* Seiten eines PDF-Belegs für die Vorschau (#2155). Alle Daten sind erfunden. */

type Leser = Parameters<typeof belegseiten>[0];
const laden = async () => new Uint8Array([1]);
const PNG = [0x89, 0x50, 0x4e, 0x47];
const JPEG = [0xff, 0xd8, 0xff];

// Wie im Server kommen die Fehler des Lesers aus einer zweiten Kopie des PDF-Bausteins.
beforeAll(() => {
  vi.resetModules();
});

/** Ein PdfError, wie ihn der Baustein wirft, ohne dessen Prozess */
async function pdfFehler(code: string): Promise<never> {
  const { PdfError } = await import("@speicherstadt/pdf");
  throw new PdfError(code as "unreadable");
}

/** Leser, der mitzählt und auf Wunsch scheitert */
function zaehlend(scheitern: Record<string, string | undefined> = {}) {
  const aufrufe: string[] = [];
  const leser: Leser = {
    async info({ key }) {
      aufrufe.push(`info:${key}`);
      if (scheitern[key]) return pdfFehler(scheitern[key]);
      return { pages: 3, sizes: [{ width: 595, height: 842 }] };
    },
    async pageImage({ key }, page, width) {
      if (typeof width !== "number") throw new Error("Die Belegansicht gibt die Breite in Pixeln vor.");
      aufrufe.push(`bild:${key}:${page}:${width}`);
      if (scheitern[key]) return pdfFehler(scheitern[key]);
      return { bytes: new Uint8Array([...PNG, page]), type: "image/png", width, height: width };
    },
    async pageText({ key }, page) {
      aufrufe.push(`text:${key}:${page}`);
      if (scheitern[key]) return pdfFehler(scheitern[key]);
      return { width: 595, height: 842, truncated: false, lines: [{ rotation: 0, words: [{ text: `Seite${page}`, x: 50, y: 50, width: 40, height: 11 }] }] };
    },
    async search({ key }, query) {
      aufrufe.push(`suche:${key}:${query}`);
      if (scheitern[key]) return pdfFehler(scheitern[key]);
      return { hits: [{ page: 1, boxes: [{ x: 50, y: 50, width: 40, height: 11 }] }], truncated: false };
    },
  };
  return { aufrufe, seiten: belegseiten(leser)("test"), scheitern };
}

describe("Seiten eines PDF-Belegs: was der Leser schon gelesen hat, bleibt (#2155)", () => {
  it("gibt Seitenzahl und Größen weiter und fragt den Leser je Datei einmal", async () => {
    const { aufrufe, seiten } = zaehlend();
    const angaben = await seiten.angaben("a", laden);
    expect(angaben).toEqual({ ok: true, seiten: 3, groessen: [{ breite: 595, hoehe: 842 }] });
    expect(await seiten.angaben("a", laden)).toBe(angaben);
    await seiten.angaben("b", laden);
    expect(aufrufe).toEqual(["info:a", "info:b"]);
  });

  it("rechnet ein Bild nur in den angebotenen Breiten und je Breite einmal", async () => {
    const { aufrufe, seiten } = zaehlend();
    const bild = await seiten.bild("a", laden, 2, 700);
    expect(bild).toEqual({ bytes: new Uint8Array([...PNG, 2]), typ: "image/png" });
    await seiten.bild("a", laden, 2, 1000);
    await seiten.bild("a", laden, 2, 1001);
    expect(aufrufe).toEqual(["bild:a:2:1000", "bild:a:2:1600"]);
  });

  it("liest die Wörter einer Seite einmal", async () => {
    const { aufrufe, seiten } = zaehlend();
    const text = await seiten.text("a", laden, 1);
    assert(text && text !== "ausgelastet");
    expect(text.lines[0]?.words[0]).toMatchObject({ text: "Seite1", x: 50, y: 50 });
    expect(await seiten.text("a", laden, 1)).toBe(text);
    expect(aufrufe).toEqual(["text:a:1"]);
  });

  it("sucht jedes Mal neu und teilt nur eine Suche, die gerade läuft", async () => {
    const { aufrufe, seiten } = zaehlend();
    const [eins, zwei] = await Promise.all([seiten.suche("a", laden, "Summe"), seiten.suche("a", laden, "Summe")]);
    expect(eins).toEqual({ hits: [{ page: 1, boxes: [{ x: 50, y: 50, width: 40, height: 11 }] }], truncated: false });
    expect(zwei).toBe(eins);
    await seiten.suche("a", laden, "Summe");
    expect(aufrufe).toEqual(["suche:a:Summe", "suche:a:Summe"]);
  });

  it("meldet eine Suche bei vollem Leser als ausgelastet, in einem unlesbaren PDF als null, und schreibt den Suchtext nicht ins Log", async () => {
    const { seiten } = zaehlend({ voll: "busy", kaputt: "unreadable", weg: "crashed" });
    const zeilen = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await seiten.suche("voll", laden, "geheim")).toBe("ausgelastet");
    expect(await seiten.suche("kaputt", laden, "geheim")).toBeNull();
    expect(await seiten.suche("weg", laden, "geheim")).toBeNull();
    expect(JSON.stringify(zeilen.mock.calls)).not.toContain("geheim");
    expect(zeilen).toHaveBeenCalledWith("Belegvorschau: PDF nicht gelesen", expect.objectContaining({ seite: "suche:weg", code: "crashed" }));
    zeilen.mockRestore();
  });

  it("lässt zwei Anfragen nach demselben zugleich auf eine Arbeit warten", async () => {
    const { aufrufe, seiten } = zaehlend();
    await Promise.all([seiten.angaben("a", laden), seiten.angaben("a", laden), seiten.bild("a", laden, 1, 600), seiten.bild("a", laden, 1, 600)]);
    expect(aufrufe.sort()).toEqual(["bild:a:1:600", "info:a"]);
  });

  it("begrenzt neue Aufträge je Nutzer über Belege hinweg und teilt bereits laufende Arbeit", async () => {
    let freigeben!: () => void;
    const frei = new Promise<void>((resolve) => {
      freigeben = resolve;
    });
    const leser = {
      info: vi.fn(async () => ({ pages: 1, sizes: [{ width: 10, height: 10 }] })),
      pageImage: vi.fn(async () => {
        await frei;
        return { bytes: new Uint8Array(PNG), type: "image/png" as const, width: 10, height: 10 };
      }),
      pageText: vi.fn(async () => ({ width: 10, height: 10, truncated: false, lines: [] })),
      search: vi.fn(async () => ({ hits: [], truncated: false })),
    };
    const fuerNutzer = belegseiten(leser);
    const anna = fuerNutzer("anna");
    const ben = fuerNutzer("ben");
    await anna.text("im-merker", laden, 1);
    const auftraege = Array.from({ length: 16 }, (_, i) => anna.bild(String(i), laden, 1, 600));
    const gleicheSeite = anna.bild("0", laden, 1, 600);
    expect(await anna.text("neu", laden, 1)).toBe("ausgelastet");
    expect(await anna.angaben("neu", laden)).toEqual({ ok: false, grund: "ausgelastet" });
    expect(await anna.text("im-merker", laden, 1)).toMatchObject({ lines: [] });
    expect(await ben.text("neu", laden, 1)).toMatchObject({ lines: [] });
    expect(leser.info).not.toHaveBeenCalled();
    expect(leser.pageText).toHaveBeenCalledTimes(2);
    freigeben();
    await Promise.all([...auftraege, gleicheSeite]);
    expect(leser.pageImage).toHaveBeenCalledTimes(16);
    expect(await anna.angaben("neu", laden)).toMatchObject({ ok: true });
  });

  it("hält Seitenbilder bis 64 MiB: Darüber fällt das am längsten nicht gezeigte weg", async () => {
    const gerechnet: number[] = [];
    const seiten = belegseiten({
      info: () => Promise.reject(new Error("unbenutzt")),
      pageText: () => Promise.reject(new Error("unbenutzt")),
      search: () => Promise.reject(new Error("unbenutzt")),
      async pageImage(_quelle, page) {
        gerechnet.push(page);
        return { bytes: new Uint8Array(24 * 1024 * 1024), type: "image/png", width: 10, height: 10 };
      },
    })("test");
    await seiten.bild("a", laden, 1, 600);
    await seiten.bild("a", laden, 2, 600);
    // Seite 1 noch einmal gezeigt: Jetzt ist Seite 2 die älteste
    await seiten.bild("a", laden, 1, 600);
    // Das dritte Bild sprengt die Grenze (72 MiB)
    await seiten.bild("a", laden, 3, 600);
    await seiten.bild("a", laden, 1, 600);
    await seiten.bild("a", laden, 3, 600);
    expect(gerechnet).toEqual([1, 2, 3]);
    await seiten.bild("a", laden, 2, 600);
    expect(gerechnet).toEqual([1, 2, 3, 2]);
  });

  it("hält die Wörter von 300 Seiten: Die 301. verdrängt die am längsten nicht gelesene", async () => {
    const { aufrufe, seiten } = zaehlend();
    for (let nr = 1; nr <= 300; nr++) await seiten.text("a", laden, nr);
    // Seite 1 noch einmal gelesen: Jetzt ist Seite 2 die älteste
    await seiten.text("a", laden, 1);
    await seiten.text("a", laden, 301);
    aufrufe.length = 0;
    await seiten.text("a", laden, 1);
    await seiten.text("a", laden, 300);
    expect(aufrufe).toEqual([]);
    await seiten.text("a", laden, 2);
    expect(aufrufe).toEqual(["text:a:2"]);
  });
});

describe("Seiten eines PDF-Belegs: was sich nicht zeigen lässt (#2155)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("nennt den Grund statt der Meldung des Lesers", async () => {
    const { seiten } = zaehlend({ kaputt: "unreadable", geheim: "password", riesig: "too-large", langsam: "timeout", gierig: "memory" });
    const grund = async (sha: string) => {
      const angaben = await seiten.angaben(sha, laden);
      return angaben.ok ? "ok" : angaben.grund;
    };
    expect(await Promise.all(["kaputt", "geheim", "riesig", "langsam", "gierig"].map(grund))).toEqual([
      "unlesbar",
      "passwort",
      "aufwand",
      "aufwand",
      "aufwand",
    ]);
  });

  it("merkt sich, woran eine Datei scheitert: Ein PDF, das die Zeitgrenze reißt, beschäftigt den Prozess kein zweites Mal", async () => {
    const { aufrufe, seiten } = zaehlend({ langsam: "timeout" });
    for (let i = 0; i < 3; i++) {
      expect(await seiten.angaben("langsam", laden)).toEqual({ ok: false, grund: "aufwand" });
      expect(await seiten.bild("langsam", laden, 1, 600)).toBeNull();
      expect(await seiten.text("langsam", laden, 1)).toBeNull();
    }
    expect(aufrufe).toEqual(["info:langsam", "bild:langsam:1:600", "text:langsam:1"]);
  });

  it("versucht ein PDF, das die Zeitgrenze riss, nach zehn Minuten wieder: Der Rechner kann nur beschäftigt gewesen sein", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-06T10:00:00Z") });
    const { aufrufe, seiten } = zaehlend({ langsam: "timeout", gierig: "memory" });
    for (const sha of ["langsam", "gierig"]) {
      await seiten.angaben(sha, laden);
      await seiten.bild(sha, laden, 1, 600);
    }
    vi.setSystemTime(new Date("2026-12-06T10:09:59Z"));
    await seiten.angaben("langsam", laden);
    await seiten.bild("langsam", laden, 1, 600);
    expect(aufrufe).toEqual(["info:langsam", "bild:langsam:1:600", "info:gierig", "bild:gierig:1:600"]);
    vi.setSystemTime(new Date("2026-12-06T10:10:01Z"));
    aufrufe.length = 0;
    expect(await seiten.angaben("langsam", laden)).toEqual({ ok: false, grund: "aufwand" });
    expect(await seiten.bild("langsam", laden, 1, 600)).toBeNull();
    // Was am Speicher scheiterte, liegt an der Datei und bleibt gemerkt
    await seiten.angaben("gierig", laden);
    await seiten.bild("gierig", laden, 1, 600);
    expect(aufrufe).toEqual(["info:langsam", "bild:langsam:1:600"]);
  });

  it("merkt sich Fehlschläge nicht ohne Ende: Auch sie fallen aus dem Merker der Bilder", async () => {
    const { aufrufe, seiten } = zaehlend({ kaputt: "unreadable" });
    // Jeder wiegt 1 KiB von 64 MiB
    for (let nr = 1; nr <= 64 * 1024 + 1; nr++) await seiten.bild("kaputt", laden, nr, 600);
    aufrufe.length = 0;
    await seiten.bild("kaputt", laden, 2, 600);
    expect(aufrufe).toEqual([]);
    await seiten.bild("kaputt", laden, 1, 600);
    expect(aufrufe).toEqual(["bild:kaputt:1:600"]);
  });

  it("schreibt eine Störung ins Log, mit Prüfsumme, Seite und Code, und sonst nichts: Was an der Datei liegt, sieht der Nutzer selbst", async () => {
    const zeilen = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { seiten } = zaehlend({ abbruch: "crashed", kaputt: "unreadable", langsam: "timeout", ende: "closed" });
    for (const sha of ["abbruch", "kaputt", "langsam", "ende"]) {
      await seiten.angaben(sha, laden);
      await seiten.bild(sha, laden, 2, 600);
    }
    expect(
      zeilen.mock.calls.map(([meldung, felder]) => [meldung, (felder as { seite: string }).seite, (felder as { error: { code: string } }).error.code]),
    ).toEqual([
      ["Belegvorschau: PDF nicht gelesen", "angaben:abbruch", "crashed"],
      ["Belegvorschau: PDF nicht gelesen", "bild:abbruch:2:600", "crashed"],
    ]);
  });

  it("nennt den Code der Störung in der Zeile des Logs: Von einem Fehler gibt der Logger nur Name, Meldung und Stack aus", async () => {
    const { seiten } = zaehlend({ abbruch: "crashed" });
    const { lines, restore } = captureLog();
    try {
      await seiten.angaben("abbruch", laden);
      await seiten.bild("abbruch", laden, 2, 600);
    } finally {
      restore();
    }
    expect(lines.map(({ level, msg, seite, code }) => ({ level, msg, seite, code }))).toEqual([
      { level: "warn", msg: "Belegvorschau: PDF nicht gelesen", seite: "angaben:abbruch", code: "crashed" },
      { level: "warn", msg: "Belegvorschau: PDF nicht gelesen", seite: "bild:abbruch:2:600", code: "crashed" },
    ]);
  });

  it("versucht es nach einer Störung neu: Ein abgebrochener Prozess sagt nichts über die Datei", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { aufrufe, seiten, scheitern } = zaehlend({ a: "crashed" });
    expect(await seiten.angaben("a", laden)).toEqual({ ok: false, grund: "stoerung" });
    expect(await seiten.bild("a", laden, 1, 600)).toBeNull();
    scheitern.a = undefined;
    expect(await seiten.angaben("a", laden)).toMatchObject({ ok: true });
    expect(await seiten.bild("a", laden, 1, 600)).not.toBeNull();
    expect(aufrufe).toEqual(["info:a", "bild:a:1:600", "info:a", "bild:a:1:600"]);
  });

  it("nimmt einen Leser, bei dem schon zu viele Aufträge warten, als Störung: Der nächste Versuch kann gelingen", async () => {
    const zeilen = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { aufrufe, seiten, scheitern } = zaehlend({ voll: "busy" });
    expect(await seiten.angaben("voll", laden)).toEqual({ ok: false, grund: "ausgelastet" });
    expect(await seiten.bild("voll", laden, 1, 600)).toBe("ausgelastet");
    expect(zeilen.mock.calls.map(([, felder]) => [(felder as { seite: string }).seite, (felder as { code: string }).code])).toEqual([
      ["angaben:voll", "busy"],
      ["bild:voll:1:600", "busy"],
    ]);
    scheitern.voll = undefined;
    expect(await seiten.angaben("voll", laden)).toMatchObject({ ok: true });
    expect(await seiten.bild("voll", laden, 1, 600)).not.toBeNull();
    expect(aufrufe).toEqual(["info:voll", "bild:voll:1:600", "info:voll", "bild:voll:1:600"]);
  });

  it("nimmt eine Datei, die im Speicher fehlt, als Störung und nicht als kaputtes PDF", async () => {
    const seiten = belegseiten({
      info: async ({ load }) => {
        await load();
        return { pages: 1, sizes: [] };
      },
      pageImage: () => Promise.reject(new Error("unbenutzt")),
      pageText: () => Promise.reject(new Error("unbenutzt")),
      search: () => Promise.reject(new Error("unbenutzt")),
    })("test");
    const zeilen = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fehlt = () => Promise.reject(new Error("ENOENT: /var/lib/haben/belege/ab/cd"));
    expect(await seiten.angaben("a", fehlt)).toEqual({ ok: false, grund: "stoerung" });
    // Im Log steht, was fehlt
    expect(zeilen).toHaveBeenCalledWith("Belegvorschau: PDF nicht gelesen", {
      seite: "angaben:a",
      error: expect.objectContaining({ message: "ENOENT: /var/lib/haben/belege/ab/cd" }),
    });
  });
});

describe("Seiten eines PDF-Belegs mit dem Prozess des Bausteins (#2155)", () => {
  let leser: PdfReader;
  beforeAll(() => {
    leser = createPdfReader();
  });
  afterAll(() => leser.close());

  it("liest Seitenzahl, Bild und Wörter eines PDF mit Text", async () => {
    const seiten = belegseiten(leser)("test");
    const pdf = async () => textPdf(["Rechnung 4711\nSumme 119,00 EUR", "Seite zwei"]);
    expect(await seiten.angaben("echt", pdf)).toEqual({ ok: true, seiten: 2, groessen: Array(2).fill({ breite: 595, hoehe: 842 }) });
    const bild = await seiten.bild("echt", pdf, 1, 600);
    assert(bild && bild !== "ausgelastet");
    expect(bild.typ).toBe("image/png");
    expect([...bild.bytes.slice(0, 4)]).toEqual(PNG);
    const text = await seiten.text("echt", pdf, 1);
    assert(text && text !== "ausgelastet");
    expect(text.lines.map((zeile) => zeile.words.map((wort) => wort.text).join(" "))).toEqual(["Rechnung 4711", "Summe 119,00 EUR"]);
    // Die Seite, die es nicht gibt, lässt sich nicht darstellen
    expect(await seiten.bild("echt", pdf, 3, 600)).toBeNull();
  }, 30_000);

  it("findet einen Text im ganzen PDF, ohne Rücksicht auf Groß- und Kleinschreibung, mit seiner Lage in Punkt", async () => {
    const seiten = belegseiten(leser)("test");
    const pdf = async () => textPdf(["Rechnung 4711\nSumme 119,00 EUR", "Seite zwei mit summe"]);
    const fund = await seiten.suche("echt-suche", pdf, "SUMME");
    assert(fund && fund !== "ausgelastet");
    expect(fund.hits.map((treffer) => treffer.page)).toEqual([1, 2]);
    const [box] = fund.hits[0]?.boxes ?? [];
    // textPdf setzt den Text 50 Punkt vom linken Rand, die zweite Zeile mit der Grundlinie 766 Punkt über dem Fuß einer 842 Punkt hohen Seite
    expect(box?.x).toBeCloseTo(50, 0);
    expect(box?.y).toBeGreaterThan(842 - 780);
    expect(box?.y).toBeLessThan(842 - 752);
    expect(fund.truncated).toBe(false);
  }, 30_000);

  it("gibt einen Scan in Farbe als JPEG weiter: Als PNG wäre er ein Mehrfaches so groß", async () => {
    const bild = await belegseiten(leser)("test").bild("scan", async () => scanPdf(), 1, 600);
    assert(bild && bild !== "ausgelastet");
    expect(bild.typ).toBe("image/jpeg");
    expect([...bild.bytes.slice(0, 3)]).toEqual(JPEG);
  }, 30_000);

  it("meldet ein beschädigtes PDF als unlesbar", async () => {
    const seiten = belegseiten(leser)("test");
    expect(await seiten.angaben("kaputt", async () => new TextEncoder().encode("%PDF-1.4\nkaputt"))).toEqual({ ok: false, grund: "unlesbar" });
  }, 30_000);

  it("läuft im gebauten Server der Ende-zu-Ende-Tests: Dessen Umgebung nennt den Einstieg des Prozesses", async () => {
    // Im Bundle liegt keine worker.ts des Bausteins neben dem Server; im Image setzt das Containerfile PDF_WORKER_PATH
    const einstieg = fileURLToPath(new URL("./pdf-worker.ts", import.meta.url));
    expect(serverEnvironment({}).PDF_WORKER_PATH).toBe(einstieg);
    expect(serverEnvironment({}).BRIEFPAPIER_PDF_WORKER_PATH).toMatch(/briefpapier-pdf-worker\.ts$/);
    // Gestartet wie von belegseiten.ts mit PDF_WORKER_PATH
    const gebaut = createPdfReader({ workerCommand: [process.execPath, einstieg] });
    try {
      expect(await gebaut.info({ key: "e2e", load: () => textPdf(["Seite"]) })).toMatchObject({ pages: 1 });
    } finally {
      gebaut.close();
    }
  }, 30_000);
});
