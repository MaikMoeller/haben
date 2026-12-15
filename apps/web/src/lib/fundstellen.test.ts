import type { PageText } from "@speicherstadt/pdf/text-layer";
import { describe, expect, it } from "vitest";
import { type BelegWerte, fundstellenSuchen, gesuchteWerte } from "./fundstellen.ts";
import { nrLagen } from "./fundstellen-lagen.ts";

/* Fundstellen der Werte im Beleg (#2028). Alle Daten sind erfunden. */

/** Eine Seite 600 × 800 Punkt; je Eintrag eine Zeile in der Höhe y, die Wörter je 10 Punkt je Zeichen breit, ab x */
function seite(zeilen: { y: number; x?: number; text: string }[]): PageText {
  return {
    width: 600,
    height: 800,
    truncated: false,
    lines: zeilen.map(({ y, x = 50, text }) => {
      let links = x;
      return {
        rotation: 0,
        words: text.split(" ").map((wort) => {
          const w = { text: wort, x: links, y, width: wort.length * 10, height: 10 };
          links += (wort.length + 1) * 10;
          return w;
        }),
      };
    }),
  };
}

const beleg = (werte: Partial<BelegWerte>): BelegWerte => ({
  ausgelesen: true,
  supplierName: "",
  supplierUstId: "",
  invoiceNumber: "",
  documentDate: null,
  serviceFrom: null,
  serviceTo: null,
  dueDate: null,
  positionen: [],
  saetze: [],
  gesamt: null,
  ...werte,
});

describe("fundstellenSuchen", () => {
  const rechnung = seite([
    { y: 40, text: "Nordlicht Hosting GmbH" },
    { y: 100, text: "Rechnungsnummer: NL-2025-0917" },
    { y: 100, x: 400, text: "Datum: 30. September 2025" },
    { y: 200, text: "Cloud Basic" },
    { y: 200, x: 450, text: "11,28" },
    { y: 220, text: "Cloud Basic" },
    { y: 220, x: 450, text: "11,28" },
    { y: 240, text: "Support 1" },
    { y: 240, x: 450, text: "1,28" },
    { y: 300, text: "Summe 23,84" },
    { y: 320, text: "USt 19 % 4,53" },
    { y: 340, text: "Gesamt 23,84" },
  ]);
  const gefunden = fundstellenSuchen(
    gesuchteWerte(
      beleg({
        supplierName: "Nordlicht Hosting GmbH",
        invoiceNumber: "NL-2025-0917",
        documentDate: "2025-09-30",
        positionen: [
          { description: "Cloud Basic", betrag: 1128 },
          { description: "Cloud Basic", betrag: 1128 },
          { description: "", betrag: 128 },
        ],
        saetze: [{ taxRate: 1900, tax: 453 }],
        gesamt: 2384,
      }),
    ),
    [rechnung],
  );
  const nach = (feld: string) => gefunden.gefunden.find((f) => f.feld === feld);

  it("nummeriert in der Reihenfolge des Formulars und findet ein Datum in anderer Schreibweise", () => {
    expect(gefunden.gefunden.map((f) => f.feld)).toEqual([
      "supplierName",
      "invoiceNumber",
      "documentDate",
      "position-1",
      "position-2",
      "position-3",
      "steuer-1900",
      "gesamt",
    ]);
    expect(gefunden.gefunden.map((f) => f.nr)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // „30. September 2025“ ab x = 400 + „Datum: “ (70) bis zum Ende von „2025“ (470 + 40 + 100 + 40): ohne „Datum:“
    expect(nach("documentDate")?.box).toEqual({ x: 470 / 600, y: 100 / 800, breite: 180 / 600, hoehe: 10 / 800 });
    expect(gefunden.nichtGefunden).toEqual([]);
  });

  it("gibt gleichen Positionen je ihre eigene Zeile und umrahmt Beschreibung und Betrag", () => {
    expect(nach("position-1")?.box.y).toBe(200 / 800);
    expect(nach("position-2")?.box.y).toBe(220 / 800);
    // Von der Beschreibung links bis zum Betrag rechts
    expect(nach("position-1")?.box.x).toBe(50 / 600);
    expect(nach("position-1")?.box.breite).toBe((450 + 50 - 50) / 600);
  });

  it("umrahmt eine Position auch mit dem Nettobetrag, wenn die Zeile ihn druckt", () => {
    const netto = seite([
      { y: 100, text: "Beratung September" },
      { y: 100, x: 450, text: "33,84" },
    ]);
    const [fund] = fundstellenSuchen(gesuchteWerte(beleg({ positionen: [{ description: "Beratung September", betrag: 4027, netto: 3384 }] })), [
      netto,
    ]).gefunden;
    expect(fund?.box).toEqual({ x: 50 / 600, y: 100 / 800, breite: 450 / 600, hoehe: 10 / 800 });
  });

  it("findet 1,28 nicht in 11,28, und die Summe dort, wo sie zuletzt steht", () => {
    expect(nach("position-3")?.box).toMatchObject({ x: 450 / 600, y: 240 / 800 });
    expect(nach("gesamt")?.box.y).toBe(340 / 800);
    // Allein gesucht, ohne dass die Positionen davor „11,28“ belegen
    const [allein] = fundstellenSuchen(gesuchteWerte(beleg({ positionen: [{ description: "", betrag: 128 }] })), [rechnung]).gefunden;
    expect(allein?.box).toMatchObject({ x: 450 / 600, y: 240 / 800 });
  });

  it("meldet ausgelesene Werte, die nicht im Text stehen; der Lieferant ist keinen Hinweis wert", () => {
    const ergebnis = fundstellenSuchen(gesuchteWerte(beleg({ supplierName: "Nordlicht AG", invoiceNumber: "NL-2025-0918", gesamt: 2384 })), [rechnung]);
    expect(ergebnis.nichtGefunden).toEqual([{ feld: "invoiceNumber", name: "Rechnungsnummer", wert: "NL-2025-0918" }]);
    expect(ergebnis.gefunden.map((f) => f.feld)).toEqual(["gesamt"]);
    // Von Hand erfasst: kein Hinweis
    expect(fundstellenSuchen(gesuchteWerte(beleg({ ausgelesen: false, invoiceNumber: "NL-2025-0918" })), [rechnung]).nichtGefunden).toEqual([]);
  });

  it("meldet Steuer und Gesamt nur, wenn die Auslesung sie so gelesen hat; gerechnete stehen oft nicht auf dem Beleg", () => {
    const werte: Partial<BelegWerte> = { saetze: [{ taxRate: 1900, tax: 777 }], gesamt: 9999 };
    const gerechnet = fundstellenSuchen(gesuchteWerte(beleg({ ...werte, gelesen: { gesamt: 9998, steuer: { 1900: 776 } } })), [rechnung]);
    expect(gerechnet.nichtGefunden).toEqual([]);
    const gelesen = fundstellenSuchen(gesuchteWerte(beleg({ ...werte, gelesen: { gesamt: 9999, steuer: { 1900: 777 } } })), [rechnung]);
    expect(gelesen.nichtGefunden.map((f) => [f.feld, f.wert])).toEqual([
      ["steuer-1900", "7,77"],
      ["gesamt", "99,99"],
    ]);
  });

  it("hat ohne Text (Scan) weder Fundstellen noch Hinweise, und sucht auch auf Seite 2", () => {
    const leer = seite([]);
    expect(fundstellenSuchen(gesuchteWerte(beleg({ invoiceNumber: "NL-2025-0917" })), [leer, null])).toEqual({ gefunden: [], nichtGefunden: [] });
    const [fund] = fundstellenSuchen(gesuchteWerte(beleg({ invoiceNumber: "NL-2025-0917" })), [leer, rechnung]).gefunden;
    expect(fund?.seite).toBe(2);
  });

  it("findet die Steuer 190,00 nicht im Gesamt 1.190,00, und das Gesamt bleibt gefunden", () => {
    const tausend = seite([
      { y: 100, text: "Netto 1.000,00" },
      { y: 120, text: "USt 19 % 190,00" },
      { y: 140, text: "Gesamt 1.190,00" },
    ]);
    const ergebnis = fundstellenSuchen(gesuchteWerte(beleg({ saetze: [{ taxRate: 1900, tax: 19000 }], gesamt: 119000 })), [tausend]);
    expect(ergebnis.gefunden.map((f) => [f.feld, f.box.y])).toEqual([
      ["steuer-1900", 120 / 800],
      ["gesamt", 140 / 800],
    ]);
    expect(ergebnis.nichtGefunden).toEqual([]);
  });

  it("zählt einen Privatanteil zum Betrag seiner Position, wie er auf dem Beleg steht", () => {
    const werte = gesuchteWerte(
      beleg({
        positionen: [
          { description: "", betrag: 1000 },
          { description: "", betrag: 128, parentId: 1 },
        ],
      }),
    );
    expect(werte.map((w) => [w.feld, w.wert])).toEqual([["position-1", "11,28"]]);
  });
});

describe("Fundstellen, Kosten eines Belegs an den Grenzen (Sicherheit)", () => {
  it("hält den Server nicht auf: 10 Seiten zu 5000 Wörtern und 50 Positionen sind in unter 500 ms durchsucht", () => {
    // Die Grenzen, die ein fremder Absender mit einem PDF und einer E-Rechnung erreicht: SEITEN_FUER_FUNDSTELLEN (10),
    // WOERTER_HOECHSTENS (5000) je Seite und MAX_BELEG_POSITIONEN (50). Die Suche läuft synchron im Serverprozess
    const seiten: PageText[] = Array.from({ length: 10 }, (_, s) => ({
      width: 600,
      height: 800,
      truncated: false,
      lines: Array.from({ length: 50 }, (_, z) => ({
        rotation: 0,
        words: Array.from({ length: 100 }, (_, w) => ({ text: `Wort${s}x${z}x${w}`, x: w * 5, y: z * 15, width: 4, height: 10 })),
      })),
    }));
    const werte = gesuchteWerte(
      beleg({
        supplierName: "Kontor Nord GmbH",
        supplierUstId: "DE123456789",
        invoiceNumber: "KN-4711",
        documentDate: "2025-09-30",
        serviceFrom: "2025-09-01",
        serviceTo: "2025-09-30",
        dueDate: "2025-10-15",
        positionen: Array.from({ length: 50 }, (_, i) => ({ description: `Leistung ${i}`, betrag: 1000 + i, netto: 900 + i })),
        saetze: [{ taxRate: 1900, tax: 1234 }],
        gesamt: 4027,
      }),
    );
    const start = performance.now();
    fundstellenSuchen(werte, seiten);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("nrLagen", () => {
  const schnitt = (a: { x: number; y: number; b: number; h: number }, b: { x: number; y: number; b: number; h: number }) =>
    Math.max(0, Math.min(a.x + a.b, b.x + b.b) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

  it("setzt Nummern auf einer dichten Rechnung bei 300 px und 600 px Breite ohne Überschneidung mit anderen Nummern oder Text", () => {
    const beispiel = seite([
      { y: 40, text: "Kontor Nord GmbH" },
      { y: 70, text: "12345 Musterstadt" },
      { y: 82, text: "Rechnung Nr. KN-4711" },
      { y: 82, x: 400, text: "Datum 30.09.2025" },
      { y: 94, text: "USt-IdNr. DE123456789" },
      { y: 112, text: "Beratung September" },
      { y: 112, x: 380, text: "33,84 EUR" },
      { y: 124, text: "USt 19 %" },
      { y: 124, x: 380, text: "6,43 EUR" },
      { y: 136, text: "Rechnungsbetrag" },
      { y: 136, x: 380, text: "40,27 EUR" },
      { y: 152, text: "Zahlbar bis 15.10.2025" },
    ]);
    const ergebnis = fundstellenSuchen(
      gesuchteWerte(
        beleg({
          supplierName: "Kontor Nord GmbH",
          invoiceNumber: "KN-4711",
          documentDate: "2025-09-30",
          dueDate: "2025-10-15",
          supplierUstId: "DE123456789",
          positionen: [{ description: "Beratung September", betrag: 4027, netto: 3384 }],
          saetze: [{ taxRate: 1900, tax: 643 }],
          gesamt: 4027,
        }),
      ),
      [beispiel],
    );
    expect(ergebnis.gefunden).toHaveLength(8);
    for (const blatt of [
      { breite: 300, hoehe: 400 },
      { breite: 600, hoehe: 800 },
    ]) {
      const lagen = nrLagen(ergebnis.gefunden, ergebnis.text?.[1] ?? [], blatt);
      const rechte = ergebnis.gefunden.map((f) => ({ x: lagen[f.nr]!.x, y: lagen[f.nr]!.y, b: 16, h: 16 }));
      const text = (ergebnis.text?.[1] ?? []).map((t) => ({
        x: t.x * blatt.breite,
        y: t.y * blatt.hoehe,
        b: t.breite * blatt.breite,
        h: t.hoehe * blatt.hoehe,
      }));
      for (let i = 0; i < rechte.length; i++) {
        const r = rechte[i]!;
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.x + r.b).toBeLessThanOrEqual(blatt.breite);
        expect(r.y + r.h).toBeLessThanOrEqual(blatt.hoehe);
        for (let j = i + 1; j < rechte.length; j++) expect(schnitt(r, rechte[j]!)).toBe(0);
        for (const t of text) expect(schnitt(r, t)).toBe(0);
      }
    }
  });

  it("weicht auch bei vier eng gestapelten Beträgen aus, ohne Nummern oder Text zu überdecken", () => {
    const gestapelt = seite([
      { y: 100, text: "Pos A" },
      { y: 100, x: 380, text: "10,00" },
      { y: 112, text: "Pos B" },
      { y: 112, x: 380, text: "20,00" },
      { y: 124, text: "USt" },
      { y: 124, x: 380, text: "30,00" },
      { y: 136, text: "Summe" },
      { y: 136, x: 380, text: "40,00" },
    ]);
    const ergebnis = fundstellenSuchen(
      gesuchteWerte(
        beleg({
          positionen: [
            { description: "", betrag: 1000 },
            { description: "", betrag: 2000 },
          ],
          saetze: [{ taxRate: 1900, tax: 3000 }],
          gesamt: 4000,
        }),
      ),
      [gestapelt],
    );
    const blatt = { breite: 300, hoehe: 400 };
    const lagen = nrLagen(ergebnis.gefunden, ergebnis.text?.[1] ?? [], blatt);
    const rechte = ergebnis.gefunden.map((f) => ({ x: lagen[f.nr]!.x, y: lagen[f.nr]!.y, b: 16, h: 16 }));
    const text = (ergebnis.text?.[1] ?? []).map((t) => ({
      x: t.x * blatt.breite,
      y: t.y * blatt.hoehe,
      b: t.breite * blatt.breite,
      h: t.hoehe * blatt.hoehe,
    }));
    for (let i = 0; i < rechte.length; i++) {
      for (let j = i + 1; j < rechte.length; j++) expect(schnitt(rechte[i]!, rechte[j]!)).toBe(0);
      for (const t of text) expect(schnitt(rechte[i]!, t)).toBe(0);
    }
  });
});
/*
 * #3056: „so nicht im Beleg gefunden“ stand an einem Wert, der im Beleg steht.
 *
 * Eine Abrechnung über einen Zeitraum druckt die Kosten einmal („Ihr Anteil für den Abrechnungszeitraum: 1.900,00“).
 * Position und Gesamt laut Beleg meinen dieselbe Zahl, beide stammen aus dem Dokument. Gesucht wird in der Reihenfolge
 * des Formulars, und ein Wort gehörte nur einem Wert: Die Position belegte die Wörter, das Gesamt fand danach keins
 * mehr und galt als nicht gefunden, obwohl die gedruckte Zahl übereinstimmt. Alle Daten sind erfunden.
 */
describe("Ein Wert auf schon belegten Wörtern (#3056)", () => {
  // Die Kosten stehen einmal im Dokument, das Guthaben in der Zeile darunter
  const abrechnung = seite([
    { y: 100, text: "Ihr Anteil für den Abrechnungszeitraum 1.900,00" },
    { y: 200, text: "Ihr Guthaben 200,00" },
  ]);

  /** Position und Gesamt laut Beleg tragen dieselbe Zahl; `gelesen` ist, was die Auslesung als Gesamt gelesen hat */
  const suchen = (betrag: number, gelesen: number | null) =>
    fundstellenSuchen(
      gesuchteWerte(
        beleg({
          positionen: [{ description: "", betrag }],
          gesamt: betrag,
          gelesen: gelesen === null ? null : { gesamt: gelesen, steuer: {} },
        }),
      ),
      [abrechnung],
    );

  it("setzt keinen Hinweis, wenn Position und Gesamt dieselbe gedruckte Zahl tragen", () => {
    // Rot auf main: Das Gesamt fand nach der Position keine freien Wörter mehr und stand als Hinweis am Feld,
    // während die Gegenprobe daneben „Stimmt mit dem Beleg“ meldete.
    const ergebnis = suchen(190_000, 190_000);
    expect(ergebnis.nichtGefunden).toEqual([]);
    expect(ergebnis.gefunden.map((f) => f.feld)).toEqual(["position-1", "gesamt"]);
    // Dieselbe Stelle im Beleg, zwei Nummern: Die Zahl steht dort einmal
    expect(ergebnis.gefunden[1]?.box).toEqual(ergebnis.gefunden[0]?.box);
  });

  it("lässt den Hinweis stehen, wenn die Summe 21,35 € über dem gedruckten Betrag liegt", () => {
    // Gegenprobe: 21,35 € zu viel auf die Positionen verteilt, das Gesamt folgt der Summe. Dann passt keine Zahl
    // zur gedruckten 1.900,00, und der Hinweis am Gesamt muss bleiben — sonst wäre die Prüfung mit dem Fix abgeschaltet.
    const ergebnis = fundstellenSuchen(
      gesuchteWerte(
        beleg({
          positionen: [
            { description: "", betrag: 100_000 },
            { description: "", betrag: 92_135 },
          ],
          gesamt: 192_135,
          gelesen: { gesamt: 192_135, steuer: {} },
        }),
      ),
      [abrechnung],
    );
    expect(ergebnis.nichtGefunden.map((f) => f.feld)).toEqual(["gesamt"]);
    expect(ergebnis.gefunden).toEqual([]);
  });

  it("meldet einen Wert weiter als fehlend, der wirklich nicht im Text steht", () => {
    // Gegenprobe ohne Belegstelle: Ohne die Zahl bleibt der Hinweis an Position und Gesamt-Eintrag unberührt.
    const ergebnis = suchen(99_900, 99_900);
    expect(ergebnis.nichtGefunden.map((f) => f.feld)).toEqual(["gesamt"]);
    expect(ergebnis.gefunden).toEqual([]);
  });

  it("unterdrückt den Hinweis am Gesamt nicht, weil die Position ihre Zahl gefunden hat", () => {
    // Mischfall: 1.900,00 steht gedruckt im Text, das Gesamt von 1.921,35 nirgends. Der Hinweis am Gesamt muss
    // bleiben, auch wenn die Position schon Wörter belegt hat (#3056).
    const ergebnis = fundstellenSuchen(
      gesuchteWerte(
        beleg({
          positionen: [{ description: "", betrag: 190_000 }],
          gesamt: 192_135,
          gelesen: { gesamt: 192_135, steuer: {} },
        }),
      ),
      [abrechnung],
    );
    expect(ergebnis.nichtGefunden.map((f) => f.feld)).toEqual(["gesamt"]);
    expect(ergebnis.gefunden.map((f) => f.feld)).toEqual(["position-1"]);
  });
});
