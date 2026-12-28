/*
 * Bildformat eines Logos aus den ersten Bytes (#1069). Haben (Logo im Briefkopf und Briefpapier), das Firmenportal und der
 * Abgleich im Werkzeug deploy/instanzen (portal-zeichen.ts, das nichts aus packages/ importieren darf) nehmen dieselbe Regel.
 */

/** Größte Datei, die als Logo gilt: 1 MB */
export const MAX_LOGO_BYTES = 1024 * 1024;

/** Bild eines Artikels (#3342): längste Seite in Pixeln und Dateigröße. Auf dem Blatt ist es höchstens 40 mm breit, das sind gut 500 dpi */
export const ARTIKELBILD_PIXEL = 800;
export const ARTIKELBILD_BYTES = 512 * 1024;

/** Die 8 Byte, mit denen jede PNG-Datei beginnt (W3C PNG Specification, 5.2) */
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Erkennt PNG und JPEG an der Dateisignatur; alles andere (SVG, leer, zu kurz) ist null. JPEG beginnt mit dem Marker SOI
 * X'FFD8', jeder folgende Marker mit X'FF' (ITU-T T.81, Anhang B.1.1.2 und Tabelle B.1).
 */
export function bildFormat(data: Uint8Array): "png" | "jpg" | null {
  if (data.length > 8 && PNG.every((byte, i) => data[i] === byte)) return "png";
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "jpg";
  return null;
}

export interface BildMasse {
  breite: number;
  hoehe: number;
}

const u16 = (data: Uint8Array, stelle: number) => (data[stelle]! << 8) | data[stelle + 1]!;
const u32 = (data: Uint8Array, stelle: number) => u16(data, stelle) * 0x10000 + u16(data, stelle + 2);

/** Rahmenköpfe SOF0 bis SOF15; X'FFC4', X'FFC8' und X'FFCC' sind Tabellen und Erweiterungen (T.81, Tabelle B.1) */
const istRahmenkopf = (marke: number) => marke >= 0xc0 && marke <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marke);

/** Marken ohne Länge oder reserviert: bis X'FFBF', dazu RST, SOI und EOI. Vor dem Rahmenkopf haben sie nichts zu suchen (T.81, Tabelle B.1) */
const hatKeineLaenge = (marke: number) => marke < 0xc0 || (marke >= 0xd0 && marke <= 0xd9);

/** Von Segment zu Segment bis zum ersten Rahmenkopf: Marke, Länge, Genauigkeit, Höhe, Breite (T.81, B.2.2) */
function jpegMasse(data: Uint8Array): BildMasse | null {
  // let: Cursor über die Segmente, jedes nennt seine Länge selbst
  for (let stelle = 2; stelle + 9 <= data.length; ) {
    if (data[stelle] !== 0xff) return null;
    const marke = data[stelle + 1]!;
    // Füllbytes vor einer Marke (T.81, B.1.1.2)
    if (marke === 0xff) {
      stelle += 1;
      continue;
    }
    if (hatKeineLaenge(marke)) return null;
    if (istRahmenkopf(marke)) return { breite: u16(data, stelle + 7), hoehe: u16(data, stelle + 5) };
    const laenge = u16(data, stelle + 2);
    // Die Länge zählt ihre eigenen zwei Byte mit
    if (laenge < 2) return null;
    stelle += 2 + laenge;
  }
  return null;
}

/**
 * Breite und Höhe in Pixeln aus dem Kopf der Datei, ohne sie auszupacken; null, wenn er fehlt. PNG: Der Block IHDR steht
 * immer zuerst, Breite und Höhe an Stelle 16 und 20 (W3C PNG Specification, 11.2.1).
 */
export function bildMasse(data: Uint8Array): BildMasse | null {
  const format = bildFormat(data);
  if (format === "jpg") return jpegMasse(data);
  return format === "png" && data.length >= 24 ? { breite: u32(data, 16), hoehe: u32(data, 20) } : null;
}
