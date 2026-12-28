import { EINGEBAUTE_LAYOUTS, layoutVarianten, layoutVorlagen } from "@haben/core";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { confirmationPdfData } from "./order.ts";
import { positionsbilder } from "./positionsbilder.ts";
import { buildQuotePdf, quotePdfData, type QuoteDocument } from "./quote.ts";
import { sampleDocument } from "./samples.ts";

/* Bilder der Artikel auf dem Angebot (#3342): nur dort, mit fester Höchstgröße, und eine Zeile bleibt mit ihrem Bild zusammen */

const u32 = (wert: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(wert);
  return bytes;
};
const block = (art: string, inhalt: Buffer) => {
  const teil = Buffer.concat([Buffer.from(art, "latin1"), inhalt]);
  return Buffer.concat([u32(inhalt.length), teil, u32(crc32(teil))]);
};
/** Einfarbiges PNG in Graustufen */
function png(breite: number, hoehe: number, grau = 120) {
  const zeile = Buffer.concat([Buffer.from([0]), Buffer.alloc(breite, grau)]);
  const data = new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      block("IHDR", Buffer.concat([u32(breite), u32(hoehe), Buffer.from([8, 0, 0, 0, 0])])),
      block("IDAT", deflateSync(Buffer.concat(Array.from({ length: hoehe }, () => zeile)))),
      block("IEND", Buffer.alloc(0)),
    ]),
  );
  return { data, format: "png" as const };
}

const HOCH = png(300, 800);
const QUER = png(800, 300);
const PANORAMA = png(800, 80);

const position = sampleDocument({}).lines[0]!;
const angebot = (lines: Partial<QuoteDocument["lines"][number]>[], mehr: Partial<QuoteDocument> = {}): QuoteDocument => ({
  ...sampleDocument({}),
  validUntil: "2026-11-30",
  lines: lines.map((line, i) => ({ ...position, position: i + 1, ...line })),
  ...mehr,
});

describe("Bilder in den Daten der Vorlage", () => {
  it("nennt je Position den Dateinamen, dasselbe Bild nur einmal; ohne Bild fehlt das Feld", () => {
    const doc = angebot([{ image: HOCH }, {}, { image: QUER }, { image: HOCH }]);
    expect(quotePdfData(doc).lines.map((line) => (line as { image?: string }).image)).toEqual([
      "position-1.png",
      undefined,
      "position-2.png",
      "position-1.png",
    ]);
    expect(quotePdfData(doc).lines[1]).not.toHaveProperty("image");
    expect(positionsbilder(doc.lines).dateien).toEqual([
      { name: "position-1.png", data: HOCH.data },
      { name: "position-2.png", data: QUER.data },
    ]);
  });

  it("die Auftragsbestätigung zeigt keine Bilder", () => {
    for (const line of confirmationPdfData(angebot([{ image: HOCH }]), "2026-10-05").lines) expect(line).not.toHaveProperty("image");
  });
});

/** Die Vorlage ab Werk und jede Variante der eingebauten Layouts */
const VARIANTEN = EINGEBAUTE_LAYOUTS.flatMap((layout) =>
  layoutVarianten(layout).map((optionen) => [`${layoutVorlagen(layout, optionen).beleg} ${JSON.stringify(optionen)}`, { id: layout.id, optionen }] as const),
);
const ALLE = [["rechnung.typ", undefined] as const, ...VARIANTEN];

const poppler = spawnSync("pdfimages", ["-v"]).status === 0;

/** Bilder in Millimetern und Text je Seite, gelesen aus dem fertigen PDF */
function blaetter(doc: QuoteDocument, layout: { id: string; optionen: Record<string, string> } | undefined) {
  const ordner = mkdtempSync(join(tmpdir(), "haben-bilder-"));
  try {
    const datei = join(ordner, "angebot.pdf");
    writeFileSync(datei, buildQuotePdf({ ...doc, ...(layout ? { layout } : {}) }));
    const texte = execFileSync("pdftotext", ["-raw", datei, "-"], { encoding: "utf8" }).split("\f").slice(0, -1);
    // page num type width height color comp bpc enc interp object ID x-ppi y-ppi size ratio
    const zeilen = execFileSync("pdfimages", ["-list", datei], { encoding: "utf8" }).trim().split("\n").slice(2);
    const bilder = zeilen
      .map((zeile) => zeile.trim().split(/\s+/))
      .map((f) => ({ seite: Number(f[0]), breite: (Number(f[3]) / Number(f[12])) * 25.4, hoehe: (Number(f[4]) / Number(f[13])) * 25.4 }));
    return texte.map((text, i) => ({ text, bilder: bilder.filter(({ seite }) => seite === i + 1) }));
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

describe.skipIf(!poppler)("Bilder auf dem Blatt", () => {
  it.each(ALLE)("%s: höchstens 30 mm hoch und 40 mm breit, im Seitenverhältnis des Bilds", (vorlage, layout) => {
    const doc = angebot([{ image: HOCH, detail: "" }, { image: QUER, detail: "Montage\n- Kabel\n- Halter", kind: "optional" }, { image: PANORAMA }, {}]);
    const bilder = blaetter(doc, layout).flatMap((seite) => seite.bilder);
    expect(bilder).toHaveLength(3);
    for (const [i, verhaeltnis] of [300 / 800, 800 / 300, 800 / 80].entries()) {
      const { breite, hoehe } = bilder[i]!;
      expect(breite / hoehe / verhaeltnis).toBeCloseTo(1, 1);
      expect(hoehe).toBeLessThanOrEqual(30.2);
      expect(breite).toBeLessThanOrEqual(40.2);
      // Auch in den schmalen Briefspalten bleibt das Bild erkennbar; sonst ist eine der beiden Grenzen ausgenutzt
      expect(hoehe > 29.8 || breite > (vorlage.startsWith("layout-elegant-rechts.typ") ? 30 : 39.8), `${breite} × ${hoehe}`).toBe(true);
    }
  });

  it.each(ALLE)("%s: 40 Positionen brechen um, jede steht mit ihrem Bild auf einer Seite", (_vorlage, layout) => {
    const doc = angebot(Array.from({ length: 40 }, (_, i) => ({ description: `Artikel-${i + 1}-Ende`, image: i % 2 ? HOCH : QUER, detail: "Text" })));
    const seiten = blaetter(doc, layout);
    expect(seiten.flatMap((seite) => seite.bilder)).toHaveLength(40);
    expect(seiten.map((seite) => seite.text.match(/Artikel-\d+-Ende/g)?.length ?? 0)).toEqual(seiten.map((seite) => seite.bilder.length));
  });

  it.each(ALLE)("%s: ein langer Text zur Position läuft unter dem Bild auf die nächste Seite weiter", (_vorlage, layout) => {
    const lang = Array.from({ length: 90 }, (_, i) => `Zeile ${i + 1} der Beschreibung`).join("\n");
    const seiten = blaetter(angebot([{ image: HOCH, detail: lang }]), layout);
    expect(seiten.length).toBeGreaterThan(1);
    expect(seiten[0]!.bilder).toHaveLength(1);
    // pdftotext setzt in schmalen Spalten nicht jeden Leerraum
    expect(seiten.map((seite) => seite.text.replace(/\s/g, "")).join()).toContain("Zeile90derBeschreibung");
  });
});
